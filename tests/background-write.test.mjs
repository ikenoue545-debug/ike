// v4.6 段階2（試作）：本体（background）の write/…。登録する行は、保存された「確認済み」から本体が組み立て、画面から届いた中身は使わない
//   node --test tests/background-write.test.mjs   （ブラウザなし。chrome の API と freee を差し替える）
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const PC=require('../src/v46/proposal-core.js'),PM=require('../extension/proposals-model.js'),FB=require('./fixtures/fake-bookkeeping.js');
const ID='abcdefghijklmnopabcdefghijklmnop',BASE=`chrome-extension://${ID}/`,PAGE={id:ID,url:BASE+'proposals.html',tab:{id:3}};
const local={},session={};
const area=o=>({get:async k=>Array.isArray(k)?Object.fromEntries(k.map(x=>[x,o[x]])):({[k]:o[k]}),set:async v=>Object.assign(o,v),remove:async k=>{for(const x of [].concat(k))delete o[x];}});
let onMessage=null;const noop=()=>{};
globalThis.chrome={runtime:{id:ID,getURL:p=>BASE+p,getManifest:()=>({version:'0',host_permissions:['https://*.freee.co.jp/*']}),onMessage:{addListener:f=>{onMessage=f;}}},
 identity:{getRedirectURL:p=>`https://${ID}.chromiumapp.org/${p}`},downloads:{onChanged:{addListener:noop},search:async()=>[]},action:{setBadgeText:async()=>{}},
 storage:{local:area(local),session:area(session),onChanged:{addListener:noop}}};
// freee：create_deal だけ受ける（送った明細 ID を記録）
const sent=[];
globalThis.fetch=async(url,init={})=>{
 const u=new URL(url),m=init.method||'GET';let x;
 const j=(o,st=200)=>new Response(JSON.stringify(o),{status:st,headers:{'content-type':'application/json'}});
 if(m==='GET'&&/^\/api\/1\/companies\/1$/.test(u.pathname))return j({company:{id:1,display_name:'開発用テスト事業所'}});
 if(m==='GET'&&(x=u.pathname.match(/^\/api\/1\/wallet_txns\/(\d+)$/))){const t=FB.build().txns.find(t=>t.id===+x[1]);return j({wallet_txn:{...t,status:sent.includes(t.id)?2:t.status}});}
 if(m==='POST'&&(x=u.pathname.match(/^\/api\/1\/wallet_txns\/(\d+)\/create_deal$/))){sent.push(+x[1]);return j({deal_ids:[5000+sent.length]});}
 return j({},404);
};
const realTimeout=globalThis.setTimeout;globalThis.setTimeout=fn=>realTimeout(fn,0);
// ブラウザでは UMD の部品が globalThis に載る。Node では CommonJS として読まれるので、同じ形にしておく
globalThis.ProposalsModel=PM;globalThis.ReviewProposalCore=PC;
await import('../extension/background.js');
const send0=(msg,sender=PAGE)=>new Promise(res=>onMessage(msg,sender,res));
// 画面と同じく、登録する行の「確認の印」を付けて送る（digest:null を渡すと付けない）
async function digestOf(ids,cid=1){
 const set=local.proposalSet;if(!set)return '';const M=PM.masterLists(set.masters),rows=PM.build(set.proposals,set.masters,set.masters.walletables);
 PM.restore(rows,(local.proposalEdits||{})[cid],M);const want=new Set(ids.map(x=>/^B-/.test(String(x))?String(x):Number(x)));
 const h=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(PM.planText(cid,rows.filter(r=>want.has(r.id)))));return [...new Uint8Array(h)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
const send=async(msg,sender=PAGE)=>send0(msg.type==='write/register'&&!('digest' in msg)?{...msg,digest:await digestOf(msg.txnIds||[])}:msg,sender);

// 登録案（架空）と、人の直し・確認を保存した状態にする
const D=FB.build(),data={walletables:D.walletables,walletTxns:D.txns,deals:D.deals,accountItems:D.account_items,taxes:D.taxes,partners:D.partners,items:D.items,sections:D.sections,userMatchers:D.user_matchers};
const proposals=PC.propose(data),M=PM.masterLists(data),rows=PM.build(proposals,data,data.walletables),by=Object.fromEntries(rows.map(r=>[r.description,r]));
PM.setStatus(by['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ'],'checked',M,'架空 確認者');PM.setStatus(by['ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ'],'checked',M,'架空 確認者');PM.setStatus(by['ｱﾏｿﾞﾝ ﾃｽﾄ'],'hold',M);
Object.assign(local,{consent:{at:'x'},apiCompany:{id:1,name:'開発用テスト事業所',fiscal_years:[]},
 proposalSet:{company:{id:1,name:'開発用テスト事業所'},from:'2024-11-01',to:'2026-11-29',at:new Date().toISOString(),calls:0,link:{},proposals,masters:{...data}},
 proposalEdits:{1:PM.saved(rows)}});
const TOKEN='good-token-'+'x'.repeat(20);

test('file:// のページからの write/… は断る',async()=>{
 for(const type of ['write/setToken','write/register','write/undo','write/status'])
  assert.match((await send({type,confirmId:'1',token:TOKEN},{id:ID,url:'file:///C:/x.html',tab:{id:1}})).reason,/拡張機能の画面からだけ/);
 assert.deepEqual(session,{});
});

test('トークンは事業所IDを確かめてから chrome.storage.session に置く（ディスクの local には置かない）',async()=>{
 assert.match((await send({type:'write/setToken',token:TOKEN,confirmId:'2'})).reason,/一致しない/);
 assert.match((await send({type:'write/setToken',token:'short',confirmId:'1'})).reason,/形が違います/);
 assert.equal((await send({type:'write/setToken',token:TOKEN,confirmId:'1'})).ok,true);
 assert.equal(session.writeToken.token,TOKEN);assert.ok(!JSON.stringify(local).includes(TOKEN));
});

test('登録：画面が送った ID のうち、保存された「確認済み」で未登録のものだけを、本体が組み立てて送る',async()=>{
 const ids=rows.map(r=>r.id);   // 画面が全部の ID を送ってきても
 {const n=sent.length,bad=await send({type:'write/register',confirmId:'1',txnIds:ids,digest:'0'.repeat(64)});assert.equal(bad.ok,false);assert.match(bad.reason,/見た内容と/);assert.equal(sent.length,n,'印が違えば freee に送らない');}
 const r=await send({type:'write/register',confirmId:'1',txnIds:ids});
 assert.equal(r.ok,true,r.reason);
 assert.deepEqual(sent.sort(),[by['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ'].id,by['ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ'].id].sort());
 const log=local.writeLog;assert.equal(log.length,1);assert.equal(log[0].by,'架空 確認者');assert.ok(!JSON.stringify(log).includes(TOKEN));
 // もう一度押しても、登録済みは送らない
 const again=await send({type:'write/register',confirmId:'1',txnIds:ids});assert.equal(again.ok,false);assert.match(again.reason,/登録できる/);assert.equal(sent.length,2);
});

test('トークンを消すと登録できない。事業所IDが違えば何もしない',async()=>{
 await send({type:'write/forget'});assert.equal(session.writeToken,undefined);
 assert.match((await send({type:'write/register',confirmId:'1',txnIds:[1]})).reason,/トークンが入っていません/);
 assert.match((await send({type:'write/register',confirmId:'9',txnIds:[1]})).reason,/一致しない/);
});

test('途中で止まった登録（sending）・結果が分からない登録（unknown）の明細は、もう一度押しても送らない。処理中の印があれば断る',async()=>{
 const t=by['ｶｸｳｼｮｳﾃﾝ'];PM.setStatus(t,'checked',M,'架空 確認者');local.proposalEdits={1:PM.saved(rows)};
 local.writeLog=[{runId:'old',company:{id:1,name:'開発用テスト事業所'},at:'x',count:1,results:[{txnId:t.id,state:'sending'}]},...local.writeLog];
 await send({type:'write/setToken',token:TOKEN,confirmId:'1'});
 const before=sent.length,r=await send({type:'write/register',confirmId:'1',txnIds:[t.id]});
 assert.equal(r.ok,false);assert.equal(sent.length,before);
 session.writeLock=Date.now();
 assert.match((await send({type:'write/register',confirmId:'1',txnIds:[t.id]})).reason,/途中です/);delete session.writeLock;
});

test('証憑付き（C）：確認したときの証憑と同じファイル（SHA-256 が一致）でなければ送らない',async()=>{
 const {createHash}=await import('node:crypto');
 const t=by['ｶｸｳｺｰﾋｰ'],bytes=Buffer.from('%PDF-1.4 架空の領収書'),hash=createHash('sha256').update(bytes).digest('hex');
 PM.setField(t,'account_item_id',205,M);PM.setField(t,'tax_code',136,M);PM.setEvidence(t,{hash,name:'領収書.pdf',mime:'application/pdf'});PM.setStatus(t,'checked',M,'架空 確認者');
 local.proposalEdits={1:PM.saved(rows)};
 await send({type:'write/setToken',token:TOKEN,confirmId:'1'});
 let r=await send({type:'write/register',confirmId:'1',txnIds:[t.id]});
 assert.equal(r.ok,false);assert.match(r.reason,/証憑のファイルがありません/);
 r=await send({type:'write/register',confirmId:'1',txnIds:[t.id],files:{[t.id]:{b64:Buffer.from('別のファイル').toString('base64')}}});
 assert.equal(r.ok,false);assert.match(r.reason,/確認したときのものと違います/);
 assert.ok(!sent.includes(t.id));
});

test('立替経費（B）：相手科目を選ぶまで送らない。同じ金額・近い日付の未処理の明細があれば止める',async()=>{
 const {createHash}=await import('node:crypto');
 const mk=(total,date,name)=>{const bytes=Buffer.from('%PDF '+name);return {bytes,doc:{hash:createHash('sha256').update(bytes).digest('hex'),name,mime:'application/pdf',facts:{date,total,counterparty:'架空交通',suggested_account:'会議費',tax_lines:[{rate:10,amount:total}]}}};};
 const a=mk(4400,'2026-11-10','立替A.pdf'),twin=mk(680,'2026-11-21','立替B.pdf');   // 680円・11/21 はカードの未処理の明細と同じ
 const ba=PM.buildB(a.doc,M,{}),bb=PM.buildB(twin.doc,M,{});rows.push(ba,bb);
 PM.setBVerified(ba,true);PM.setBVerified(bb,true);PM.setStatus(ba,'checked',M,'架空 確認者');PM.setStatus(bb,'checked',M,'架空 確認者');local.proposalEdits={1:PM.saved(rows)};
 await send({type:'write/setToken',token:TOKEN,confirmId:'1'});
 const files={[ba.id]:{b64:a.bytes.toString('base64')},[bb.id]:{b64:twin.bytes.toString('base64')}};
 let r=await send({type:'write/register',confirmId:'1',txnIds:[ba.id,bb.id],files});
 assert.equal(r.ok,false);assert.match(r.reason,/相手科目/);assert.match(r.reason,/明細と消し込む方/);
 assert.match((await send({type:'write/settle',confirmId:'1',settle:{type:'private',account_item_id:99999}})).reason,/選んでください/);
 assert.equal((await send({type:'write/settle',confirmId:'1',settle:{type:'unsettled'}})).ok,true);
 assert.deepEqual(local.settleSettings[1],{type:'unsettled'});
});

test('開発用テスト事業所で試す：貼ったトークンで事業所を確かめて session に置き、案づくりの事業所にする。名前が違えば断る',async()=>{
 const keep={...local},keepS={...session};
 try{
  for(const k of Object.keys(session))delete session[k];delete local.apiCompany;
  assert.match((await send({type:'write/testConnect',token:'short',confirmId:'1'})).reason,/形が違います/);
  assert.match((await send({type:'write/testConnect',token:TOKEN,confirmId:'x'})).reason,/数字/);
  const r=await send({type:'write/testConnect',token:TOKEN,confirmId:'1'});
  assert.equal(r.ok,true,r.reason);assert.equal(r.company.name,'開発用テスト事業所');
  assert.equal(session.writeToken.token,TOKEN);assert.equal(session.writeToken.test,true);assert.equal(local.apiCompany.id,1);
  assert.ok(!JSON.stringify(local).includes(TOKEN),'トークンは local に置かない');
  // 名前が違う事業所はつながない
  for(const k of Object.keys(session))delete session[k];delete local.apiCompany;
  const real=globalThis.fetch;globalThis.fetch=async(url,init)=>new URL(url).pathname==='/api/1/companies/1'?new Response(JSON.stringify({company:{id:1,display_name:'架空商事株式会社'}}),{status:200,headers:{'content-type':'application/json'}}):real(url,init);
  try{const n=await send({type:'write/testConnect',token:TOKEN,confirmId:'1'});assert.equal(n.ok,false);assert.match(n.reason,/開発用テスト事業所」でだけ/);}finally{globalThis.fetch=real;}
  assert.equal(session.writeToken,undefined);assert.equal(local.apiCompany,undefined);
 }finally{Object.assign(local,keep);Object.assign(session,keepS);}
});

test('登録案の事業所が「開発用テスト事業所」でなければ、登録もトークンの受け取りもしない',async()=>{
 const keep={apiCompany:local.apiCompany,proposalSet:local.proposalSet},before=sent.length;
 try{
  local.apiCompany={...local.apiCompany,name:'架空商事株式会社'};local.proposalSet={...local.proposalSet,company:{id:1,name:'架空商事株式会社'}};
  for(const type of ['write/setToken','write/register'])assert.match((await send({type,confirmId:'1',token:TOKEN,txnIds:rows.map(r=>r.id)})).reason,/開発用テスト事業所」にだけ/,type);
  assert.equal(sent.length,before);
 }finally{Object.assign(local,keep);}
});

test('作業台帳：この事業所の記録だけを保存し、読み込みは形を確かめて重ならない分だけ足す（トークンは入らない）',async()=>{
 await send({type:'write/setToken',token:TOKEN,confirmId:'1'});
 const ex=await send({type:'write/exportLog',confirmId:'1'});assert.equal(ex.ok,true);assert.ok(!JSON.stringify(ex.ledger).includes(TOKEN));
 assert.ok(ex.ledger.entries.every(e=>e.company.id===1));
 const before=local.writeLog.length;
 const L={...ex.ledger,entries:[...ex.ledger.entries,{runId:'zz1',company:{id:1},at:'2026-11-01T00:00:00Z',results:[{txnId:12345,state:'done',receiptHash:'c'.repeat(64)}]},{runId:'bad!',company:{id:1},results:[]},{runId:'zz2',company:{id:2},results:[]}]};
 const im=await send({type:'write/importLog',confirmId:'1',ledger:L});assert.equal(im.ok,true);assert.equal(im.added,1);
 assert.equal(local.writeLog.length,before+1);
 assert.match((await send({type:'write/importLog',confirmId:'1',ledger:{...L,company:{id:2}}})).reason,/この事業所/);
});
