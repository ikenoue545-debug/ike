/* freee API の応答（JSON・仕訳帳CSV）を、自計化レビューの受信トレイが読める CSV にする。
   tools/freee_fetch/freee_convert.py を JavaScript に移したもの。出力は Python 版と1文字も違わないことをテストで確かめる
   （tests/ui-extension-api.js）。ここは通信も保存もしない。 */
(function(root){
'use strict';
const DIMENSIONS={partner:['partners','取引先','取引先'],item:['items','品目','品目'],section:['sections','部門','部門']};
const UNSELECTED='未選択';
const BS_TOP_HEADINGS={'資産':'資産の部','負債':'負債の部','資本':'資本の部','純資産':'純資産の部'};
class ConvertError extends Error{}
const newStats=()=>({accounts:0,tag_rows:0,filled_unselected:0,missing_cells:0,tag_mismatch:0,unchecked:0});

function monthList(start,end){
 const ok=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&!isNaN(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
 if(!ok(start)||!ok(end))throw new ConvertError('会計年度の日付の形が想定と違います');
 if(start>end)throw new ConvertError('会計年度の開始日が終了日より後です');
 let y=+start.slice(0,4),m=+start.slice(5,7);const ey=+end.slice(0,4),em=+end.slice(5,7),out=[];
 while(y<ey||y===ey&&m<=em){out.push(`${String(y).padStart(4,'0')}-${String(m).padStart(2,'0')}`);m++;if(m===13){y++;m=1;}if(out.length>24)throw new ConvertError('会計年度の月数が24か月を超えています');}
 return out;
}
const titlePeriod=ms=>`${ms[0].slice(0,4)}年${ms[0].slice(5,7)}月～${ms.at(-1).slice(0,4)}年${ms.at(-1).slice(5,7)}月`;
const q=v=>'"'+String(v).replace(/"/g,'""')+'"';
const writeAll=rows=>rows.map(r=>r.map(q).join(',')+'\n').join('');
function num(v){
 if(v===null||v===undefined)return null;
 if(typeof v!=='number'||!Number.isInteger(v))throw new ConvertError('金額が円の整数ではない値があります');
 return v;
}
const cell=v=>v===null?'':String(v);
function balances(resp,key){
 const body=resp?.[key];
 if(!body||typeof body!=='object'||Array.isArray(body)||!Array.isArray(body.balances))throw new ConvertError('応答の形が想定と違います（balances がありません）');
 return body.balances;
}
function rowKey(b){
 if(b.account_item_id!==null&&b.account_item_id!==undefined)return 'a\u0000'+b.account_item_id;
 const n=b.account_category_name;
 if(!n)throw new ConvertError('科目でもカテゴリーでもない行があります');
 return 'c\u0000'+n;
}
const kindOf=k=>k[0]==='a'?'account':'category';
const nameOfKey=k=>k.slice(2);
function tagKey(t){const id=t.id,name=t.name;if(id===null||id===undefined||id===0||!name)return 'u';return 't\u0000'+id;}

class Tree{
 constructor(balancesList,dimKey){
  this.order=[];this.info=new Map();this.children=new Map();this.tags=new Map();this.tagNames=new Map();
  for(const bal of balancesList)for(const b of bal){
   const k=rowKey(b);
   if(this.info.has(k)&&kindOf(k)==='category'&&this.info.get(k).parent!==(b.parent_account_category_name??null))throw new ConvertError('同じ名前のカテゴリーが別の場所にあります');
   if(!this.info.has(k)){
    let name,parent;
    if(kindOf(k)==='account'){name=b.account_item_name||'';parent=b.account_category_name??null;}else{name=b.account_category_name;parent=b.parent_account_category_name??null;}
    if(kindOf(k)==='account'&&!name)throw new ConvertError('科目名のない科目行があります');
    this.info.set(k,{name,parent,kind:kindOf(k),total_line:!!b.total_line});this.order.push(k);
    const p=parent===null?'\u0001null':parent;if(!this.children.has(p))this.children.set(p,[]);this.children.get(p).push(k);
   }
   if(kindOf(k)==='account'){
    if(!this.tags.has(k))this.tags.set(k,[]);const lst=this.tags.get(k);
    for(const t of b[dimKey]||[]){const tk=tagKey(t);if(!lst.includes(tk))lst.push(tk);if(tk[0]==='t'&&!this.tagNames.has(tk))this.tagNames.set(tk,t.name);}
   }
  }
  this.categoryNames=new Set(this.order.filter(k=>kindOf(k)==='category').map(nameOfKey));
 }
 kids(p){return this.children.get(p===null?'\u0001null':p)||[];}
 roots(){return this.order.filter(k=>{const p=this.info.get(k).parent;return p===null||!this.categoryNames.has(p);});}
 walk(){
  const out=[],done=new Set();
  const visit=k=>{
   if(done.has(k))return;done.add(k);
   if(kindOf(k)==='account'){out.push(['account',k]);return;}
   const kids=this.kids(nameOfKey(k)).filter(c=>c!==k);
   if(kids.length||this.info.get(k).total_line){out.push(['heading',k]);for(const c of kids)visit(c);out.push(['total',k]);}
   else out.push(['single',k]);
  };
  const orphan=[];
  for(const k of this.roots()){const p=this.info.get(k).parent;if(p!==null&&!this.categoryNames.has(p)&&!orphan.includes(p))orphan.push(p);}
  for(const k of this.roots()){
   const p=this.info.get(k).parent;
   if(p!==null&&!this.categoryNames.has(p)){
    const i=orphan.indexOf(p);if(i>=0){out.push(['orphan-heading',p]);for(const c of this.kids(p))visit(c);orphan.splice(i,1);}
   }else visit(k);
  }
  if(done.size!==this.order.length)throw new ConvertError('カテゴリーの親子関係が循環しているか、たどれない行があります');
  return out;
 }
}
function index(bal,dimKey){
 const rows=new Map(),tags=new Map();
 for(const b of bal){
  const k=rowKey(b);if(rows.has(k))throw new ConvertError('同じ科目（またはカテゴリー）の行が1つの応答に2つあります');rows.set(k,b);
  if(kindOf(k)==='account')for(const t of b[dimKey]||[]){const tk=k+'\u0002'+tagKey(t);if(tags.has(tk))throw new ConvertError('同じ科目に同じタグの行が2つあります');tags.set(tk,t);}
 }
 return {rows,tags};
}
function tagRowsFor(tree,k,columns,stats){
 let keys=[...(tree.tags.get(k)||[])];
 const values=new Map(keys.map(tk=>[tk,columns.map(col=>col('tag',k,tk))]));
 const totals=columns.map(col=>col('account',k,null));
 const hasU=keys.includes('u');
 if(hasU){
  const u=values.get('u'),others=keys.filter(tk=>tk[0]==='t');
  totals.forEach((tot,i)=>{if(u[i]===null&&tot!==null&&others.every(tk=>values.get(tk)[i]!==null))u[i]=tot-others.reduce((s,tk)=>s+values.get(tk)[i],0);});
 }else{
  const diff=totals.map((tot,i)=>{const parts=keys.map(tk=>values.get(tk)[i]);return tot===null||parts.some(p=>p===null)?null:tot-parts.reduce((s,p)=>s+p,0);});
  if(diff.some(d=>d!==null&&d!==0)){keys=['u',...keys];values.set('u',diff);stats.filled_unselected++;}
 }
 totals.forEach((tot,i)=>{const parts=keys.map(tk=>values.get(tk)[i]);if(keys.length&&tot!==null&&parts.every(p=>p!==null)&&parts.reduce((s,p)=>s+p,0)!==tot)stats.tag_mismatch++;});
 keys=keys.map((tk,i)=>[tk,i]).sort((a,b)=>((a[0]==='u'?0:1)-(b[0]==='u'?0:1))||a[1]-b[1]).map(x=>x[0]);
 return keys.map(tk=>[tk==='u'?UNSELECTED:tree.tagNames.get(tk)||'',values.get(tk)]);
}
function monthlyBS(company,dimension,months,cumulative){
 const [dimKey,dimLabel]=DIMENSIONS[dimension];
 const missing=months.filter(m=>!(m in cumulative));if(missing.length)throw new ConvertError(`BSの応答が${missing.length}か月分ありません`);
 const bal=Object.fromEntries(months.map(m=>[m,balances(cumulative[m],'trial_bs')]));
 for(const m of months)if(cumulative[m].up_to_date===false)throw new ConvertError(`${m} のBSは freee 側で集計中です（up_to_date=false）。時間をおいてやり直してください`);
 const tree=new Tree(months.map(m=>bal[m]),dimKey),idx=Object.fromEntries(months.map(m=>[m,index(bal[m],dimKey)])),stats=newStats();
 const getter=(m,field)=>(kind,k,tk)=>{const {rows,tags}=idx[m];const b=kind==='account'?rows.get(k):tags.get(k+'\u0002'+tk);return b===undefined?null:num(b[field]);};
 const columns=[getter(months[0],'opening_balance'),...months.map(m=>getter(m,'closing_balance'))];
 const out=[[`月次推移：貸借対照表_${company}（期間：${titlePeriod(months)}、表示単位：円）`],['勘定科目コード','',dimLabel,'期首',...months]];
 const blank=()=>Array(months.length+1).fill('');
 for(const [kind,k] of tree.walk()){
  if(kind==='orphan-heading'){out.push(['',k,'',...blank()]);continue;}
  const info=tree.info.get(k),name=info.name;
  if(kind==='heading'){out.push(['',info.parent===null?(BS_TOP_HEADINGS[name]??name):name,'',...blank()]);continue;}
  const vals=columns.map(col=>col('account',k,null));stats.missing_cells+=vals.filter(v=>v===null).length;
  if(kind==='total')out.push(['',`${name} 計`,'',...vals.map(cell)]);
  else if(kind==='single')out.push(['',name,'',...vals.map(cell)]);
  else{stats.accounts++;out.push(['',name,'',...vals.map(cell)]);for(const [tn,tv] of tagRowsFor(tree,k,columns,stats)){stats.tag_rows++;out.push(['',name,tn,...tv.map(cell)]);}}
 }
 return [writeAll(out),stats];
}
function monthlyPL(company,dimension,months,single,whole){
 const [dimKey,dimLabel]=DIMENSIONS[dimension];
 const missing=months.filter(m=>!(m in single));if(missing.length)throw new ConvertError(`PLの応答が${missing.length}か月分ありません`);
 const bal=Object.fromEntries(months.map(m=>[m,balances(single[m],'trial_pl')])),wbal=balances(whole,'trial_pl');
 for(const r of [...months.map(m=>single[m]),whole])if(r.up_to_date===false)throw new ConvertError('PLが freee 側で集計中です（up_to_date=false）。時間をおいてやり直してください');
 const tree=new Tree([wbal,...months.map(m=>bal[m])],dimKey),idx=Object.fromEntries(months.map(m=>[m,index(bal[m],dimKey)]));idx['\u0000whole']=index(wbal,dimKey);
 const stats=newStats();
 const getter=m=>(kind,k,tk)=>{const {rows,tags}=idx[m];const b=kind==='account'?rows.get(k):tags.get(k+'\u0002'+tk);return b===undefined?null:num(b.closing_balance);};
 const columns=[...months.map(getter),getter('\u0000whole')];
 const out=[[`月次推移：損益計算書_${company}（期間：${titlePeriod(months)}、表示単位：円）`],['勘定科目コード','',dimLabel,...months,'期間累計']];
 let mismatch=0;
 const check=vals=>{const mv=vals.slice(0,-1),tot=vals.at(-1);if(tot===null||mv.some(v=>v===null))stats.unchecked++;else if(mv.reduce((s,v)=>s+v,0)!==tot)mismatch++;};
 const blank=()=>Array(months.length+1).fill('');
 for(const [kind,k] of tree.walk()){
  if(kind==='orphan-heading'){out.push(['',k,'',...blank()]);continue;}
  const name=tree.info.get(k).name;
  if(kind==='heading'){out.push(['',name,'',...blank()]);continue;}
  const vals=columns.map(col=>col('account',k,null));stats.missing_cells+=vals.filter(v=>v===null).length;check(vals);
  if(kind==='total')out.push(['',`${name} 計`,'',...vals.map(cell)]);
  else if(kind==='single')out.push(['',name,'',...vals.map(cell)]);
  else{stats.accounts++;out.push(['',name,'',...vals.map(cell)]);for(const [tn,tv] of tagRowsFor(tree,k,columns,stats)){stats.tag_rows++;check(tv);out.push(['',name,tn,...tv.map(cell)]);}}
 }
 if(mismatch)throw new ConvertError(`PLの各月の合計と期間累計が合わない行が${mismatch}行あります。変換を止めました`);
 return [writeAll(out),stats];
}
const JOURNAL_REQUIRED={'取引日':['取引日','日付','仕訳日'],'借方勘定科目':['借方勘定科目','借方科目'],'借方金額':['借方金額'],'貸方勘定科目':['貸方勘定科目','貸方科目'],'貸方金額':['貸方金額']};
const compact=s=>String(s||'').normalize('NFKC').split(/\s+/).join('');
function parseCSV(text){
 const rows=[];let row=[],c='',inq=false,any=false;
 for(let i=0;i<text.length;i++){
  const ch=text[i];
  if(inq){if(ch==='"'){if(text[i+1]==='"'){c+='"';i++;}else inq=false;}else c+=ch;continue;}
  if(ch==='"'&&c===''){inq=true;any=true;}
  else if(ch===','){row.push(c);c='';any=true;}
  else if(ch==='\n'||ch==='\r'){if(ch==='\r'&&text[i+1]==='\n')i++;if(any||c!==''||row.length){row.push(c);}rows.push(row);row=[];c='';any=false;}
  else{c+=ch;any=true;}
 }
 if(c!==''||row.length||any){row.push(c);rows.push(row);}
 return rows;
}
const minimal=v=>/[",\r\n]/.test(v)?q(v):v;
function journalCSV(company,bytes,start,end){
 let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/^﻿/,'');}catch{throw new ConvertError('仕訳帳の文字コードが想定と違います');}
 let rows=parseCSV(text).filter(r=>r.some(c=>c.trim()));
 if(!rows.length)throw new ConvertError('仕訳帳が空です');
 const head=rows[0].map(compact);
 const lacking=Object.entries(JOURNAL_REQUIRED).filter(([,al])=>!al.some(a=>head.includes(compact(a)))).map(([k])=>k);
 if(lacking.length)throw new ConvertError(`仕訳帳の見出しに必要な列が${lacking.length}個ありません（${lacking.join('・')}）`);
 if(head.includes('事業所名'))throw new ConvertError('仕訳帳にすでに「事業所名」の列があります');
 const width=rows[0].length;
 if(start&&end){
  const di=head.findIndex(h=>JOURNAL_REQUIRED['取引日'].map(compact).includes(h));let outside=0;
  for(const r of rows.slice(1)){const mm=String(r[di]??'').trim().match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})/);if(!mm)throw new ConvertError('仕訳帳に、取引日が読めない行があります');
   const d=`${mm[1]}-${mm[2].padStart(2,'0')}-${mm[3].padStart(2,'0')}`;if(!(start<=d&&d<=end))outside++;}
  if(outside)throw new ConvertError(`仕訳帳に、求めた期間の外の取引日の行が${outside}行あります`);
 }
 const out=[[...rows[0],'事業所名']];
 for(let r of rows.slice(1)){if(r.length>width)throw new ConvertError('仕訳帳に、見出しより列の多い行があります');r=[...r,...Array(width-r.length).fill('')];out.push([...r,company]);}
 return ['﻿'+out.map(r=>(r.length===1&&r[0]===''?'""':r.map(minimal).join(','))+'\r\n').join(''),rows.length-1];
}
root.JikeikaConvert=Object.freeze({DIMENSIONS,ConvertError,monthList,monthlyBS,monthlyPL,journalCSV});
})(globalThis);
