/* v4.4b F06：仮勘定・立替の解消確認（月次BS・タグ別BS・仕訳から）。
 *
 * v4.3 は仮勘定の残高を、月末残高一覧を読んだときにしか見ない。ここでは基本資料（月次BS・タグ別BS・当期の仕訳帳）から候補を出す。
 *   (1) 科目の月末残高が0円でなく、3か月以上同じ額（4回続けて同じ月末残高）
 *   (2) タグ別（取引先・品目・部門）の月末残高が、0円でなく3か月以上同じ額で残る。科目合計が0円でも、タグごとに±が残る場合を含む
 *   (3) 同じ取引先・摘要の発生（仮払金・立替金・前渡金は借方、仮受金・前受金は貸方）が2回以上あるのに、同じ取引先・摘要の解消が一度もない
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

// 月の並び（昇順）と値から、最後の月の値と、同じ値が続いている月数（遷移の数）
function run(months,valueAt){
 let last=-1;for(let i=months.length-1;i>=0;i--)if(fin(valueAt(months[i]))){last=i;break;}
 if(last<0)return null;
 const v=valueAt(months[last]);let i=last;
 while(i>0&&fin(valueAt(months[i-1]))&&valueAt(months[i-1])===v)i--;
 return {value:v,month:months[last],from:months[i],months:last-i};
}

function detect(model,session){
 const out=[],months=(model?.months||[]).slice().sort(),current=model?.current||session?.datasets?.current||[];
 if(!months.length)return out;
 const journalRows=account=>current.filter(r=>key(r.debit)===account||key(r.credit)===account);
 // (1) 科目の月末残高
 const totals=new Map();
 for(const g of model.bs||[]){
  if(g.role==='summary'||!TEMP.test(key(g.account)))continue;
  const acc=key(g.account),x=run(months,m=>g.values?.[m]);totals.set(acc,x);
  if(!x||x.value===0||x.months<STATIC_MONTHS)continue;
  out.push({kind:'static-total',account:g.account,amount:x.value,months:[x.month],
   title:`${g.account}の残高が${x.months}か月以上動いていません`,
   reason:`${g.account}の月末残高 ${yen(x.value)} が、${x.from}末から${x.month}末まで同じ額のまま残っています（観察できる範囲で${x.months}か月）。精算・振替の仕訳が漏れている可能性と、正当な理由（長期の預託など）で残っている可能性があります。`,
   rows:journalRows(acc).slice(-MAX_ROWS),context:[x.from,x.month,x.value]});
 }
 // (2) タグ別の月末残高（期首の行は使わない）
 const tagRows=(session?.datasets?.monthlyBS||[]).filter(r=>r&&r.tagDimension&&!r.opening&&TEMP.test(key(r.account))&&months.includes(r.date)&&fin(r.amount));
 const groups=new Map();
 for(const r of tagRows){const k=JSON.stringify([key(r.account),r.tagDimension,String(r.tagValue??'')]);if(!groups.has(k))groups.set(k,{account:r.account,dim:r.tagDimension,tag:String(r.tagValue??''),byMonth:new Map()});groups.get(k).byMonth.set(r.date,(groups.get(k).byMonth.get(r.date)||0)+r.amount);}
 const perAccount=new Map();
 for(const g of groups.values()){
  const x=run(months,m=>g.byMonth.get(m));if(!x||x.value===0||x.months<STATIC_MONTHS)continue;
  const k=JSON.stringify([key(g.account),g.dim]);if(!perAccount.has(k))perAccount.set(k,{account:g.account,dim:g.dim,items:[]});
  perAccount.get(k).items.push({tag:g.tag,...x});
 }
 for(const a of perAccount.values()){
  const items=a.items.sort((p,q)=>Math.abs(q.value)-Math.abs(p.value)||p.tag.localeCompare(q.tag)),acc=key(a.account),total=totals.get(acc),label=DIM[a.dim]||a.dim;
  const zero=total&&total.value===0,mixed=items.some(i=>i.value>0)&&items.some(i=>i.value<0);
  const list=items.slice(0,MAX_TAGS).map(i=>`${i.tag||'（空欄）'} ${yen(i.value)}（${i.from}末〜${i.month}末、${i.months}か月）`).join('、')+(items.length>MAX_TAGS?`ほか${items.length-MAX_TAGS}件`:'');
  out.push({kind:'static-tag',account:a.account,amount:items.reduce((n,i)=>n+Math.abs(i.value),0),months:[...new Set(items.map(i=>i.month))],
   title:`${a.account}：${label}ごとに見ると、動いていない残高があります（${items.length}件）`,
   reason:`${a.account}を${label}別に見ると、次の残高が3か月以上同じ額のまま残っています：${list}。`+(zero&&mixed?`科目全体では0円ですが、${label}ごとに見るとプラスとマイナスが残っています。精算の仕訳に${label}を付け忘れた可能性と、精算そのものが終わっていない可能性があります（どちらかは確定しません）。`:'精算・振替の仕訳が漏れている可能性と、正当な理由で残っている可能性があります。'),
   rows:journalRows(acc).slice(-MAX_ROWS),context:[a.dim,items.map(i=>[i.tag,i.value,i.from,i.month])]});
 }
 // (3) 仕訳：同じ取引先・摘要の発生が繰り返し、解消がない
 const accounts=new Set();for(const r of current){for(const s of ['debit','credit'])if(TEMP.test(key(r[s])))accounts.add(key(r[s]));}
 for(const acc of accounts){
  const credit=CREDIT_SIDE.test(acc),incSide=credit?'credit':'debit',decSide=credit?'debit':'credit';
  const who=r=>key(r[incSide+'Party']||r.party||'')||key(r.description||'');
  const whoDec=r=>key(r[decSide+'Party']||r.party||'')||key(r.description||'');
  const inc=current.filter(r=>key(r[incSide])===acc&&fin(r[incSide+'Amount'])&&r[incSide+'Amount']>0&&!r.opening);
  const decKeys=new Set(current.filter(r=>key(r[decSide])===acc&&!r.opening).map(whoDec));
  const byWho=new Map();for(const r of inc){const k=who(r);if(!k)continue;if(!byWho.has(k))byWho.set(k,[]);byWho.get(k).push(r);}
  for(const [k,rows]of byWho){
   if(rows.length<2||decKeys.has(k))continue;
   const sum=rows.reduce((n,r)=>n+r[incSide+'Amount'],0),ms=[...new Set(rows.map(r=>String(r.date||'').slice(0,7)))].sort();
   out.push({kind:'unsettled-repeat',account:acc,amount:sum,months:ms.slice(-1),
    title:`${acc}：同じ相手・内容の${credit?'受入れ':'立替・仮払'}が繰り返し、精算の仕訳が見当たりません`,
    reason:`${acc}に「${k}」の${credit?'貸方':'借方'}（発生）が${rows.length}回（合計 ${yen(sum)}、${ms[0]}〜${ms.at(-1)}）ありますが、同じ相手・内容の${credit?'借方':'貸方'}（精算・振替）が読み込んだ仕訳にありません。精算漏れ・私的な支出・貸付など、実態によって処理が変わります。`,
    rows:rows.slice(-MAX_ROWS),context:[k,rows.length,sum]});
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
