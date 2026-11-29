/* v4.6 段階1：登録案を「見て直す」画面の中身（freee には書かない）。画面は proposals.js。
 * - 1行＝未処理の明細1件。案（proposal-core の propose の結果）に、人の直し（科目・税区分・取引先・品目・部門）と状態を重ねる。
 * - 直した値は必ず事業所のマスタの ID。マスタにない・使わない設定の ID は受け付けない。
 * - 状態：open（未確認）／checked（確認済み）／hold（保留）。確認済みにできるのは、勘定科目と税区分が決まっている行だけ。
 * - まとめて確認できるのは「高」で、人が直していない行だけ（設計：低と「人が決める」は一括に入れない）。
 * - 直しの保存は明細ID＋日付＋金額＋摘要の組で引き当てる（freee 側で明細が変わっていたら、前の直しは当てない）。
 */
(function(root,factory){const X=factory();if(typeof module==='object'&&module.exports)module.exports=X;else root.ProposalsModel=X;})(typeof self!=='undefined'?self:this,function(){
'use strict';
const FIELDS=['account_item_id','tax_code','partner_id','item_id','section_id'];
const LABEL={account_item_id:'勘定科目',tax_code:'税区分',partner_id:'取引先',item_id:'品目',section_id:'部門'};
const LEVEL={high:'高',mid:'中',low:'低',human:'人が決める',tatekae:'立替'};
const STATUS={open:'未確認',checked:'確認済み',hold:'保留'};

// マスタ：画面の選択肢と照合に使う形（使わない設定のものは選択肢に出さない）
function masterLists(d){
 const pick=(list,key='id',name=x=>x.name)=>(list||[]).filter(x=>x&&x.available!==false).map(x=>({id:x[key],name:String(name(x)??'')}));
 return {account_item_id:pick(d.accountItems),tax_code:pick(d.taxes,'code',x=>x.name_ja||x.name),partner_id:pick(d.partners),item_id:pick(d.items),section_id:pick(d.sections)};
}
const nameOf=(M,f,id)=>id==null?'':(M[f].find(x=>x.id===id)?.name??'');
// 保存のキー：明細ID・日付・金額と、摘要の要約値（FNV-1a）。摘要そのものは保存しない
const fnv=s=>{let h=0x811c9dc5;for(const c of String(s))h=Math.imul(h^c.codePointAt(0),0x01000193)>>>0;return h.toString(16).padStart(8,'0');};
const keyOf=t=>[t.id,t.date,t.amount,fnv(t.description??'')].join('|');

/** propose の結果とマスタから、画面の行を作る。walletables は口座名の表示に使う */
function build(proposals,masters,walletables){
 const wname=new Map((walletables||[]).map(w=>[w.type+':'+w.id,w.name]));
 return (proposals||[]).map(p=>{
  const t=p.txn,f=Object.fromEntries(FIELDS.map(k=>[k,p.fields?.[k]??null]));
  return {id:t.id,key:keyOf(t),date:t.date,amount:t.amount,side:t.entry_side,wallet:wname.get(t.walletable_type+':'+t.walletable_id)||'',description:t.description??'',
   level:p.level,reasons:[...(p.reasons||[])],notes:[...(p.notes||[])],rule:p.rule||null,evidence:p.evidence||null,
   suggested:p.level==='human'?Object.fromEntries(FIELDS.map(k=>[k,null])):f,
   fields:p.level==='human'?Object.fromEntries(FIELDS.map(k=>[k,null])):{...f},
   spread:(p.spread||[]).map(s=>({names:s.names,count:s.count,recent:s.recent})),
   edited:false,status:'open',by:null,at:null,evidence:null,...(p.kind==='R'?{kind:'R',target:p.target}:{})};
 });
}
/* ---------- 立替経費（B）：明細に合わなかった証憑から作る行。日付・金額は Claude の読み取りなので、人が証憑を見て確かめる ---------- */
const TAX_BY_RATE={10:['課対仕入10%','課対仕入 10%'],8:['課対仕入（軽）8%','課対仕入8%（軽）','課対仕入（軽減）8%']};
function buildB(doc,M,data){
 const f=doc.facts||{},nm=s=>String(s??'').normalize('NFKC').replace(/\s/g,'');
 const acct=f.suggested_account?M.account_item_id.find(x=>nm(x.name)===nm(f.suggested_account)):null;
 const rates=[...new Set((f.tax_lines||[]).map(t=>t.rate).filter(r=>r===8||r===10))];
 const taxName=rates.length===1?TAX_BY_RATE[rates[0]]:null,tax=taxName?M.tax_code.find(x=>taxName.includes(nm(x.name))||taxName.map(nm).includes(nm(x.name))):null;
 const partner=f.counterparty?M.partner_id.find(x=>nm(x.name)===nm(f.counterparty)):null;
 const fields={account_item_id:acct?.id??null,tax_code:tax?.id??null,partner_id:partner?.id??null,item_id:null,section_id:null};
 const notes=['日付・金額・取引先は Claude の読み取りです。証憑の画像を見て確かめてから確認してください'];
 if(rates.length>1)notes.push('証憑に8%と10%が混在しています。1行では分けられないので、税区分を見直してください');
 if(!f.registration_no)notes.push('証憑に登録番号が見当たりません（適格請求書でなければ80%控除などの税区分を検討）');
 return {id:'B-'+doc.hash.slice(0,16),kind:'B',key:'B|'+doc.hash,date:/^\d{4}-\d{2}-\d{2}$/.test(f.date||'')?f.date:null,amount:Number.isSafeInteger(f.total)&&f.total>0?f.total:null,side:'expense',wallet:'立替（明細なし）',
  description:[f.counterparty,f.items_summary].filter(Boolean).join('　')||doc.name,level:'tatekae',reasons:['明細と消し込めない立替経費（証憑から作った行）'],notes,rule:null,
  evidence:{hash:doc.hash,name:String(doc.name||'').slice(0,120),mime:String(doc.mime||'')},suggested:{...fields},fields:{...fields},spread:[],edited:false,status:'open',by:null,at:null};
}
const realDate=s=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(s||''))return false;const d=new Date(s+'T00:00:00Z');return !isNaN(d)&&d.toISOString().slice(0,10)===s;};
/** 立替経費：証憑の画像を見て、日付・金額・取引先を確かめた印（付けないと確認済みにできない） */
function setBVerified(row,on){if(row.kind!=='B')throw Error('立替経費の行だけです');row.verified=!!on;if(!on&&row.status==='checked'){row.status='open';row.by=null;row.at=null;}return row;}
/** 立替経費の日付・金額を修正する（証憑を見て人が入れる） */
function setBValue(row,key,value){
 if(row.kind!=='B')throw Error('日付・金額を修正できるのは立替経費の行だけです');
 if(key==='date'){if(value&&!realDate(value))throw Error('日付は 2026-11-18 の形で、ある日付を入れてください');row.date=value||null;}
 else if(key==='amount'){const n=Number(String(value??'').replace(/[,円\s]/g,''));if(value!==''&&!(Number.isSafeInteger(n)&&n>0))throw Error('金額は1円以上の整数で入れてください');row.amount=value===''?null:n;}
 else throw Error('修正できない項目です');
 row.edited=true;if(row.status==='checked'){row.status='open';row.by=null;row.at=null;}
 return row;
}
const edited=r=>r.kind==='B'?r.edited:FIELDS.some(k=>(r.fields[k]??null)!==(r.suggested[k]??null));

/** 1項目を直す。value は ID（null で空にする。勘定科目・税区分は空にできるが、確認済みにはできない） */
function setField(row,field,value,M){
 if(!FIELDS.includes(field))throw Error('修正できない項目です');
 const v=value===''||value==null?null:Number(value);
 if(v!==null&&(!Number.isSafeInteger(v)||!M[field].some(x=>x.id===v)))throw Error(`${LABEL[field]}がマスタにありません`);
 row.fields[field]=v;row.edited=row.kind==='B'?true:edited(row);
 if(row.status==='checked'){row.status='open';row.by=null;row.at=null;}   // 直したら確認し直す
 return row;
}
/** 確認済みにできない理由（できるなら null） */
function cannotCheck(row,M){
 if(row.kind==='R')return row.target?.deal_id?null:'消し込む取引が決まっていません';   // 入金・支払の消込：科目は既存の取引のまま
 if(row.kind==='B'){
  if(!realDate(row.date))return '日付が決まっていません（証憑を見て入れてください）';
  if(!(Number.isSafeInteger(row.amount)&&row.amount>0))return '金額が決まっていません（証憑を見て入れてください）';
  if(!row.evidence)return '立替経費は証憑がないと登録できません';
  if(!row.verified)return '証憑の画像を見て、日付・金額・取引先を確かめた印を付けてください';
 }
 for(const k of ['account_item_id','tax_code'])if(row.fields[k]==null)return `${LABEL[k]}が決まっていません`;
 for(const k of FIELDS)if(row.fields[k]!=null&&!M[k].some(x=>x.id===row.fields[k]))return `${LABEL[k]}がマスタにありません`;
 return null;
}
/** 証憑を付ける・外す（ev:{hash,name,mime} か null）。付け替えたら確認し直す */
function setEvidence(row,ev){
 if(ev&&!(typeof ev.hash==='string'&&/^[0-9a-f]{64}$/.test(ev.hash)))throw Error('証憑の印（ハッシュ）が正しくありません');
 row.evidence=ev?{hash:ev.hash,name:String(ev.name||'').slice(0,120),mime:String(ev.mime||'')}:null;
 if(row.status==='checked'){row.status='open';row.by=null;row.at=null;}
 return row;
}
function setStatus(row,status,M,who){
 if(!STATUS[status])throw Error('状態の指定が違います');
 if(status==='checked'){const why=cannotCheck(row,M);if(why)throw Error(why);}
 row.status=status;row.by=status==='open'?null:(who||null);row.at=status==='open'?null:new Date().toISOString();
 return row;
}
// まとめて確認できる行：「高」で、直しておらず、未確認で、確認済みにできるもの
const bulkCheckable=(rows,M)=>rows.filter(r=>r.level==='high'&&!r.edited&&r.status==='open'&&!cannotCheck(r,M));
function bulkCheck(rows,M,who){const list=bulkCheckable(rows,M);for(const r of list)setStatus(r,'checked',M,who);return list.length;}

function summary(rows){
 const s={total:rows.length,byLevel:{high:0,mid:0,low:0,human:0},byStatus:{open:0,checked:0,hold:0},edited:0,checkedAmount:0};
 for(const r of rows){s.byLevel[r.level]=(s.byLevel[r.level]||0)+1;s.byStatus[r.status]++;if(r.edited)s.edited++;if(r.status==='checked')s.checkedAmount+=r.amount;}
 return s;
}
// 保存する形（人の直しと状態だけ）。明細の中身は入れない
const saved=rows=>Object.fromEntries(rows.filter(r=>r.edited||r.status!=='open'||r.evidence).map(r=>[r.key,{fields:r.fields,status:r.status,by:r.by,at:r.at,...(r.evidence?{evidence:r.evidence}:{}),...(r.kind==='B'?{b:{date:r.date,amount:r.amount,description:r.description,notes:r.notes,suggested:r.suggested,verified:!!r.verified}}:{})}]));
/** 前に保存した直しを重ねる。明細の組（ID・日付・金額・摘要）が同じで、値が今のマスタにあるものだけ。当てられなかった件数を返す */
function restore(rows,store,M){
 let skipped=0;const by=new Map(rows.map(r=>[r.key,r]));
 // 立替の行は保存から作り直す
 for(const [k,v] of Object.entries(store||{}))if(k.startsWith('B|')&&v.b&&v.evidence&&!by.has(k)){
  const r={id:'B-'+v.evidence.hash.slice(0,16),kind:'B',key:k,date:v.b.date,amount:v.b.amount,side:'expense',wallet:'立替（明細なし）',description:String(v.b.description||''),level:'tatekae',
   reasons:['明細と消し込めない立替経費（証憑から作った行）'],notes:[...(v.b.notes||[])],rule:null,evidence:null,suggested:{...(v.b.suggested||{})},fields:Object.fromEntries(FIELDS.map(f=>[f,null])),spread:[],edited:true,status:'open',by:null,at:null,verified:!!v.b.verified};
  rows.push(r);by.set(k,r);
 }
 for(const [k,v] of Object.entries(store||{})){
  const r=by.get(k);if(!r){skipped++;continue;}
  try{for(const f of FIELDS)setField(r,f,v.fields?.[f]??null,M);if(v.evidence)setEvidence(r,v.evidence);if(v.status&&v.status!=='open')setStatus(r,v.status,M,v.by);if(v.at)r.at=v.at;}
  catch(e){skipped++;for(const f of FIELDS)r.fields[f]=r.suggested[f];r.edited=false;r.status='open';r.by=null;r.at=null;r.evidence=null;}
 }
 return skipped;
}
// CSV（Excel で開けるよう BOM 付き。式として読まれる先頭の文字は無害にする）
function toCSV(rows,M){
 const q=v=>{let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
 const head=['状態','確度','修正済み','日付','口座','入出金','金額','摘要','勘定科目','税区分','取引先','品目','部門','証憑','理由','確認した人','確認日時'];
 const out=[head.map(q).join(',')];
 for(const r of rows)out.push([STATUS[r.status],LEVEL[r.level],r.edited?'はい':'',r.date,r.wallet,r.side==='income'?'入金':'出金',r.amount,r.description,
  ...FIELDS.map(f=>nameOf(M,f,r.fields[f])),r.evidence?.name||'',[...r.reasons,...r.notes].join(' ／ '),r.by||'',r.at||''].map(q).join(','));
 return '﻿'+out.join('\r\n')+'\r\n';
}
/** 登録する行の「確認の印」のもと：事業所・明細ID・日付・金額・科目など・証憑の印・種類・消し込む取引。画面と本体で同じ文字列になる */
function planText(companyId,rows){
 const f=r=>[r.id,r.kind||'',r.date||'',r.amount??'',...FIELDS.map(k=>r.fields?.[k]??''),r.evidence?.hash||'',r.target?.deal_id??''].join(',');
 return companyId+'|'+rows.map(f).sort().join(';');
}
return {planText,FIELDS,LABEL,LEVEL,STATUS,masterLists,build,buildB,setBValue,setBVerified,setField,setEvidence,setStatus,cannotCheck,bulkCheckable,bulkCheck,summary,saved,restore,toCSV,nameOf};
});
