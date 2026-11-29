/* 拡張機能の本体（service worker）。
   - 利用者が freee で自分でCSVを出力したとき（ダウンロードが終わったとき）だけ動く。定期的な取得・画面の自動操作はしない。
   - 取り込むのは、freee のドメインからの、仕訳帳・月次推移のCSVだけ。了承の記録がなければ何もしない。
   - 通信は、そのCSVをもう一度読む1回だけ（freee のドメインのみ）。外部への送信はしない。 */
import './classify.js';
import * as FA from './api.js';
import './proposal-core.js';
import './proposals-model.js';   // v4.6 段階2：登録する行は、保存された「確認済み」から本体が組み立てる（画面から届いた中身は信じない）
import * as FW from './write-api.js';   // v4.6 段階1：登録案の中身（src/v46/proposal-core.js と同じ。テストで同じことを確かめる）
const C=globalThis.JikeikaClassify;
const MAX_BYTES=12*1024*1024,KEEP=30,KEEP_DAYS=7;
const hostPatterns=()=>(chrome.runtime.getManifest().host_permissions||[]).map(p=>{const m=p.match(/^(https?):\/\/(\*\.)?([^/*]+)\/\*$/);return m&&{scheme:m[1],any:!!m[2],host:m[3]};}).filter(Boolean);
function allowedUrl(u){
 let url;try{url=new URL(u);}catch{return false;}
 return hostPatterns().some(p=>url.protocol===p.scheme+':'&&(url.hostname===p.host||p.any&&url.hostname.endsWith('.'+p.host)));
}
async function get(k,d){const o=await chrome.storage.local.get(k);return o[k]??d;}
async function setItems(items){
 const cut=Date.now()-KEEP_DAYS*864e5;
 items=items.filter(it=>Date.parse(it.at)>=cut).slice(0,KEEP);
 await chrome.storage.local.set({items});
 const n=items.filter(it=>it.status==='new').length;
 await chrome.action.setBadgeText({text:n?String(n):''});
 return items;
}
async function record(entry){const items=await get('items',[]);items.unshift(entry);return setItems(items);}
const base=p=>String(p||'').split(/[\\/]/).pop();

export const fromExtensionPage=sender=>typeof sender?.url==='string'&&sender.url.startsWith(chrome.runtime.getURL(''))&&sender.id===chrome.runtime.id;
export async function ingest(it){
 if(!it||it.state!=='complete'||it.error)return {ok:false,reason:'not-complete'};
 const url=it.finalUrl||it.url;
 let urlName='';try{urlName=decodeURIComponent(new URL(url).pathname.split('/').pop()||'');}catch{}
 // 保存したファイル名を優先し、なければ（名前が付け替えられたときなど）URL のファイル名・種類で判断する
 const name=[base(it.filename),urlName].find(n=>/\.csv$/i.test(n))||(/^text\/csv\b/i.test(it.mime||'')?(urlName||'freee.csv').replace(/(\.csv)?$/i,'.csv'):'');
 if(!name)return {ok:false,reason:'not-csv'};
 const fromFreee=allowedUrl(url)||allowedUrl(it.referrer||'');
 if(!fromFreee)return {ok:false,reason:'not-freee'};   // freee 以外のダウンロードは見ない（記録もしない）
 if(!await get('consent',null)){await record({id:crypto.randomUUID(),name,at:new Date().toISOString(),status:'skipped',note:'了承が記録されていないため取り込みませんでした'});return {ok:false,reason:'no-consent'};}
 if((it.fileSize||it.totalBytes||0)>MAX_BYTES){await record({id:crypto.randomUUID(),name,at:new Date().toISOString(),status:'skipped',note:'12MBを超えるため取り込みませんでした'});return {ok:false,reason:'too-big'};}
 if(!allowedUrl(url)){await record({id:crypto.randomUUID(),name,at:new Date().toISOString(),status:'skipped',note:'中身を読めませんでした（freee 以外の場所からのダウンロード）。受信トレイに手で入れてください'});return {ok:false,reason:'unreadable'};}
 let text;
 try{const r=await fetch(url,{credentials:'include',redirect:'error',cache:'no-store'});if(!r.ok)throw Error(String(r.status));const b=new Uint8Array(await r.arrayBuffer());if(b.length>MAX_BYTES)throw Error('size');text=C.decode(b);}
 catch{await record({id:crypto.randomUUID(),name,at:new Date().toISOString(),status:'skipped',note:'中身を読めませんでした。受信トレイに手で入れてください'});return {ok:false,reason:'fetch'};}
 const c=C.classify(text);
 if(!c)return {ok:false,reason:'not-target'};   // 仕訳帳・月次推移以外は扱わない
 const sha=await C.sha256(text);
 const items=await get('items',[]);
 if(items.some(x=>x.sha256===sha&&x.status==='new'))return {ok:false,reason:'duplicate'};
 await record({id:crypto.randomUUID(),name,at:new Date().toISOString(),status:'new',sha256:sha,bytes:text.length,text,...c});
 return {ok:true,kind:c.kind};
}
globalThis.jikeikaIngest=ingest;   // テストから呼ぶための入口（同じ処理）

chrome.downloads.onChanged.addListener(async d=>{
 if(d.state?.current!=='complete')return;
 const [it]=await chrome.downloads.search({id:d.id});
 try{await ingest(it);}catch{}
});

chrome.runtime.onMessage.addListener((msg,sender,send)=>{
 (async()=>{
  if(sender.id!==chrome.runtime.id)return send({ok:false});
  if(msg?.type==='outbox/take'){   // ページの受け口へ渡す中身。送る直前に組み立てる
   const ob=await get('outbox',null);if(!ob)return send({ok:false});
   const items=await get('items',[]);const files=ob.items.map(id=>items.find(x=>x.id===id)).filter(x=>x&&x.text);
   if(files.length!==ob.items.length)return send({ok:false,reason:'送る予定のファイルの一部が見つかりません。拡張機能で選び直してください'});
   return send({ok:true,delivery:{type:'jikeika-ext/delivery',version:1,id:ob.id,
    envelope:{company:ob.company,source:'拡張機能（ダウンロード検知）',extVersion:chrome.runtime.getManifest().version,format:1,at:ob.at,files:files.map(f=>({name:f.name,sha256:f.sha256,kind:f.kind,period:f.period,rows:f.rows}))},
    files:files.map(f=>({name:f.name,text:f.text}))}});
  }
  if(msg?.type==='outbox/done'){   // 受け取られたら、中身を消して記録だけ残す
   const ob=await get('outbox',null);if(!ob||ob.id!==msg.id)return send({ok:false});
   const items=(await get('items',[])).map(x=>ob.items.includes(x.id)?{...x,text:undefined,status:'sent',sentAt:new Date().toISOString()}:x);
   await setItems(items);await chrome.storage.local.remove('outbox');return send({ok:true});
  }
  // freee の API を動かす操作は、拡張機能のページ（ポップアップ・登録案の画面）からだけ受け付ける。
  // file:// のページで動く content-app.js も同じ拡張機能の ID で送れるため、送り元のURLで分ける
  if(typeof msg?.type==='string'&&msg.type.startsWith('api/'))return send(fromExtensionPage(sender)?await apiMessage(msg):{ok:false,reason:'この操作は拡張機能の画面からだけできます'});
  if(typeof msg?.type==='string'&&msg.type.startsWith('write/'))return send(fromExtensionPage(sender)?await writeMessage(msg):{ok:false,reason:'この操作は拡張機能の画面からだけできます'});
  if(msg?.type==='items/refresh'){await setItems(await get('items',[]));return send({ok:true});}
  send({ok:false});
 })();
 return true;
});

/* ---------- freee の公式 API から直接読む ---------- */
const DIMS=['partner','item','section'];
let job=null;
async function setJob(j){job=j;await chrome.storage.local.set({apiJob:j});}
async function apiMessage(msg){
 try{
  if(msg.type==='api/status'){const c=await get('apiClient',null),t=await get('apiToken',null);return {ok:true,client:!!c,clientId:c?.client_id||'',loggedIn:!!t?.refresh,redirect:FA.redirectUri(),job:await get('apiJob',null)};}
  if(msg.type==='api/saveClient'){
   const id=String(msg.client_id||'').trim(),sec=String(msg.client_secret||'').trim();
   if(!/^[\x21-\x7e]{4,200}$/.test(id)||!/^[\x21-\x7e]{4,400}$/.test(sec))return {ok:false,reason:'Client ID と Client Secret を確かめてください'};
   await chrome.storage.local.set({apiClient:{client_id:id,client_secret:sec}});return {ok:true};
  }
  if(msg.type==='api/forget'){await chrome.storage.session.remove('writeToken');await chrome.storage.local.remove(['apiClient','apiToken','apiJob','apiCompany',...PROPOSAL_KEYS,'proposalEdits']);return {ok:true};}
  if(!await get('consent',null))return {ok:false,reason:'先に顧問先の了承を記録してください'};
  if(msg.type==='api/login'){await FA.login();return {ok:true};}
  if(msg.type==='api/logout'){await chrome.storage.session.remove('writeToken');await chrome.storage.local.remove(['apiToken','apiCompany',...PROPOSAL_KEYS]);return {ok:true};}
  if(msg.type==='api/companies'){
   // このログインで見られる事業所（＝このアプリが今つながっている事業所）。名前とIDだけ
   const list=await FA.companies();
   if(list.length!==1)return {ok:true,companies:list};
   const d=await FA.companyDetail(list[0].id);let fy=null;try{fy=FA.fiscalRange(d,msg.year||null);}catch(e){if(!(e instanceof FA.Stop))throw e;}
   await chrome.storage.local.set({apiCompany:d});
   return {ok:true,companies:list,company:{id:d.id,name:d.name},fiscal:fy?{start:fy.target.start_date,end:fy.target.end_date,months:fy.months.length,prior:!!fy.prior}:null,years:[...new Set(d.fiscal_years.map(f=>+f.start_date.slice(0,4)))].sort()};
  }
  if(msg.type==='api/start'){
   if(job?.state==='running')return {ok:false,reason:'取得の途中です'};
   const d=await get('apiCompany',null);
   if(!d)return {ok:false,reason:'先に事業所を確かめてください'};
   if(String(msg.confirmId).trim()!==String(d.id))return {ok:false,reason:'事業所IDが一致しないため、取得しませんでした'};
   const tags=(msg.tags||DIMS).filter(t=>DIMS.includes(t));if(!tags.length)return {ok:false,reason:'タグを1つ以上選んでください'};
   runJob(d,msg.year?+msg.year:null,tags,msg.prior!==false);
   return {ok:true};
  }
  if(msg.type==='api/proposals'){   // v4.6 段階1：未処理の明細の登録案を作る（読み取りだけ。freee には書かない）
   const pj=await get('proposalJob',null);
   if(job?.state==='running'||pj?.state==='running')return {ok:false,reason:'取得の途中です'};
   const d=await get('apiCompany',null);
   if(!d)return {ok:false,reason:'先にポップアップで事業所を確かめてください'};
   if(String(msg.confirmId??'').trim()!==String(d.id))return {ok:false,reason:'事業所IDが一致しないため、読み取りませんでした'};
   runProposals(d);
   return {ok:true};
  }
  return {ok:false,reason:'不明な操作です'};
 }catch(e){return {ok:false,reason:e instanceof FA.Stop||e instanceof globalThis.JikeikaConvert.ConvertError?e.message:'想定外のエラー（'+(e?.name||'Error')+'）'};}
}
async function runJob(company,year,tags,prior){
 const started=new Date().toISOString();
 let total=0;try{const f=FA.fiscalRange(company,year);total=((prior&&f.prior)?2:1)*3+tags.length*(2*f.months.length+1);}catch{}
 await setJob({state:'running',company:company.name,companyId:company.id,step:'準備',calls:0,total,at:started});
 const progress=async step=>{await setJob({...job,step,calls:FA.calls});};
 try{
  const r=await FA.fetchAll({company,year,tags,prior},progress);
  const at=new Date().toISOString(),ids=[];
  const items=(await get('items',[])).filter(x=>!(x.status==='new'&&x.source==='api'&&x.company===company.name));   // 同じ事業所の前回の取得（未送信）は置き換える
  for(const f of r.files){const id=crypto.randomUUID();ids.push(id);items.unshift({id,name:f.name,at,status:'new',source:'api',sha256:await C.sha256(f.text),bytes:f.text.length,text:f.text,kind:f.kind,label:f.label,company:company.name,period:f.period,rows:f.rows});}
  await setItems(items);
  await chrome.storage.local.set({outbox:{id:crypto.randomUUID().replace(/-/g,''),company:company.name,items:ids,at}});
  await setJob({state:'done',company:company.name,companyId:company.id,step:'完了',calls:r.calls,total:r.calls,summary:r.summary,files:r.files.length,list:r.files.map(f=>({name:f.label,rows:f.rows})),at});
 }catch(e){
  const reason=e instanceof FA.Stop||e instanceof globalThis.JikeikaConvert.ConvertError?e.message:'想定外のエラー（'+(e?.name||'Error')+'）';
  await setJob({state:'error',company:company.name,companyId:company.id,step:job?.step||'',calls:FA.calls,reason,at:new Date().toISOString()});
 }
}

/* ---------- v4.6 段階1：登録案（freee には書かない） ---------- */
// 登録案の取得結果（明細の摘要・取引先名を含む）は、ログアウト・連携の削除で消し、7日たったら消す。直し（proposalEdits）は ID と状態だけ
const PROPOSAL_KEYS=['proposalSet','proposalJob'],PROPOSAL_DAYS=7;
async function expireProposals(){const p=await get('proposalSet',null);if(p&&!(Date.parse(p.at)>=Date.now()-PROPOSAL_DAYS*864e5))await chrome.storage.local.remove(PROPOSAL_KEYS);}
expireProposals();
const ymd=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
async function runProposals(company){
 // 開発用テスト事業所を貼ったトークンでつないだときは、そのトークンで読む（読み取りの許可リストのまま）
 const wt=(await chrome.storage.session.get('writeToken')).writeToken;
 const testToken=wt?.test&&wt.companyId===company.id&&FW.isTestCompany(company)?wt.token:null;
 const PC=globalThis.ReviewProposalCore,now=new Date(),to=ymd(now),from=ymd(new Date(now.getFullYear()-2,now.getMonth(),1));
 const setP=async j=>chrome.storage.local.set({proposalJob:j});
 await setP({state:'running',companyId:company.id,step:'準備',calls:0,at:now.toISOString()});
 try{
  FA.useToken(testToken);
  const d=await FA.fetchBookkeeping({company,from,to},async step=>setP({state:'running',companyId:company.id,step,calls:FA.calls,at:now.toISOString()}));
  const proposals=PC.propose(d),link=PC.linkHistory(d.walletTxns,d.deals).stats;
  const masters={accountItems:d.accountItems,taxes:d.taxes,partners:d.partners,items:d.items,sections:d.sections,walletables:d.walletables};
  await chrome.storage.local.set({proposalSet:{company:{id:company.id,name:company.name},from,to,at:new Date().toISOString(),calls:d.calls,link,proposals,masters}});
  await setP({state:'done',companyId:company.id,step:'完了',calls:d.calls,count:proposals.length,at:new Date().toISOString()});
 }catch(e){
  await setP({state:'error',companyId:company.id,reason:e instanceof FA.Stop?e.message:'想定外のエラー（'+(e?.name||'Error')+'）',at:new Date().toISOString()});
 }finally{FA.useToken(null);}
}

/* ---------- v4.6 段階2（試作）：確認済みの案を freee に登録する（テスト事業所で試す） ---------- */
const TOKEN_RE=/^[A-Za-z0-9._~+\/=-]{20,4096}$/;
let writing=false;
async function writeMessage(msg){
 try{
  if(!await get('consent',null))return {ok:false,reason:'先に顧問先の了承を記録してください'};
  const set=await get('proposalSet',null),d=await get('apiCompany',null);
  if(msg.type==='write/status'){const t=(await chrome.storage.session.get('writeToken')).writeToken;return {ok:true,hasToken:!!t?.token,tokenCompany:t?.companyId??null,log:await get('writeLog',[]),busy:writing};}
  if(msg.type==='write/forget'){await chrome.storage.session.remove('writeToken');return {ok:true};}
  if(msg.type==='write/testConnect'){
   // 開発用テスト事業所で試す：開発者ページのトークンで事業所を確かめ、読み取り（登録案づくり）にも同じトークンを使う。
   // 読み取りは api.js の読み取りの許可リストのまま。トークンは storage.session だけに置き、apiToken（読み取り用の保存）には入れない
   const token=String(msg.token||'').trim();if(!TOKEN_RE.test(token))return {ok:false,reason:'アクセストークンの形が違います（開発者ページの「クリップボードにコピー」で写してください）'};
   const id=Number(String(msg.confirmId??'').trim());if(!Number.isSafeInteger(id)||id<=0)return {ok:false,reason:'事業所IDを数字で入れてください'};
   let dd;try{FA.useToken(token);dd=await FA.companyDetail(id);}finally{FA.useToken(null);}
   if(!FW.isTestCompany(dd))return {ok:false,reason:`段階2では「${FW.TEST_COMPANY_NAME}」でだけ試せます（この事業所は「${dd.name}」）`};
   await chrome.storage.session.set({writeToken:{token,companyId:id,test:true,at:new Date().toISOString()}});
   await chrome.storage.local.set({apiCompany:dd});
   return {ok:true,company:{id:dd.id,name:dd.name}};
  }
  if(!set||!d||set.company.id!==d.id)return {ok:false,reason:'先に登録案を作ってください（つないでいる事業所と登録案の事業所が違います）'};
  if(String(msg.confirmId??'').trim()!==String(d.id))return {ok:false,reason:'事業所IDが一致しないため、何もしませんでした'};
  // 作業台帳：登録の記録（事業所・明細・取引・証憑の印・結果・確認した人）を保存・読み込む。トークンは入っていない
  if(msg.type==='write/exportLog')return {ok:true,ledger:{kind:'review-link-ledger',version:1,company:{id:d.id,name:d.name},at:new Date().toISOString(),entries:(await get('writeLog',[])).filter(e=>e.company?.id===d.id)}};
  if(msg.type==='write/importLog'){
   const L=msg.ledger;if(!L||L.kind!=='review-link-ledger'||L.version!==1||L.company?.id!==d.id||!Array.isArray(L.entries))return {ok:false,reason:'この事業所の作業台帳ではありません'};
   const STATES=['done','skipped','failed','unknown','sending','undone'],ok=e=>e&&typeof e.runId==='string'&&/^[0-9a-z]{1,20}$/.test(e.runId)&&e.company?.id===d.id&&Array.isArray(e.results)&&e.results.every(r=>r&&STATES.includes(r.state)&&(Number.isSafeInteger(r.txnId)||/^B-[0-9a-f]{16}$/.test(String(r.txnId)))&&(r.receiptHash===undefined||/^[0-9a-f]{64}$/.test(r.receiptHash)));
   const cur=await get('writeLog',[]),have=new Set(cur.map(e=>e.runId)),add=L.entries.filter(e=>ok(e)&&!have.has(e.runId)).map(e=>({...JSON.parse(JSON.stringify(e)),imported:true,importedAt:new Date().toISOString()}));   // 読み込んだ記録は、二重登録を止めるためだけに使う（取り消しには使わない）
   await chrome.storage.local.set({writeLog:[...cur,...add].sort((a,b)=>String(b.at).localeCompare(String(a.at))).slice(0,1000)});
   return {ok:true,added:add.length,ignored:L.entries.length-add.length};
  }
  if(msg.type==='write/settle'){   // 立替の相手科目（事業所ごと）。private：その科目で決済／unsettled：未決済（未払金など）
   const type=msg.settle?.type,aid=Number(msg.settle?.account_item_id);
   if(!['private','unsettled'].includes(type)||type==='private'&&!(set.masters.accountItems||[]).some(x=>x.id===aid&&x.available!==false))return {ok:false,reason:'立替の相手科目を選んでください'};
   const all=await get('settleSettings',{});all[d.id]=type==='private'?{type,account_item_id:aid}:{type};await chrome.storage.local.set({settleSettings:all});return {ok:true};
  }
  if(!FW.isTestCompany(d))return {ok:false,reason:`段階2では「${FW.TEST_COMPANY_NAME}」にだけ登録できます`};
  if(msg.type==='write/setToken'){
   const token=String(msg.token||'').trim();if(!TOKEN_RE.test(token))return {ok:false,reason:'アクセストークンの形が違います'};
   await chrome.storage.session.set({writeToken:{token,companyId:d.id,at:new Date().toISOString()}});   // ブラウザを閉じると消える
   return {ok:true};
  }
  const tk=(await chrome.storage.session.get('writeToken')).writeToken;
  if(!tk?.token||tk.companyId!==d.id)return {ok:false,reason:'この事業所の書き込み用のトークンが入っていません'};
  // 二重押し・service worker の再起動に備え、処理中の印を session にも置く（10分で切れる）
  const lock=(await chrome.storage.session.get('writeLock')).writeLock;
  if(writing||lock&&Date.now()-lock<10*60e3)return {ok:false,reason:'登録・取り消しの途中です（止まったままなら10分後にやり直せます）'};
  writing=true;await chrome.storage.session.set({writeLock:Date.now()});
  try{
   const log=await get('writeLog',[]);
   const save=async entry=>{const l=(await get('writeLog',[])).filter(x=>x.runId!==entry.runId);l.unshift(entry);await chrome.storage.local.set({writeLog:l.slice(0,1000)});};
   if(msg.type==='write/register'){
    const PM=globalThis.ProposalsModel,M=PM.masterLists(set.masters),rows=PM.build(set.proposals,set.masters,set.masters.walletables);
    PM.restore(rows,(await get('proposalEdits',{}))[d.id],M);
    // 登録済み（done）と、結果が分からないもの（sending・unknown：途中で止まった・通信が切れた）は送らない。後者は freee の画面で人が確かめる
    const want=new Set((msg.txnIds||[]).map(x=>/^B-/.test(String(x))?String(x):Number(x))),done=new Set(log.filter(e=>e.company.id===d.id).flatMap(e=>e.results.filter(r=>['done','sending','unknown'].includes(r.state)&&!e.undone?.some(u=>u.txnId===r.txnId&&u.state==='undone')).map(r=>r.txnId)));
    const pick=rows.filter(r=>r.status==='checked'&&want.has(r.id)&&!done.has(r.id)&&!PM.cannotCheck(r,M));
    const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(PM.planText(d.id,rows.filter(r=>want.has(r.id))))))].map(b=>b.toString(16).padStart(2,'0')).join('');
    if(pick.length&&msg.digest!==digest)return {ok:false,reason:'確かめの画面で見た内容と、登録しようとした内容が違うため送りませんでした。画面を開き直してください'};
    if(!pick.length)return {ok:false,reason:'登録できる「確認済み」の明細がありません（登録済みのものは除いています）'};
    const byId=new Map(set.proposals.map(p=>[p.txn.id,p.txn]));
    // 同じ証憑（同じファイル）は2回登録しない
    const usedHash=new Set(log.filter(e=>e.company.id===d.id).flatMap(e=>e.results.filter(r=>r.receiptHash&&['done','sending','unknown'].includes(r.state)&&!e.undone?.some(u=>u.txnId===r.txnId&&u.state==='undone')).map(r=>r.receiptHash)));
    const settle=(await get('settleSettings',{}))[d.id]||null;
    const openTxns=set.proposals.map(p=>p.txn).filter(t=>t.status===1);
    const day=s=>Date.parse(s+'T00:00:00Z')/864e5;
    // 証憑付き（C）は、画面から届いたファイルが、確認したときの証憑と同じ（SHA-256 が一致）ときだけ送る
    const held=[],items=[];
    for(const r of pick){
     if(r.evidence&&usedHash.has(r.evidence.hash)){held.push({txnId:r.id,reason:'同じ証憑は、もう登録しています'});continue;}
     let it;
     if(r.kind==='B'){
      // 立替経費：同じ金額・近い日付の未処理の明細があれば、明細と消し込む方（C）の取り違えかもしれないので止める
      const twin=openTxns.find(t=>t.amount===r.amount&&t.entry_side==='expense'&&Math.abs(day(t.date)-day(r.date))<=7);
      if(twin){held.push({txnId:r.id,reason:`同じ金額（${r.amount}円）・近い日付（${twin.date}）の未処理の明細があります。立替ではなく、明細と消し込む方ではありませんか`});continue;}
      if(!settle||(settle.type==='private'&&!M.account_item_id.some(x=>x.id===settle.account_item_id))){held.push({txnId:r.id,reason:'立替の相手科目（事業主借・役員借入金など）を、画面で選んでください'});continue;}
      if(!r.verified){held.push({txnId:r.id,reason:'証憑を見て確かめた印がありません'});continue;}
      it={kind:'B',txnId:r.id,date:r.date,amount:r.amount,side:'expense',fields:r.fields,settle};
     }else{
      const t=byId.get(r.id);it={txnId:r.id,date:t.date,amount:t.amount,side:t.entry_side,walletable_type:t.walletable_type,walletable_id:t.walletable_id,fields:r.fields};
      if(r.kind==='R')Object.assign(it,{kind:'R',target:{deal_id:r.target.deal_id}});
     }
     if(r.evidence){
      const f=msg.files?.[r.id];
      if(!f||typeof f.b64!=='string'){held.push({txnId:r.id,reason:'証憑のファイルがありません（画面で証憑を読み込み直してください）'});continue;}
      let bytes;try{bytes=Uint8Array.from(atob(f.b64),c=>c.charCodeAt(0));}catch{held.push({txnId:r.id,reason:'証憑のファイルを読めませんでした'});continue;}
      if(bytes.length>30*1024*1024){held.push({txnId:r.id,reason:'証憑が30MBを超えています'});continue;}
      const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
      if(hash!==r.evidence.hash){held.push({txnId:r.id,reason:'証憑のファイルが、確認したときのものと違います'});continue;}
      it.receiptHash=hash;it.receipt={name:r.evidence.name||'receipt',mime:/^(application\/pdf|image\/(png|jpeg|webp|gif))$/.test(r.evidence.mime)?r.evidence.mime:'application/octet-stream',bytes};
     }
     items.push(it);
    }
    if(!items.length)return {ok:false,reason:'送れる明細がありません：'+held.map(h=>h.reason).join('／'),held};
    const plan={company:{id:d.id,name:d.name},by:pick[0].by||null,items};
    const runId=Date.now().toString(36),entry={runId,company:plan.company,at:new Date().toISOString(),by:plan.by,count:plan.items.length,results:[]};
    const r=await FW.register({token:tk.token,plan,runId,onStep:async res=>{entry.results=res.map(x=>({...x}));await save(entry);}});
    const hashOf=new Map(pick.filter(x=>x.evidence).map(x=>[x.id,x.evidence.hash]));
    entry.results=[...r.results.map(x=>hashOf.has(x.txnId)?{...x,receiptHash:hashOf.get(x.txnId)}:x),...held.map(h=>({...h,state:'skipped'}))];await save(entry);
    return {ok:true,runId,results:entry.results};
   }
   if(msg.type==='write/undo'){
    const entry=log.find(e=>e.runId===msg.runId&&e.company.id===d.id);if(!entry)return {ok:false,reason:'その登録の記録が見つかりません'};
    if(entry.imported)return {ok:false,reason:'読み込んだ作業台帳の記録は、取り消しには使えません（この拡張機能で登録した記録だけ取り消せます）'};
    entry.undone=await FW.undo({token:tk.token,company:entry.company,results:entry.results,onStep:async o=>{entry.undone=o.map(x=>({...x}));await save(entry);}});
    entry.undoneAt=new Date().toISOString();await save(entry);
    return {ok:true,undone:entry.undone};
   }
  }finally{writing=false;await chrome.storage.session.remove('writeLock');}
  return {ok:false,reason:'不明な操作です'};
 }catch(e){return {ok:false,reason:e instanceof FW.Stop||e instanceof FA.Stop?e.message:'想定外のエラー（'+(e?.name||'Error')+'）'};}
}
