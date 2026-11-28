/* v4.6 段階2（試作）：確認済みの登録案を freee に登録する（A：明細から取引を作る）。テスト事業所で試すためのもの。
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

/** 書き込みの許可：method とパス、相手の明細 ID が allowed に入っているか */
export function writeGuard(method,url,allowed){
 let u;try{u=new URL(url);}catch{throw new Stop('想定外の通信先のため止めました');}
 const api=new URL(API),base=api.pathname.replace(/\/$/,'');
 if(u.origin!==api.origin||!u.pathname.startsWith(base)||u.hash||u.username||u.password||/[\s#]/.test(url))throw new Stop('想定外の通信先のため止めました');
 const p=u.pathname.slice(base.length);
 if(method==='GET'&&/^\/api\/1\/(companies\/\d+|wallet_txns\/\d+|deals\/\d+|deals)$/.test(p))return;   // deals（一覧）は、通信が切れたときに管理番号で照合するためだけ
 const m=p.match(/^\/api\/1\/wallet_txns\/(\d+)\/(create_deal|reset)$/);
 if(method==='POST'&&m&&!u.search&&allowed?.has(+m[1]))return;
 throw new Stop(`許可していない書き込みのため止めました（${method} ${p}）`);
}
async function call(method,path,{token,query,body,allowed}){
 const qs=query?'?'+new URLSearchParams(query):'',url=API+path+qs;
 writeGuard(method,url,allowed);
 const wait=last+MIN_INTERVAL-Date.now();if(wait>0)await sleep(wait);last=Date.now();
 let r;
 try{r=await fetch(url,{method,headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,redirect:'error',credentials:'omit',cache:'no-store'});}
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
 for(const it of plan.items)if(!it.fields?.account_item_id||it.fields.tax_code==null||!(it.amount>0))throw new Stop('勘定科目・税区分・金額が決まっていない案があるため止めました');
 for(const it of plan.items){
  const res={txnId:it.txnId,state:'sending',ref:`v46-${runId}-${++n}`,at:new Date().toISOString(),by:plan.by||null};results.push(res);await onStep(results);
  const t=await getTxn(token,cid,it.txnId,allowed);
  if(!t){res.state='skipped';res.reason='明細を読めませんでした';await onStep(results);continue;}
  if(t.status!==1){res.state='skipped';res.reason=`明細がもう未処理ではありません（状態 ${t.status}）`;await onStep(results);continue;}
  if(!same(t,it)){res.state='skipped';res.reason='明細の日付・金額・口座が、確認したときと変わっています';await onStep(results);continue;}
  const f=it.fields,line={account_item_id:f.account_item_id,tax_code:f.tax_code,amount:it.amount};
  if(f.item_id)line.item_id=f.item_id;if(f.section_id)line.section_id=f.section_id;
  const body={company_id:cid,ref:res.ref,deal_lines:[line]};if(f.partner_id)body.partner_id=f.partner_id;
  const r=await call('POST',`/api/1/wallet_txns/${it.txnId}/create_deal`,{token,body,allowed});res.rid=r.rid;
  if(r.status===200||r.status===201){res.state='done';res.dealIds=(r.data?.deal_ids||[]).map(Number);res.snapshot={account_item_id:f.account_item_id,tax_code:f.tax_code,amount:it.amount,partner_id:f.partner_id||null};}
  else if(r.status===0||r.status>=500){
   // 結果が分からない：明細を読み直す。消込済みなら登録できたとみなす（取引 ID は分からない）。送り直さない
   const again=await getTxn(token,cid,it.txnId,allowed);
   res.state=again?.status===2?'unknown':'failed';res.reason=again?.status===2?'通信が切れましたが、明細は消込済みになっています（取引 ID は freee の画面で確かめてください）':'通信が切れました（送り直していません）';
   if(again?.status===2){   // 管理番号（ref は取引の ref_number に入る：段階0）で、この登録の取引を探す。ちょうど1件なら「登録した」と決める
    const l=await call('GET','/api/1/deals',{token,query:{company_id:cid,start_issue_date:t.date,end_issue_date:t.date,limit:100},allowed});
    const hit=l.status===200&&Array.isArray(l.data?.deals)?l.data.deals.filter(x=>x?.ref_number===res.ref&&x.company_id===cid):[];
    if(hit.length===1){res.state='done';res.dealIds=[Number(hit[0].id)];res.snapshot={account_item_id:f.account_item_id,tax_code:f.tax_code,amount:it.amount,partner_id:f.partner_id||null};res.reason='通信が切れましたが、管理番号で照合して登録を確かめました';}
   }
  }else{res.state='failed';res.reason=`freee が受け付けませんでした（HTTP ${r.status}）${errText(r.data)?'：'+errText(r.data):''}`;}
  await onStep(results);
 }
 return {runId,results};
}

// 登録したときと同じか：管理番号・行が1つ・科目・税区分・金額・取引先・証憑なし・支払いが明細の1件だけ
function changed(deal,r){
 const d=deal.details||[],s=r.snapshot||{};
 if(deal.ref_number!==r.ref||d.length!==1)return true;
 if(d[0].account_item_id!==s.account_item_id||d[0].tax_code!==s.tax_code||d[0].amount!==s.amount)return true;
 if((deal.partner_id||null)!==(s.partner_id||null))return true;
 if((deal.receipts||[]).length||(deal.payments||[]).length>1)return true;
 return false;
}
/** 取り消す：この登録で done になった明細を reset する（create_deal で作った取引は freee が消す）。人が直した取引は消さない */
export async function undo({token,company,results,onStep=async()=>{}}){
 const cid=company.id,targets=results.filter(r=>r.state==='done'),allowed=new Set(targets.map(r=>r.txnId)),out=[];
 for(const r of targets){
  const o={txnId:r.txnId,state:'sending'};out.push(o);await onStep(out);
  // 取引が登録したときのまま（明細行1つ・金額同じ・ref 同じ）か確かめる。違えば人が直したとみなして止める
  const d=r.dealIds?.[0]?await call('GET',`/api/1/deals/${r.dealIds[0]}`,{token,query:{company_id:cid},allowed}):null;
  const deal=d?.status===200?d.data?.deal:null;
  if(!deal){o.state='skipped';o.reason='取引が見つかりません（すでに消されたか、権限がありません）';await onStep(out);continue;}
  if(deal.company_id!==cid){o.state='skipped';o.reason='取引の事業所が確かめられないため、消しません';await onStep(out);continue;}
  if(changed(deal,r)){o.state='skipped';o.reason='取引が登録したときから変わっているため、消しません（人が直した可能性）';await onStep(out);continue;}
  const x=await call('POST',`/api/1/wallet_txns/${r.txnId}/reset`,{token,body:{company_id:cid},allowed});
  o.state=x.status===200?'undone':'failed';o.reason=x.status===200?'':`消込を外せませんでした（HTTP ${x.status}）${errText(x.data)?'：'+errText(x.data):''}`;o.rid=x.rid;
  await onStep(out);
 }
 return out;
}
