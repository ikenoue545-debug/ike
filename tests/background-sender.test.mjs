// v4.6：freee の API を動かす操作（api/…）は、拡張機能のページからだけ受け付ける。file:// のページ（content-app.js）からは断る
//   node --test tests/background-sender.test.mjs   （ブラウザなし。chrome の API を差し替える）
import test from 'node:test';
import assert from 'node:assert/strict';
const ID='abcdefghijklmnopabcdefghijklmnop',BASE=`chrome-extension://${ID}/`;
const store={consent:{at:'2026-11-29T00:00:00Z'},apiCompany:{id:1,name:'架空事業所',fiscal_years:[]},proposalSet:{at:new Date().toISOString()}};
let onMessage=null;const noop=()=>{};
globalThis.chrome={
 runtime:{id:ID,getURL:p=>BASE+p,getManifest:()=>({version:'0',host_permissions:['https://*.freee.co.jp/*']}),onMessage:{addListener:f=>{onMessage=f;}}},
 identity:{getRedirectURL:p=>`https://${ID}.chromiumapp.org/${p}`},
 downloads:{onChanged:{addListener:noop},search:async()=>[]},
 action:{setBadgeText:async()=>{}},
 storage:{session:{get:async k=>({}),set:async()=>{},remove:async()=>{}},local:{get:async k=>Array.isArray(k)?Object.fromEntries(k.map(x=>[x,store[x]])):({[k]:store[k]}),set:async o=>Object.assign(store,o),remove:async k=>{for(const x of [].concat(k))delete store[x];}},onChanged:{addListener:noop}},
};
globalThis.fetch=async()=>{throw Error('通信しないはず');};
await import('../extension/background.js');
const send=(msg,sender)=>new Promise(res=>{onMessage(msg,sender,res);});

test('file:// のページからの api/… は断る（事業所IDが合っていても）',async()=>{
 for(const type of ['api/proposals','api/start','api/login','api/status','api/forget']){
  const r=await send({type,confirmId:'1'},{id:ID,url:'file:///C:/Users/x/%E8%87%AA%E8%A8%88%E5%8C%96.html',tab:{id:1}});
  assert.equal(r.ok,false,type);assert.match(r.reason,/拡張機能の画面からだけ/,type);
 }
 assert.ok(store.proposalSet,'断ったので何も消していない');
});

test('拡張機能のページからは受け付ける。事業所IDが違えば読み取りを始めない',async()=>{
 const r=await send({type:'api/status'},{id:ID,url:BASE+'popup.html'});assert.equal(r.ok,true,JSON.stringify(r));
 const w=await send({type:'api/proposals',confirmId:'999'},{id:ID,url:BASE+'proposals.html',tab:{id:2}});
 assert.equal(w.ok,false);assert.match(w.reason,/事業所IDが一致しない/);
 assert.equal(store.proposalJob,undefined);
});

test('ほかの拡張機能や、拡張機能の URL を名乗るだけの送り元は断る',async()=>{
 assert.equal((await send({type:'api/status'},{id:'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',url:BASE+'popup.html'})).ok,false);
 assert.equal((await send({type:'api/status'},{id:ID,url:'https://evil.example/'+BASE})).ok,false);
});

test('ログアウトすると、登録案の取得結果（明細の写し）も消す',async()=>{
 store.proposalSet={at:new Date().toISOString()};store.proposalJob={state:'done'};store.proposalEdits={1:{}};
 await send({type:'api/logout'},{id:ID,url:BASE+'popup.html'});
 assert.equal(store.proposalSet,undefined);assert.equal(store.proposalJob,undefined);assert.ok(store.proposalEdits,'直し（IDと状態だけ）は残す');
});
