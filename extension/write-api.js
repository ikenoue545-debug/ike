/* v4.6 段階2〜3（試作）：確認済みの登録案を freee に登録する。テスト事業所で試すためのもの。
   A（明細だけ）：create_deal。C（明細＋証憑）：証憑をファイルボックスに上げ → 未決済の取引を receipt_ids 付きで作り → reconcile で明細と消し込む
   B（立替経費：明細がない）：証憑を上げ → 証憑付きの取引を作る（決済は「立替の相手科目」＝private_account_item か、未決済）。明細とは消し込まない
   段階0で確かめた動き（docs/v4.6設計…「段階0の結果」）に合わせる：
   - 登録は POST /api/1/wallet_txns/{id}/create_deal だけ（内訳行の amount は正の数）。payments 付きの POST /deals は使わない（明細と二重になる）
   - 取り消しは POST /api/1/wallet_txns/{id}/reset だけ（create_deal で作った取引は freee が消す）。DELETE は使わない
   守り：
   - 書き込み用のトークンは読み取り用と別。chrome.storage.session（ブラウザを閉じると消える。ディスクに書かない）に置く
   - 書き込みの窓口は上の2つと、確かめのための GET（明細・取引・事業所）だけ。明細 ID は、この登録で承認されたものだけ
   - 送る直前に明細を読み直し、未処理（status 1）で、日付・金額・入出金・口座が承認したときと同じでなければ送らない
   - 書き込みは自動で送り直さない。結果が分からないときは明細を読み直して判断し、分からなければ「要確認」で止める
   - 記録（writeLog）には、事業所ID・明細ID・取引ID・誰が・いつ・結果・X-Freee-Request-ID を残す。トークンは残さない */
export const API='https://api.freee.co.jp';
const MIN_INTERVAL=1000;
export class Stop extends Error{}
// 段階2は開発用テスト事業所だけ（freee が開発者ページで作る事業所の名前）。本物の関与先は freee サポートの確認（設計 E0）の後
export const TEST_COMPANY_NAME='開発用テスト事業所';
export const isTestCompany=c=>!!c&&String(c.display_name||c.name||'').trim()===TEST_COMPANY_NAME;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let last=0;

/** 書き込みの許可：method とパス、相手の明細 ID が allowed に、消す取引 ID が owned（この登録で作ったもの）に入っているか */
export function writeGuard(method,url,allowed,owned){
 let u;try{u=new URL(url);}catch{throw new Stop('想定外の通信先のため止めました');}
 const api=new URL(API),base=api.pathname.replace(/\/$/,'');
 if(u.origin!==api.origin||!u.pathname.startsWith(base)||u.hash||u.username||u.password||/[\s#]/.test(url))throw new Stop('想定外の通信先のため止めました');
 const p=u.pathname.slice(base.length);
 if(method==='GET'&&/^\/api\/1\/(companies\/\d+|wallet_txns\/\d+|deals\/\d+|deals|receipts)$/.test(p))return;   // receipts の一覧は、ファイルボックスに同じ証憑がないか探すため   // deals の一覧は、管理番号での照合（通信が切れたとき）に使う
 const m=p.match(/^\/api\/1\/wallet_txns\/(\d+)\/(create_deal|reset|reconcile)$/);
 if(method==='POST'&&m&&!u.search&&allowed?.has(+m[1]))return;
 if(method==='POST'&&!u.search&&(p==='/api/1/receipts'||p==='/api/1/deals'))return;   // C：証憑の追加と、未決済の取引の作成（明細との消込は reconcile）
 const del=p.match(/^\/api\/1\/deals\/(\d+)$/);
 if(method==='DELETE'&&del&&owned?.has(+del[1]))return;                               // C の取り消し・失敗したときの片付け：この登録で作った取引だけ
 throw new Stop(`許可していない書き込みのため止めました（${method} ${p}）`);
}
/** 送る中身の検査：事業所が同じ、取引は管理番号 v46- 付き、決済は「立替の相手科目」だけ（口座の決済は明細と二重になるため送らない） */
export function checkBody(method,path,{body,form,cid}){
 if(method!=='POST')return;
 if(path==='/api/1/receipts'){if(!(form instanceof FormData)||form.get('company_id')!==String(cid))throw new Stop('証憑の送り先の事業所を確かめられないため止めました');return;}
 if(!body||body.company_id!==cid)throw new Stop('送り先の事業所を確かめられないため止めました');
 if(path==='/api/1/deals'){
  if(!/^v46-/.test(body.ref_number||''))throw new Stop('管理番号のない取引は作りません');
  if((body.payments||[]).some(x=>x.from_walletable_type!=='private_account_item'))throw new Stop('口座の決済を付けた取引は作りません（明細と二重になるため）');
  const total=(body.details||[]).reduce((s,l)=>s+l.amount,0);
  if((body.payments||[]).some(x=>!Number.isSafeInteger(x.from_walletable_id)||x.amount!==total||x.date!==body.issue_date)||(body.payments||[]).length>1)throw new Stop('立替の決済（相手科目・金額・日付）が取引と合わないため止めました');
 }
}
async function call(method,path,{token,query,body,form,allowed,owned,cid}){
 const qs=query?'?'+new URLSearchParams(query):'',url=API+path+qs;
 writeGuard(method,url,allowed,owned);
 if(cid!==undefined)checkBody(method,path,{body,form,cid});
 const wait=last+MIN_INTERVAL-Date.now();if(wait>0)await sleep(wait);last=Date.now();
 let r;
 try{r=await fetch(url,{method,headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},body:form||(body?JSON.stringify(body):undefined),redirect:'error',credentials:'omit',cache:'no-store'});}
 catch{return {status:0,data:null,rid:null};}   // 通信が切れた：結果が分からない（呼び出し元が明細を読み直して判断する）
 let data=null;try{data=await r.json();}catch{}
 return {status:r.status,data,rid:r.headers.get('X-Freee-Request-ID')};
}
const errText=d=>(d?.errors||[]).flatMap(e=>e.messages||[]).join(' ').slice(0,200);

async function getTxn(token,cid,id,allowed){
 const r=await call('GET',`/api/1/wallet_txns/${id}`,{token,query:{company_id:cid},allowed});
 if(r.status!==200||!r.data?.wallet_txn)return null;
 const t=r.data.wallet_txn;if(t.company_id!==cid)throw new Stop('明細の応答の事業所が、指定した事業所と同じだと確かめられないため止めました');
 return t;
}
/** ファイルボックスで、このツールが上げた同じ証憑（メモに印の先頭16文字）を探す。直近1年 */
async function findReceipt(token,cid,hash,allowed){
 const end=new Date(),start=new Date(end.getTime()-365*864e5),ymd=d=>d.toISOString().slice(0,10);
 const r=await call('GET','/api/1/receipts',{token,query:{company_id:cid,start_date:ymd(start),end_date:ymd(end),limit:3000},allowed});
 if(r.status!==200||!Array.isArray(r.data?.receipts))return undefined;   // 確かめられない
 if(r.data.receipts.length>=3000)return undefined;   // 一覧が上限で切れているかもしれない（全部を確かめられない）
 return (r.data?.receipts||[]).find(x=>String(x.description||'').includes('証憑 '+hash.slice(0,16)))||null;
}
/** 通信が切れたとき：発生日の取引を読み、管理番号が同じものを探す（POST /deals は冪等ではないため） */
async function findByRef(token,cid,date,ref,allowed){
 for(let page=0;page<10;page++){   // 同じ日に取引が多くても探せるよう、100件ずつ1,000件まで
  const r=await call('GET','/api/1/deals',{token,query:{company_id:cid,start_issue_date:date,end_issue_date:date,limit:100,offset:page*100},allowed});
  if(r.status!==200)return undefined;
  const list=r.data?.deals||[],hit=list.find(d=>d.ref_number===ref&&d.company_id===cid);
  if(hit)return hit;if(list.length<100)return null;
 }
 return undefined;
}
const same=(t,p)=>t.date===p.date&&t.amount===p.amount&&t.entry_side===p.side&&t.walletable_type===p.walletable_type&&t.walletable_id===p.walletable_id;

/**
 * 承認済みの案を登録する。plan: {company:{id,name}, by, items:[{txnId,date,amount,side,walletable_type,walletable_id,fields:{account_item_id,tax_code,partner_id,item_id,section_id}}]}
 * 返り値: {runId, results:[{txnId, state:'done'|'skipped'|'failed'|'unknown', dealIds, reason, rid}]}
 * onStep(results) は1件ごとに呼ぶ（記録を先に残すため）
 */
export async function register({token,plan,runId,onStep=async()=>{}}){
 const cid=plan.company.id,allowed=new Set(plan.items.map(i=>i.txnId)),results=[];
 if(!token)throw new Stop('書き込み用のトークンがありません');
 const c=await call('GET',`/api/1/companies/${cid}`,{token,allowed});
 if(c.status!==200||c.data?.company?.id!==cid)throw new Stop('このトークンでは、指定した事業所を確かめられませんでした（事業所が違うか、権限がありません）');
 if(!isTestCompany(c.data.company))throw new Stop(`段階2では「${TEST_COMPANY_NAME}」にだけ登録できます`);
 let n=0;
 for(const it of plan.items)if(it.kind!=='R'&&(!it.fields?.account_item_id||it.fields.tax_code==null||!(it.amount>0)||!/^\d{4}-\d{2}-\d{2}$/.test(it.date||'')))throw new Stop('勘定科目・税区分・金額・日付が決まっていない案があるため止めました');
 let locked=false;
 for(const it of plan.items){
  const prev=results[results.length-1];
  if(prev&&prev.state==='failed'&&/ロック|締め|承認|lock/i.test(prev.reason||''))locked=true;
  if(locked){results.push({txnId:it.txnId,state:'skipped',reason:'事業所のロック（締め・承認）で止まったため、残りは送っていません',at:new Date().toISOString(),by:plan.by||null});await onStep(results);continue;}
  const res={txnId:it.txnId,state:'sending',ref:`v46-${runId}-${++n}`,at:new Date().toISOString(),by:plan.by||null};results.push(res);await onStep(results);
  if(it.kind==='B'){await registerB({token,cid,it,res,allowed});await onStep(results);continue;}
  const t=await getTxn(token,cid,it.txnId,allowed);
  if(!t){res.state='skipped';res.reason='明細を読めませんでした';await onStep(results);continue;}
  if(t.status!==1){res.state='skipped';res.reason=`明細がもう未処理ではありません（状態 ${t.status}）`;await onStep(results);continue;}
  if(!same(t,it)){res.state='skipped';res.reason='明細の日付・金額・口座が、確認したときと変わっています';await onStep(results);continue;}
  const f=it.fields,line={account_item_id:f.account_item_id,tax_code:f.tax_code,amount:it.amount};
  if(f.item_id)line.item_id=f.item_id;if(f.section_id)line.section_id=f.section_id;
  if(it.kind==='R'){await registerR({token,cid,it,res,allowed});await onStep(results);continue;}
  if(it.receipt){await registerC({token,cid,it,res,line,allowed});await onStep(results);continue;}
  res.kind='A';
  const body={company_id:cid,ref:res.ref,deal_lines:[line]};if(f.partner_id)body.partner_id=f.partner_id;
  const r=await call('POST',`/api/1/wallet_txns/${it.txnId}/create_deal`,{token,body,allowed});res.rid=r.rid;
  if(r.status===200||r.status===201){res.state='done';res.dealIds=(r.data?.deal_ids||[]).map(Number);res.snapshot={account_item_id:f.account_item_id,tax_code:f.tax_code,amount:it.amount,partner_id:f.partner_id||null};}
  else if(r.status===0||r.status>=500){
   // 結果が分からない：明細を読み直す。消込済みなら登録できたとみなす（取引 ID は分からない）。送り直さない
   const again=await getTxn(token,cid,it.txnId,allowed);
   res.state=again?.status===2?'unknown':'failed';res.reason=again?.status===2?'通信が切れましたが、明細は消込済みになっています（取引 ID は freee の画面で確かめてください）':'通信が切れました（もう一度は送っていません）';
   if(again?.status===2){   // 管理番号（ref は取引の ref_number に入る：段階0）で、この登録の取引を探す。見つかれば「登録した」と決める
    const hit=await findByRef(token,cid,t.date,res.ref,allowed);
    if(hit){res.state='done';res.dealIds=[Number(hit.id)];res.snapshot={account_item_id:f.account_item_id,tax_code:f.tax_code,amount:it.amount,partner_id:f.partner_id||null};res.reason='通信が切れましたが、管理番号で照合して登録を確かめました';}
   }
  }else{res.state='failed';res.reason=`freee が受け付けませんでした（HTTP ${r.status}）${errText(r.data)?'：'+errText(r.data):''}`;}
  await onStep(results);
 }
 for(const res of results)if(res.state==='done'){await verify({token,cid,res,allowed});await onStep(results);}
 return {runId,results};
}
/** 登録のあとに freee を読み直して、思ったとおりになったか確かめる（明細は消込済みか・取引に証憑が付いたか） */
async function verify({token,cid,res,allowed}){
 const ng=m=>{res.verified=false;res.verifyNote=m;};
 try{
  if(res.kind!=='B'){const t=await getTxn(token,cid,res.txnId,allowed);if(!t)return ng('明細を読み直せませんでした');if(t.status!==2)return ng(`明細が消込済みになっていません（状態 ${t.status}）`);}
  if(res.dealIds?.[0]){
   const g=await call('GET',`/api/1/deals/${res.dealIds[0]}`,{token,query:{company_id:cid},allowed}),d=g.status===200?g.data?.deal:null;
   if(!d)return ng('取引を読み直せませんでした');
   if(res.receiptId&&!(d.receipts||[]).some(x=>Number(x.id)===Number(res.receiptId)))return ng('取引に証憑が付いていません');
  }
  res.verified=true;
 }catch(e){ng('読み直しで止まりました：'+e.message);}
}

/* C：証憑 → 未決済の取引（receipt_ids）→ reconcile。reconcile が失敗したら、作った取引だけ消す（証憑はファイルボックスに残す） */
/** 証憑を上げて、証憑付きの取引を作る（C・B 共通）。作れた取引の ID を返す。だめなら res に理由を書いて null */
async function receiptAndDeal({token,cid,it,res,line,allowed,payments}){
 if(it.receiptHash){
  const dup=await findReceipt(token,cid,it.receiptHash,allowed);
  if(dup===undefined){res.state='skipped';res.reason='ファイルボックスに同じ証憑がないか確かめられなかったため、送っていません';return null;}
  if(dup){res.state='skipped';res.reason=`同じ証憑がファイルボックスにあります（ID ${dup.id}）。二重に登録しません`;return null;}
 }
 const f=it.fields,form=new FormData();form.append('company_id',String(cid));form.append('description',`v4.6 登録案（${res.ref}${it.receiptHash?'・証憑 '+it.receiptHash.slice(0,16):''}）`.slice(0,255));   // ファイルボックスで、同じ証憑を探せるように
 form.append('receipt',new Blob([it.receipt.bytes],{type:it.receipt.mime}),it.receipt.name);
 const up=await call('POST','/api/1/receipts',{token,form,allowed,cid});
 const rid=up.data?.receipt?.id;
 if(!(up.status===201||up.status===200)||!rid){res.state=up.status===0?'unknown':'failed';res.reason=up.status===0?'証憑を送る途中で通信が切れました（ファイルボックスを確かめてください。取引は作っていません）':`証憑を受け付けてもらえませんでした（HTTP ${up.status}）${errText(up.data)?'：'+errText(up.data):''}`;return null;}
 res.receiptId=rid;
 const body={company_id:cid,issue_date:it.date,type:it.side==='income'?'income':'expense',ref_number:res.ref,details:[line],receipt_ids:[rid]};if(f.partner_id)body.partner_id=f.partner_id;if(payments)body.payments=payments;
 const d=await call('POST','/api/1/deals',{token,body,allowed,cid});
 let did=d.data?.deal?.id;
 if(d.status===0||d.status>=500){
  // 結果が分からない：管理番号で探す。見つかればその取引を使う（送り直さない）
  const found=await findByRef(token,cid,it.date,res.ref,allowed);
  if(found){did=found.id;}
  else{res.state='unknown';res.reason=`取引を作る途中で通信が切れました（管理番号 ${res.ref} の取引が freee にないか確かめてください）`;return null;}
 }else if(!(d.status===201||d.status===200)||!did){res.state='failed';res.reason=`取引を作れませんでした（HTTP ${d.status}）${errText(d.data)?'：'+errText(d.data):''}。証憑はファイルボックスに残っています`;return null;}
 res.dealIds=[did];
 return did;
}
async function registerC({token,cid,it,res,line,allowed}){
 res.kind='C';const owned=new Set(),f=it.fields;
 const did=await receiptAndDeal({token,cid,it,res,line,allowed});if(!did)return;
 owned.add(did);
 const rc=await call('POST',`/api/1/wallet_txns/${it.txnId}/reconcile`,{token,body:{company_id:cid,deals:[{deal_id:did,amount:it.amount}]},allowed,cid});res.rid=rc.rid;
 if(rc.status===200&&(rc.data?.deal_ids||[]).map(Number).includes(did)){res.state='done';res.snapshot={account_item_id:f.account_item_id,tax_code:f.tax_code,amount:it.amount,partner_id:f.partner_id||null,receiptIds:[res.receiptId]};return;}
 if(rc.status===0||rc.status>=500){
  const again=await getTxn(token,cid,it.txnId,allowed);
  if(again?.status===2){res.state='unknown';res.reason='消込の途中で通信が切れましたが、明細は消込済みです（freee の画面で確かめてください）';return;}
 }
 // 消し込めなかった：作った取引を消して元に戻す（明細は未処理のまま）
 const x=await call('DELETE',`/api/1/deals/${did}`,{token,query:{company_id:cid},allowed,owned});
 const gone=x.status===204||x.status===200;
 // 消せなかったときは「要確認」（もう一度送ると、残った取引と二重になるため）
 res.state=gone?'failed':'unknown';res.reason=`明細と消し込めませんでした（HTTP ${rc.status}）${errText(rc.data)?'：'+errText(rc.data):''}。${gone?'作った取引は消しました':'作った取引を消せませんでした（管理番号 '+res.ref+'。freee の画面で消してください）'}。証憑はファイルボックスに残っています`;
}
/* R：入金・支払の消込。明細を、残額が同じ未決済の取引（売掛金・買掛金など）と reconcile で消し込む（新しい取引は作らない） */
async function registerR({token,cid,it,res,allowed}){
 res.kind='R';const did=Number(it.target?.deal_id);
 if(!Number.isSafeInteger(did)){res.state='skipped';res.reason='消し込む取引が決まっていません';return;}
 const g=await call('GET',`/api/1/deals/${did}`,{token,query:{company_id:cid},allowed}),d=g.status===200?g.data?.deal:null;
 if(!d||d.company_id!==cid){res.state='skipped';res.reason='消し込む取引を読めませんでした';return;}
 if(d.status!=='unsettled'||d.due_amount!==it.amount){res.state='skipped';res.reason=`取引の残額（${d.due_amount}円）が明細の金額と合わないか、もう決済済みです`;return;}
 const rc=await call('POST',`/api/1/wallet_txns/${it.txnId}/reconcile`,{token,body:{company_id:cid,deals:[{deal_id:did,amount:it.amount}]},allowed,cid});res.rid=rc.rid;
 if(rc.status===200&&(rc.data?.deal_ids||[]).map(Number).includes(did)){res.state='done';res.dealIds=[did];res.snapshot={existing:true};return;}
 if(rc.status===0||rc.status>=500){const again=await getTxn(token,cid,it.txnId,allowed);if(again?.status===2){res.state='unknown';res.reason='消込の途中で通信が切れましたが、明細は消込済みです（freee の画面で確かめてください）';return;}}
 res.state='failed';res.reason=`消し込めませんでした（HTTP ${rc.status}）${errText(rc.data)?'：'+errText(rc.data):''}`;
}
/* B：立替経費。明細はないので消し込まない。決済は「立替の相手科目」（payments の private_account_item）か、未決済（未払金など） */
async function registerB({token,cid,it,res,allowed}){
 res.kind='B';const f=it.fields;
 if(!it.receipt){res.state='skipped';res.reason='立替経費は証憑がないと登録しません';return;}
 const line={account_item_id:f.account_item_id,tax_code:f.tax_code,amount:it.amount};if(f.item_id)line.item_id=f.item_id;if(f.section_id)line.section_id=f.section_id;
 const st=it.settle||{};
 const payments=st.type==='private'&&st.account_item_id?[{amount:it.amount,from_walletable_type:'private_account_item',from_walletable_id:st.account_item_id,date:it.date}]:undefined;
 const did=await receiptAndDeal({token,cid,it,res,line,allowed,payments});if(!did)return;
 res.state='done';res.snapshot={account_item_id:f.account_item_id,tax_code:f.tax_code,amount:it.amount,partner_id:f.partner_id||null,receiptIds:[res.receiptId],payments:(payments||[]).map(x=>`${x.from_walletable_id}:${x.amount}`)};
}

// 登録したときと同じか：管理番号・行が1つ・科目・税区分・金額・取引先・証憑なし・支払いが明細の1件だけ
function changed(deal,r){
 const d=deal.details||[],s=r.snapshot||{};
 if(deal.ref_number!==r.ref||d.length!==1)return true;
 if(d[0].account_item_id!==s.account_item_id||d[0].tax_code!==s.tax_code||d[0].amount!==s.amount)return true;
 if((deal.partner_id||null)!==(s.partner_id||null))return true;
 const ids=(deal.receipts||[]).map(x=>Number(x.id)).sort().join(','),want=(s.receiptIds||[]).map(Number).sort().join(',');
 if(ids!==want||(deal.payments||[]).length>1)return true;
 if(s.payments&&s.payments.join(',')!==(deal.payments||[]).map(x=>`${x.from_walletable_id}:${x.amount}`).join(','))return true;
 return false;
}
/** 取り消す：A は reset（create_deal で作った取引は freee が消す）、C・B は取引を DELETE（C の明細は未処理に戻る。証憑は残す）。人が修正した取引は消さない */
export async function undo({token,company,results,onStep=async()=>{}}){
 const cid=company.id,targets=results.filter(r=>r.state==='done'),allowed=new Set(targets.map(r=>r.txnId)),out=[];
 for(const r of targets){
  const o={txnId:r.txnId,state:'sending'};out.push(o);await onStep(out);
  // 取引が登録したときのまま（明細行1つ・金額同じ・ref 同じ）か確かめる。違えば人が直したとみなして止める
  const d=r.dealIds?.[0]?await call('GET',`/api/1/deals/${r.dealIds[0]}`,{token,query:{company_id:cid},allowed}):null;
  const deal=d?.status===200?d.data?.deal:null;
  if(!deal){o.state='skipped';o.reason='取引が見つかりません（すでに消されたか、権限がありません）';await onStep(out);continue;}
  if(deal.company_id!==cid){o.state='skipped';o.reason='取引の事業所が確かめられないため、消しません';await onStep(out);continue;}
  if(r.kind==='R'||r.snapshot?.existing){o.state='skipped';o.reason='前からある取引との消込は、自動では外しません。freee の画面で消込を外してください';await onStep(out);continue;}
  if(changed(deal,r)){o.state='skipped';o.reason='取引が登録したときから変わっているため、消しません（人が修正した可能性）';await onStep(out);continue;}
  const x=r.kind==='C'||r.kind==='B'?await call('DELETE',`/api/1/deals/${r.dealIds[0]}`,{token,query:{company_id:cid},allowed,owned:new Set(r.dealIds)})
   :await call('POST',`/api/1/wallet_txns/${r.txnId}/reset`,{token,body:{company_id:cid},allowed});
  o.state=x.status===200||x.status===204?'undone':'failed';o.reason=o.state==='undone'?'':`取り消せませんでした（HTTP ${x.status}）${errText(x.data)?'：'+errText(x.data):''}`;o.rid=x.rid;
  await onStep(out);
 }
 return out;
}
