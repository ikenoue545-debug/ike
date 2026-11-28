// v4.6 段階2（試作）：確認済みの案の登録（extension/write-api.js）と、本体の write/… の守り。ブラウザなし・本物の freee には接続しない
//   node --test tests/write-api.test.mjs
// 偽の freee は、段階0でテスト事業所で確かめた動き（create_deal で消込済み、reset で取引が消える、二重は 409）をまねる
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const PC=require('../src/v46/proposal-core.js'),PM=require('../extension/proposals-model.js'),FB=require('./fixtures/fake-bookkeeping.js');

// ---- 偽の freee（書き込みあり。状態を持つ）
const CID=FB.CID;let F,log,cut=null;
function reset(){const D=FB.build();F={txns:new Map(D.txns.map(t=>[t.id,{...t}])),deals:new Map(),next:9000};log=[];cut=null;}
const json=(o,st=200)=>new Response(JSON.stringify(o),{status:st,headers:{'content-type':'application/json','X-Freee-Request-ID':'rid-'+log.length}});
globalThis.fetch=async(url,init={})=>{
 const u=new URL(url),m=init.method||'GET',p=u.pathname,body=init.body?JSON.parse(init.body):null;log.push(m+' '+p);
 assert.equal(u.origin,'https://api.freee.co.jp');assert.match(init.headers.Authorization,/^Bearer good-token-/);
 if(init.headers.Authorization!=='Bearer good-token-'+'x'.repeat(20))return json({},401);
 if(cut&&cut(m,p))throw new TypeError('network');
 let x;
 if(m==='GET'&&(x=p.match(/^\/api\/1\/companies\/(\d+)$/)))return +x[1]===CID?json({company:{id:CID,display_name:'開発用テスト事業所'}}):json({},404);
 if(m==='GET'&&(x=p.match(/^\/api\/1\/wallet_txns\/(\d+)$/))){const t=F.txns.get(+x[1]);return t?json({wallet_txn:t}):json({},404);}
 if(m==='GET'&&(x=p.match(/^\/api\/1\/deals\/(\d+)$/))){const d=F.deals.get(+x[1]);return d?json({deal:d}):json({},404);}
 if(m==='POST'&&(x=p.match(/^\/api\/1\/wallet_txns\/(\d+)\/create_deal$/))){
  const t=F.txns.get(+x[1]);if(!t)return json({},404);if(t.status!==1)return json({errors:[{messages:['既に消込済みです']}]},409);
  const sum=body.deal_lines.reduce((s,l)=>s+l.amount,0);if(sum!==t.amount)return json({errors:[{messages:['金額が一致しません']}]},400);
  const id=F.next++;F.deals.set(id,{id,company_id:CID,issue_date:t.date,ref_number:body.ref,details:body.deal_lines.map(l=>({...l})),partner_id:body.partner_id??null,txn:t.id});t.status=2;t.due_amount=0;
  return json({deal_ids:[id]});}
 if(m==='GET'&&p==='/api/1/deals')return json({deals:[...F.deals.values()].filter(d=>d.issue_date>=u.searchParams.get('start_issue_date')&&d.issue_date<=u.searchParams.get('end_issue_date'))});
 if(m==='POST'&&(x=p.match(/^\/api\/1\/wallet_txns\/(\d+)\/reset$/))){const t=F.txns.get(+x[1]);for(const [id,d] of F.deals)if(d.txn===t.id)F.deals.delete(id);t.status=1;t.due_amount=t.amount;return json({});}
 return json({},404);
};
const realTimeout=globalThis.setTimeout;globalThis.setTimeout=fn=>realTimeout(fn,0);
const W=await import('../extension/write-api.js');
const TOKEN='good-token-'+'x'.repeat(20);

function plan(descs){
 const D=FB.build(),d={walletables:D.walletables,walletTxns:D.txns,deals:D.deals,accountItems:D.account_items,taxes:D.taxes,partners:D.partners,items:D.items,sections:D.sections,userMatchers:D.user_matchers};
 const rows=PM.build(PC.propose(d),d,d.walletables),byId=new Map(D.txns.map(t=>[t.id,t]));
 return {company:{id:CID,name:'開発用テスト事業所'},by:'架空 確認者',items:rows.filter(r=>descs.includes(r.description)).map(r=>{const t=byId.get(r.id);return {txnId:r.id,date:t.date,amount:t.amount,side:t.entry_side,walletable_type:t.walletable_type,walletable_id:t.walletable_id,fields:r.fields};})};
}

test('登録：create_deal だけで1件ずつ。明細は消込済みに、取引には ref（作業ID）と案の科目・税区分・取引先',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ','ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ']);
 const r=await W.register({token:TOKEN,plan:p,runId:'run1'});
 assert.deepEqual(r.results.map(x=>x.state),['done','done']);
 for(const x of r.results){const t=F.txns.get(x.txnId);assert.equal(t.status,2);const d=F.deals.get(x.dealIds[0]);assert.match(d.ref_number,/^v46-run1-\d$/);assert.equal(d.details[0].amount,t.amount);}
 const tel=F.deals.get(r.results[0].dealIds[0]);assert.equal(tel.details[0].account_item_id,201);assert.equal(tel.details[0].tax_code,136);assert.equal(tel.partner_id,301);
 for(const x of log)assert.match(x,/^(GET \/api\/1\/(companies|wallet_txns|deals)\/\d+|POST \/api\/1\/wallet_txns\/\d+\/create_deal)$/,x);
});

test('二重登録を防ぐ：送る直前に明細を読み直し、未処理でない・日付や金額が変わったものは送らない',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ','ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ','ｶｸｳｼｮｳﾃﾝ']);
 F.txns.get(p.items[0].txnId).status=2;            // 人が先に freee で登録した
 F.txns.get(p.items[1].txnId).amount=120000;       // 金額が変わった
 const r=await W.register({token:TOKEN,plan:p,runId:'run2'});
 assert.deepEqual(r.results.map(x=>x.state),['skipped','skipped','done']);
 assert.match(r.results[0].reason,/未処理ではありません/);assert.match(r.results[1].reason,/変わっています/);
 assert.equal(log.filter(x=>x.includes('create_deal')).length,1);
 // 同じ計画をもう一度送っても、2回目は登録しない
 const again=await W.register({token:TOKEN,plan:p,runId:'run3'});assert.ok(again.results.every(x=>x.state==='skipped'));assert.equal(F.deals.size,1);
});

test('通信が切れたら送り直さず、明細を読み直して「要確認」か「失敗」にする',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ']);
 // freee 側では登録できたが、応答が届かなかった
 cut=(m,pa)=>{if(m==='POST'&&pa.endsWith('/create_deal')){const t=F.txns.get(p.items[0].txnId);t.status=2;F.deals.set(1,{id:1,txn:t.id});return true;}return false;};
 const r=await W.register({token:TOKEN,plan:p,runId:'run4'});
 assert.equal(r.results[0].state,'unknown');assert.match(r.results[0].reason,/消込済み/);
 assert.equal(log.filter(x=>x.includes('create_deal')).length,1,'送り直していない');
 reset();cut=(m,pa)=>m==='POST'&&pa.endsWith('/create_deal');
 const r2=await W.register({token:TOKEN,plan:p,runId:'run5'});assert.equal(r2.results[0].state,'failed');
});

test('取り消し：reset で消込を外し、取引は freee が消す。人が直した取引（ref が違う・行が増えた）は消さない',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ','ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ']);
 const r=await W.register({token:TOKEN,plan:p,runId:'run6'});
 F.deals.get(r.results[1].dealIds[0]).details.push({account_item_id:203,amount:0});   // 人が行を足した
 const u=await W.undo({token:TOKEN,company:p.company,results:r.results});
 assert.deepEqual(u.map(x=>x.state),['undone','skipped']);
 assert.equal(F.txns.get(r.results[0].txnId).status,1);assert.equal(F.deals.has(r.results[0].dealIds[0]),false);
 assert.equal(F.txns.get(r.results[1].txnId).status,2,'人が直した取引はそのまま');
 assert.ok(!log.some(x=>x.startsWith('DELETE')),'DELETE は使わない');
});

test('守り：許可するのは create_deal と reset（承認した明細だけ）と確かめの GET。ほかの書き込み・別の事業所・違うトークンは止める',async()=>{
 const B='https://api.freee.co.jp',ok=new Set([11]);
 W.writeGuard('POST',B+'/api/1/wallet_txns/11/create_deal',ok);W.writeGuard('POST',B+'/api/1/wallet_txns/11/reset',ok);W.writeGuard('GET',B+'/api/1/wallet_txns/12?company_id=1',ok);
 for(const [m,p] of [['POST','/api/1/wallet_txns/12/create_deal'],['POST','/api/1/wallet_txns/11/reconcile'],['POST','/api/1/deals'],['PUT','/api/1/deals/1'],['DELETE','/api/1/deals/1'],
  ['POST','/api/1/receipts'],['DELETE','/api/1/wallet_txns/11'],['POST','/api/1/wallet_txns/11/create_deal?x=1'],['GET','/api/1/journals']])
  assert.throws(()=>W.writeGuard(m,B+p,ok),W.Stop,m+' '+p);
 assert.throws(()=>W.writeGuard('POST','https://api.freee.co.jp.evil.example/api/1/wallet_txns/11/reset',ok),W.Stop);
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ']);
 await assert.rejects(W.register({token:TOKEN,plan:{...p,company:{id:999,name:'別'}},runId:'r'}),/確かめられません/);
 await assert.rejects(W.register({token:'good-token-wrong-'+'y'.repeat(20),plan:p,runId:'r'}),/確かめられません/);
 assert.equal(F.deals.size,0);
});

test('取り消し：科目・金額・取引先を人が直した取引、証憑が付いた取引も消さない',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ','ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ','ｶｸｳｼｮｳﾃﾝ']);
 const r=await W.register({token:TOKEN,plan:p,runId:'run7'});
 F.deals.get(r.results[0].dealIds[0]).details[0].account_item_id=204;   // 科目を直した
 F.deals.get(r.results[1].dealIds[0]).receipts=[{id:1}];               // 証憑を付けた
 F.deals.get(r.results[2].dealIds[0]).partner_id=302;                   // 取引先を直した
 const u=await W.undo({token:TOKEN,company:p.company,results:r.results});
 assert.deepEqual(u.map(x=>x.state),['skipped','skipped','skipped']);assert.ok(r.results.every(x=>F.txns.get(x.txnId).status===2));
});

test('事業所を確かめられない応答（明細に company_id がない・違う）では止める',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ']);delete F.txns.get(p.items[0].txnId).company_id;
 await assert.rejects(W.register({token:TOKEN,plan:p,runId:'r8'}),/事業所/);
 reset();F.txns.get(p.items[0].txnId).company_id=2;
 await assert.rejects(W.register({token:TOKEN,plan:p,runId:'r9'}),/事業所/);assert.equal(F.deals.size,0);
 reset();await assert.rejects(W.register({token:TOKEN,plan:{...p,items:[{...p.items[0],fields:{...p.items[0].fields,tax_code:null}}]},runId:'r10'}),/決まっていない/);
});

test('通信が切れても、管理番号（ref）の取引がちょうど1件あれば「登録した」と決める（送り直さない）。その取引は取り消せる',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ']),t0=p.items[0];
 // freee 側では登録できたが、応答が届かなかった（取引には ref が入っている）
 cut=(m,pa)=>{if(m==='POST'&&pa.endsWith('/create_deal')){const t=F.txns.get(t0.txnId);t.status=2;t.due_amount=0;
  F.deals.set(77,{id:77,company_id:CID,issue_date:t.date,ref_number:'v46-run6-1',details:[{account_item_id:t0.fields.account_item_id,tax_code:t0.fields.tax_code,amount:t0.amount}],partner_id:t0.fields.partner_id??null,txn:t.id});cut=null;return true;}return false;};
 const r=await W.register({token:TOKEN,plan:p,runId:'run6'});
 assert.equal(r.results[0].state,'done');assert.deepEqual(r.results[0].dealIds,[77]);assert.match(r.results[0].reason,/管理番号で照合/);
 assert.equal(log.filter(x=>x.includes('create_deal')).length,1,'送り直していない');
 const u=await W.undo({token:TOKEN,company:{id:CID},results:r.results});
 assert.equal(u[0].state,'undone');assert.equal(F.txns.get(t0.txnId).status,1);assert.equal(F.deals.size,0);
});

test('段階2は「開発用テスト事業所」にだけ登録する（名前が違う事業所には1件も送らない）',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ']);
 const real=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>new URL(url).pathname===`/api/1/companies/${CID}`?(log.push('GET companies'),json({company:{id:CID,display_name:'架空商事株式会社'}})):real(url,init);
 try{await assert.rejects(W.register({token:TOKEN,plan:p,runId:'run7'}),/開発用テスト事業所」にだけ/);}finally{globalThis.fetch=real;}
 assert.equal(log.filter(x=>x.startsWith('POST')).length,0);
});
