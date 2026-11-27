/* v4.4b F06：仮勘定・立替の解消確認（月次BS・タグ別BS・仕訳から）。
 *
 * v4.3 は仮勘定の残高を、月末残高一覧を読んだときにしか見ない。ここでは基本資料（月次BS・タグ別BS・当期の仕訳帳）から候補を出す。
 *   (1) 科目の月末残高が0円でなく、3か月以上同じ額（4回続けて同じ月末残高）
 *   (2) タグ別（取引先・品目・部門）の月末残高が、0円でなく3か月以上同じ額で残る。科目合計が0円でも、タグごとに±が残る場合を含む
 *   (3) 同じ取引先（なければ摘要）の発生（仮払金・立替金・前渡金は借方、仮受金・前受金は貸方）が2回以上あり、最初の発生より後の精算の合計が足りない
 * 誤判定を防ぐ条件（設計 F06 ⑤）：科目名だけで費用・売上・貸付に振り替えない。最初に観察した月を発生日としない（「観察できる範囲で」と書く）。
 *   科目合計が0円でも、タグの付け違いと精算漏れのどちらかは確定しない。役員への立替でも給与課税を確定しない。
 * 正当な理由を記録した論点は、対応記録の「変更不要」で完了にすれば、根拠（候補の内容）が同じ間は v4.4b の引継ぎで完了のまま残る。
 * Worker（大きな資料の集計）でも同じ候補が出るよう、build44.py が Worker 用の文字列にもこのモジュールを入れる。
 */
(function(root){
'use strict';
const F=root.ReviewFinancial;if(!F||typeof F.addFindings!=='function'||F.__v44Clearing)return;
const TEMP=/^(仮払金|仮受金|立替金|立替経費|前渡金|前受金)/,CREDIT_SIDE=/^(仮受金|前受金)/;
const STATIC_MONTHS=3,MAX_TAGS=8,MAX_ROWS=30;
const key=s=>String(s??'').normalize('NFKC').replace(/\s/g,'');
const fin=v=>typeof v==='number'&&Number.isFinite(v);
const yen=v=>(v>0?'+':'')+Math.round(v).toLocaleString('ja-JP')+'円';
const DIM={party:'取引先',item:'品目',department:'部門',section:'部門'};

// 月の並び（昇順）と値から、最後に観察できた月の値と、同じ値が続いている月数（遷移の数）。途中の欠けた月で連続は切れる
function run(months,valueAt){
 let last=-1;for(let i=months.length-1;i>=0;i--)if(fin(valueAt(months[i]))){last=i;break;}
 if(last<0)return null;
 const v=valueAt(months[last]);let i=last;
 while(i>0&&fin(valueAt(months[i-1]))&&valueAt(months[i-1])===v)i--;
 return {value:v,month:months[last],from:months[i],months:last-i,trailingGap:last<months.length-1};
}
// 根拠の行を、内容で決まる順に並べてから上限をかける（取込の順で指紋が変わらないように）
const rowKey=r=>JSON.stringify([r.date||'',String(r.journalId??r.id??r.exportNo??''),key(r.debit),key(r.credit),r.debitAmount??null,r.creditAmount??null,key(r.debitParty||r.party||''),key(r.creditParty||''),key(r.description||'')]);
const stableRows=rows=>rows.map(r=>[rowKey(r),r]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0).map(x=>x[1]).slice(-MAX_ROWS);
const when=x=>x.trailingGap?`最終観察月（${x.month}末）の時点で`:'';

function detect(model,session){
 const out=[],months=(model?.months||[]).slice().sort(),current=model?.current||session?.datasets?.current||[];
 if(!months.length)return out;
 // 仕訳の索引（1回の走査）：科目 → 行
 const byAccount=new Map();
 for(const r of current){for(const s of ['debit','credit']){const a=key(r[s]);if(!TEMP.test(a))continue;if(!byAccount.has(a))byAccount.set(a,new Set());byAccount.get(a).add(r);}}
 const journalRows=a=>stableRows([...(byAccount.get(a)||[])]);
 // 月次BS：科目合計の「実際の月末の行」がある月（期首の行は数えない）
 const bsRows=session?.datasets?.monthlyBS||[],actualMonth=new Set();let haveRows=false;
 for(const r of bsRows){if(!r||r.tagDimension||!TEMP.test(key(r.account)))continue;haveRows=true;if(!r.opening&&months.includes(r.date))actualMonth.add(key(r.account)+'|'+r.date);}
 // (1) 科目の月末残高
 const totals=new Map();
 for(const g of model.bs||[]){
  if(g.role==='summary'||!TEMP.test(key(g.account)))continue;
  const acc=key(g.account),x=run(months,m=>haveRows&&!actualMonth.has(acc+'|'+m)?null:g.values?.[m]);totals.set(acc,x);
  if(!x||x.value===0||x.months<STATIC_MONTHS)continue;
  const reverse=x.value<0;
  out.push({kind:'static-total',account:g.account,amount:x.value,months:[x.month],
   title:`${g.account}の残高が${x.months}か月以上動いていません`,
   reason:`${when(x)}${g.account}の月末残高 ${yen(x.value)} が、${x.from}末から${x.month}末まで同じ額のまま残っています（観察できる範囲で${x.months}か月）。`+(reverse?'残高の符号が通常と逆です。振替・符号の扱いも確認してください。':'')+'精算・振替の仕訳が漏れている可能性と、正当な理由（長期の預託など）で残っている可能性があります。',
   rows:journalRows(acc),context:[x.from,x.month,x.value]});
 }
 // (2) タグ別の月末残高（期首の行は使わない。同じ科目・切り口・タグ・月の行が複数あり値が違えば、そのタグは判定しない）
 const groups=new Map();
 for(const r of bsRows){
  if(!r||!r.tagDimension||r.opening||!TEMP.test(key(r.account))||!months.includes(r.date)||!fin(r.amount))continue;
  const k=JSON.stringify([key(r.account),r.tagDimension,String(r.tagValue??'')]);
  if(!groups.has(k))groups.set(k,{account:r.account,dim:r.tagDimension,tag:String(r.tagValue??''),byMonth:new Map(),conflict:false});
  const g=groups.get(k);if(g.byMonth.has(r.date)&&g.byMonth.get(r.date)!==r.amount)g.conflict=true;else g.byMonth.set(r.date,r.amount);
 }
 const perAccount=new Map(),dimSum=new Map();
 for(const g of groups.values()){
  if(g.conflict)continue;
  for(const [m,v]of g.byMonth){const k=JSON.stringify([key(g.account),g.dim,m]);dimSum.set(k,(dimSum.get(k)||0)+v);}
  const x=run(months,m=>g.byMonth.get(m));if(!x||x.value===0||x.months<STATIC_MONTHS)continue;
  const k=JSON.stringify([key(g.account),g.dim]);if(!perAccount.has(k))perAccount.set(k,{account:g.account,dim:g.dim,items:[]});
  perAccount.get(k).items.push({tag:g.tag,...x});
 }
 for(const a of perAccount.values()){
  const items=a.items.sort((p,q)=>Math.abs(q.value)-Math.abs(p.value)||p.tag.localeCompare(q.tag)),acc=key(a.account),label=DIM[a.dim]||a.dim;
  const last=items.map(i=>i.month).sort().at(-1),total=bsRows.find(r=>r&&!r.tagDimension&&!r.opening&&key(r.account)===acc&&r.date===last);
  // 「科目全体では0円」は、同じ月の科目合計が0円で、その切り口の内訳の合計とも一致するときだけ
  const zero=!!total&&total.amount===0&&dimSum.get(JSON.stringify([acc,a.dim,last]))===0,mixed=items.some(i=>i.value>0)&&items.some(i=>i.value<0);
  const list=items.slice(0,MAX_TAGS).map(i=>`${i.tag||'（空欄）'} ${yen(i.value)}（${i.from}末〜${i.month}末、${i.months}か月）`).join('、')+(items.length>MAX_TAGS?`ほか${items.length-MAX_TAGS}件`:'');
  out.push({kind:'static-tag',account:a.account,amount:Math.max(...items.map(i=>Math.abs(i.value))),months:[...new Set(items.map(i=>i.month))].sort(),
   title:`${a.account}：${label}ごとに見ると、動いていない残高があります（${items.length}件）`,
   reason:`${a.account}を${label}別に見ると、次の残高が3か月以上同じ額のまま残っています：${list}。`+(zero&&mixed?`${last}末の科目全体では0円ですが、${label}ごとに見るとプラスとマイナスが残っています。精算の仕訳に${label}を付け忘れた可能性と、精算そのものが終わっていない可能性があります（どちらかは確定しません）。`:'精算・振替の仕訳が漏れている可能性と、正当な理由で残っている可能性があります。')+'取引先・品目・部門の別の切り口が同じ残高を示していることがあるため、切り口をまたいで金額を足し合わせません。',
   rows:journalRows(acc),context:[a.dim,items.map(i=>[i.tag,i.value,i.from,i.month])]});
 }
 // (3) 仕訳：同じ取引先（取引先がなければ摘要）の発生が2回以上あり、最初の発生より後の精算の合計が発生の合計に足りない
 //     精算に数えない行：0円、相手側も仮勘定の振替（仮勘定から仮勘定へ移しただけ）、最初の発生より前の行
 for(const [acc,set]of byAccount){
  const credit=CREDIT_SIDE.test(acc),incSide=credit?'credit':'debit',decSide=credit?'debit':'credit';
  const party=(r,side)=>key(r[side+'Party']||r.party||''),desc=r=>String(r.description||'').trim();
  const who=(r,side)=>party(r,side)?['取引先',party(r,side)]:desc(r)?['摘要',key(desc(r))]:null;
  const rows=[...set].filter(r=>!r.opening),inc=new Map(),dec=new Map();
  for(const r of rows){
   if(key(r[incSide])===acc&&fin(r[incSide+'Amount'])&&r[incSide+'Amount']>0){const w=who(r,incSide);if(!w)continue;const k=JSON.stringify(w);if(!inc.has(k))inc.set(k,{w,rows:[]});inc.get(k).rows.push(r);}
   if(key(r[decSide])===acc&&fin(r[decSide+'Amount'])&&r[decSide+'Amount']>0&&!TEMP.test(key(r[incSide]))){const w=who(r,decSide);if(!w)continue;const k=JSON.stringify(w);if(!dec.has(k))dec.set(k,[]);dec.get(k).push(r);}
  }
  for(const [k,{w,rows:incs}]of inc){
   if(incs.length<2)continue;
   const first=incs.map(r=>String(r.date||'')).sort()[0],sum=incs.reduce((n,r)=>n+r[incSide+'Amount'],0);
   const settled=(dec.get(k)||[]).filter(r=>String(r.date||'')>=first).reduce((n,r)=>n+r[decSide+'Amount'],0);
   if(settled>=sum)continue;
   const ms=[...new Set(incs.map(r=>String(r.date||'').slice(0,7)))].sort(),descs=[...new Set(incs.map(desc).filter(Boolean))];
   out.push({kind:'unsettled-repeat',account:acc,amount:sum-settled,months:ms.slice(-1),
    title:`${acc}：同じ${w[0]}の${credit?'受入れ':'立替・仮払'}に対して、精算の仕訳が足りません`,
    reason:`${acc}に${w[0]}「${w[1]}」の${credit?'貸方':'借方'}（発生）が${incs.length}回（合計 ${yen(sum)}、${ms[0]}〜${ms.at(-1)}）ありますが、最初の発生より後の同じ${w[0]}の${credit?'借方':'貸方'}（精算・振替。仮勘定どうしの振替は除く）は合計 ${yen(settled)} です。`+(w[0]==='取引先'&&descs.length>1?`摘要は${descs.length}種類あります（${descs.slice(0,3).join('、')}${descs.length>3?'など':''}）。`:'')+'精算漏れ・私的な支出・貸付など、実態によって処理が変わります。読み込んだ仕訳の範囲での確認です。',
    rows:stableRows(incs),context:[w,incs.length,sum,settled]});
  }
 }
 return out;
}

const original=F.addFindings;
F.addFindings=function(model,session,add){
 original.apply(this,arguments);
 let xs=[];try{xs=detect(model,session);}catch(_){xs=[];}
 const corp=session?.project?.type==='corp';
 for(const x of xs)add('temp',x.title,x.reason,Number.isSafeInteger(Math.round(x.amount))?Math.round(x.amount):0,x.rows||[],{
  level:'candidate',monthlyCheck:true,account:x.account,months:x.months,
  reviewContext:JSON.stringify(['v44-clearing',x.kind,x.account,x.context]),
  lesson:'仮払金・立替金などは、精算・振替で0円に戻るのが普通の科目です。残り方から、精算漏れ・私的な支出・貸付などの論点の入口を見つけます。科目名だけで処理を決めません。',
  basis:'月次BS（科目合計・タグ別）の月末残高の推移と、当期の仕訳の借方・貸方（観察できる範囲）',
  steps:['精算書・入出金の目的・立替の相手を確認する。','処理（費用、前払、貸付など）を決める。科目名だけで振り替えない。',...(corp?['役員への立替・仮払なら、経済的利益の論点として確認する（給与課税はここで確定しない）。']:[]),'正当な理由（長期の預託など）があれば、対応記録に残す（根拠が同じ間は再び確認を求めない）。'],
  sources:['monthly','freee']});
};
try{Object.defineProperty(F,'__v44Clearing',{value:true});}catch(_){}
root.ReviewClearing=Object.freeze({detect,STATIC_MONTHS});
})(typeof window!=='undefined'?window:globalThis);
