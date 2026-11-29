// v4.6 段階1：拡張機能の読み取り（fetchBookkeeping）と通信の守り（guard）。ブラウザなしで確かめる
//   node --test tests/bookkeeping-fetch.test.mjs
// 本物の freee には接続しない。fetch を差し替え、架空の応答（tests/fixtures/fake-bookkeeping.js）を返す。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const FB=require('./fixtures/fake-bookkeeping.js'),P=require('../src/v46/proposal-core.js');

// chrome.storage（保存済みの読み取り用トークン）と fetch・setTimeout（待ち時間をなくす）を差し替える
const store={apiToken:{access:'fake_access_'+'A'.repeat(30),refresh:'fake_refresh_'+'B'.repeat(30),expires_at:Date.now()+3600e3}};
globalThis.chrome={storage:{local:{get:async k=>({[k]:store[k]}),set:async o=>Object.assign(store,o)}}};
const log=[];let tamper=null;
globalThis.fetch=async(url,init={})=>{
 const u=new URL(url),method=init.method||'GET';log.push(method+' '+u.pathname+u.search);
 assert.equal(u.origin,'https://api.freee.co.jp');
 const r=FB.respond(u.pathname,u.searchParams);if(!r)return new Response('{}',{status:404});
 const body=tamper?tamper(u.pathname,structuredClone(r.body)):r.body;
 return new Response(JSON.stringify(body),{status:r.status,headers:{'content-type':'application/json'}});
};
const realTimeout=globalThis.setTimeout;globalThis.setTimeout=(fn)=>realTimeout(fn,0);
const A=await import('../extension/api.js');
const company={id:FB.CID,name:'架空事業所'};

test('取得：口座ごとの明細・取引・マスタ・自動登録ルールを、ページ送りしながら全部取る',async()=>{
 log.length=0;const steps=[];
 const d=await A.fetchBookkeeping({company,from:'2025-01-01',to:'2026-12-31'},async s=>steps.push(s));
 const D=FB.build();
 assert.equal(d.walletables.length,2);
 assert.equal(d.walletTxns.length,D.txns.length);assert.equal(d.deals.length,D.deals.length);
 assert.ok(D.txns.filter(t=>t.walletable_id===11).length>100&&D.deals.length>100,'ページ送りが起きる件数のデータ');
 assert.ok(log.some(x=>x.includes('/wallet_txns')&&x.includes('walletable_id=11')&&x.includes('offset=100')));
 assert.ok(log.some(x=>x.includes('/deals')&&x.includes('offset=100')));
 assert.deepEqual(d.userMatchers.map(x=>x.id),[501]);
 assert.equal(d.sections.length,1);assert.ok(!log.some(x=>x.includes('/sections')&&x.includes('offset')),'部門はページ送りしない');
 assert.equal(d.calls,log.length);assert.ok(steps.length>=8);
 for(const x of log)assert.match(x,/^GET \/api\/1\/(walletables|wallet_txns|deals|account_items|taxes\/companies\/1|partners|items|sections|user_matchers)\?/,x);
});

test('取得した形のまま登録案が作れる（取得と中身の形が合っている）',async()=>{
 const d=await A.fetchBookkeeping({company,from:'2025-01-01',to:'2026-12-31'});
 const r=P.propose(d),by=Object.fromEntries(r.map(x=>[x.txn.description,x]));
 assert.equal(r.length,10);
 assert.equal(by['ﾌﾘｺﾐ ｶｸｳｼﾖｳｼﾞ'].kind,'R');assert.match(by['ﾌﾘｺﾐ ｶｸｳｼﾖｳｼﾞ'].reasons[0],/未決済の取引/);assert.ok(by['ﾌﾘｺﾐ ｶｸｳﾃﾞｻﾞｲﾝ'].notes.some(n=>/源泉/.test(n)));
 assert.equal(by['ｶｸｳｺｰﾋｰ'].level,'mid');assert.equal(by['ｶｸｳﾂｳｼﾝ ｵﾌﾟｼｮﾝ'].level,'low');assert.equal(by['ｶｸｳｾﾐﾅｰ ｻﾝｶﾋ'].level,'human');
 assert.equal(by['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ'].level,'high');assert.equal(by['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ'].names.account,'通信費');
 assert.equal(by['ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ'].names.partner,'架空不動産');
 assert.equal(by['ｶｸｳｼｮｳﾃﾝ'].level,'high');
 assert.equal(by['ｷﾕｳﾖ ｶｸｳ'].level,'human');assert.match(by['ｱﾏｿﾞﾝ ﾃｽﾄ'].reasons[0],/自動登録ルール/);
 const b=P.backtest(d,{from:'2026-01',to:'2026-11'});
 assert.equal(b.byLevel.high.rate,1);assert.equal(b.link.ambiguous,0);
});

test('応答の事業所が違えば止める',async()=>{
 tamper=(p,b)=>{if(p==='/api/1/deals')b.deals[0].company_id=999;return b;};
 try{await assert.rejects(A.fetchBookkeeping({company,from:'2025-01-01',to:'2026-12-31'}),e=>e instanceof A.Stop&&/違う/.test(e.message));}finally{tamper=null;}
 tamper=(p,b)=>{if(p==='/api/1/walletables')b.walletables[0].type=undefined;return b;};
 try{await assert.rejects(A.fetchBookkeeping({company,from:'2025-01-01',to:'2026-12-31'}),/口座の応答の形/);}finally{tamper=null;}
 await assert.rejects(A.fetchBookkeeping({company,from:'2026-12-31',to:'2025-01-01'}),/取得期間/);
});

test('守り：書き込み・個別取得・未許可の窓口は送る前に止める',()=>{
 const B='https://api.freee.co.jp';
 for(const [m,p] of [['POST','/api/1/deals'],['POST','/api/1/wallet_txns/1/create_deal'],['POST','/api/1/wallet_txns/1/reconcile'],['POST','/api/1/receipts'],
  ['PUT','/api/1/deals/1'],['DELETE','/api/1/deals/1'],['GET','/api/1/deals/1'],['GET','/api/1/wallet_txns/1'],['GET','/api/1/receipts'],['GET','/api/1/user_matchers/1'],['GET','/api/1/taxes/codes']])
  assert.throws(()=>A.guard(m,B+p),A.Stop,m+' '+p);
 for(const p of ['/api/1/walletables','/api/1/wallet_txns','/api/1/deals','/api/1/account_items','/api/1/taxes/companies/1','/api/1/partners','/api/1/items','/api/1/sections','/api/1/user_matchers'])
  assert.doesNotThrow(()=>A.guard('GET',B+p+'?company_id=1'),p);
 assert.throws(()=>A.guard('GET','https://api.freee.co.jp.example.com/api/1/deals'),A.Stop);
});

test('ページが終わらない応答（毎回100件）は上限で止める。company_id がない応答の行も確かめる',async()=>{
 tamper=(p,b)=>{if(p==='/api/1/wallet_txns')b.wallet_txns=Array.from({length:100},(_,i)=>({id:i,company_id:FB.CID,date:'2026-01-01',amount:1,entry_side:'expense',walletable_type:'bank_account',walletable_id:11,description:'',status:2}));return b;};
 try{await assert.rejects(A.fetchBookkeeping({company,from:'2025-01-01',to:'2026-12-31'}),/多すぎる/);}finally{tamper=null;}
 tamper=(p,b)=>{if(p==='/api/1/partners')b.partners[0].company_id=2;return b;};
 try{await assert.rejects(A.fetchBookkeeping({company,from:'2025-01-01',to:'2026-12-31'}),/違うもの/);}finally{tamper=null;}
 tamper=(p,b)=>{if(p==='/api/1/user_matchers')return {user_matchers:b.data};return b;};
 try{await assert.rejects(A.fetchBookkeeping({company,from:'2025-01-01',to:'2026-12-31'}),/自動登録ルールの応答の形/);}finally{tamper=null;}
});
