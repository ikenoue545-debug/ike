// v4.6 段階2（試作）：確認済みの案の登録（extension/write-api.js）と、本体の write/… の守り。ブラウザなし・本物の freee には接続しない
//   node --test tests/write-api.test.mjs
// 偽の freee は、段階0でテスト事業所で確かめた動き（create_deal で消込済み、reset で取引が消える、二重は 409）をまねる
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const PC=require('../src/v46/proposal-core.js'),PM=require('../extension/proposals-model.js'),FB=require('./fixtures/fake-bookkeeping.js');

// ---- 偽の freee（書き込みあり。状態を持つ）
const CID=FB.CID;let F,log,cut=null,failOn=null;
function reset(){const D=FB.build();F={txns:new Map(D.txns.map(t=>[t.id,{...t}])),deals:new Map(),receipts:new Map(),next:9000};log=[];cut=null;failOn=null;}
const json=(o,st=200)=>new Response(JSON.stringify(o),{status:st,headers:{'content-type':'application/json','X-Freee-Request-ID':'rid-'+log.length}});
globalThis.fetch=async(url,init={})=>{
 const u=new URL(url),m=init.method||'GET',p=u.pathname,form=init.body instanceof FormData?init.body:null,body=init.body&&!form?JSON.parse(init.body):null;log.push(m+' '+p);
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
 if(m==='POST'&&p==='/api/1/receipts'){if(failOn==='receipts')return json({errors:[{messages:['ファイルが大きすぎます']}]},400);const f=form.get('receipt');const id=F.next++;F.receipts.set(id,{id,name:f.name,size:f.size,company:+form.get('company_id')});return json({receipt:{id}},201);}
 if(m==='GET'&&p==='/api/1/deals'){const dt=u.searchParams.get('start_issue_date');return json({deals:[...F.deals.values()].filter(d=>d.issue_date===dt)});}
 if(m==='POST'&&p==='/api/1/deals'){if((body.payments||[]).some(x=>x.from_walletable_type!=='private_account_item'))return json({},400);if(failOn==='deals-cut'){const id=F.next++;F.deals.set(id,{id,company_id:body.company_id,issue_date:body.issue_date,ref_number:body.ref_number,details:body.details,receipts:(body.receipt_ids||[]).map(i=>({id:i})),payments:[]});throw new TypeError('network');}const id=F.next++;F.deals.set(id,{id,company_id:body.company_id,ref_number:body.ref_number,issue_date:body.issue_date,details:body.details.map(l=>({...l})),partner_id:body.partner_id??null,receipts:(body.receipt_ids||[]).map(i=>({id:i})),payments:(body.payments||[]).map(x=>({...x})),status:body.payments?'settled':'unsettled',amount:body.details.reduce((s,l)=>s+l.amount,0)});return json({deal:{id}},201);}
 if(m==='POST'&&(x=p.match(/^\/api\/1\/wallet_txns\/(\d+)\/reconcile$/))){
  const t=F.txns.get(+x[1]),d=F.deals.get(body.deals[0].deal_id);if(failOn==='reconcile'||failOn==='reconcile+delete')return json({errors:[{messages:['消込処理に失敗しました。']}]},400);
  if(d.status==='settled'||t.status!==1)return json({errors:[{messages:['消込処理に失敗しました。 取引は既に決済済みです。']}]},409);
  d.status='settled';d.payments=[{amount:d.amount}];d.txn=t.id;t.status=2;t.due_amount=0;return json({wallet_txn_id:t.id,deal_ids:[d.id],new_deal_id:null});}
 if(m==='DELETE'&&(x=p.match(/^\/api\/1\/deals\/(\d+)$/))){if(failOn==='reconcile+delete')return json({},500);const d=F.deals.get(+x[1]);if(!d)return json({},404);if(d.txn){const t=F.txns.get(d.txn);t.status=1;t.due_amount=t.amount;}F.deals.delete(d.id);return new Response(null,{status:204});}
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

test('守り：許可するのは create_deal・reset・reconcile（承認した明細だけ）、証憑の追加、取引の作成、この登録で作った取引の削除と、確かめの GET',async()=>{
 const B='https://api.freee.co.jp',ok=new Set([11]),own=new Set([77]);
 for(const [m,p] of [['POST','/api/1/wallet_txns/11/create_deal'],['POST','/api/1/wallet_txns/11/reset'],['POST','/api/1/wallet_txns/11/reconcile'],['GET','/api/1/wallet_txns/12?company_id=1'],
  ['POST','/api/1/receipts'],['POST','/api/1/deals'],['DELETE','/api/1/deals/77?company_id=1']])W.writeGuard(m,B+p,ok,own);
 for(const [m,p] of [['POST','/api/1/wallet_txns/12/create_deal'],['POST','/api/1/wallet_txns/12/reconcile'],['PUT','/api/1/deals/77'],['DELETE','/api/1/deals/78'],['DELETE','/api/1/receipts/1'],
  ['PUT','/api/1/receipts/1'],['DELETE','/api/1/wallet_txns/11'],['POST','/api/1/wallet_txns/11/create_deal?x=1'],['POST','/api/1/deals?x=1'],['POST','/api/1/manual_journals'],['POST','/api/1/deals/77/payments']])
  assert.throws(()=>W.writeGuard(m,B+p,ok,own),W.Stop,m+' '+p);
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

const PNG=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0]);
test('C：証憑を上げ → 証憑付きの未決済の取引 → reconcile。明細は消込済み、取引に証憑、payments は送らない',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ','ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ']);p.items[0].receipt={name:'領収書.png',mime:'image/png',bytes:PNG};
 const r=await W.register({token:TOKEN,plan:p,runId:'c1'});
 assert.deepEqual(r.results.map(x=>[x.kind,x.state]),[['C','done'],['A','done']]);
 const c=r.results[0],d=F.deals.get(c.dealIds[0]);
 assert.equal(F.receipts.get(c.receiptId).name,'領収書.png');assert.equal(F.receipts.get(c.receiptId).company,CID);
 assert.deepEqual(d.receipts.map(x=>x.id),[c.receiptId]);assert.equal(d.status,'settled');assert.equal(F.txns.get(c.txnId).status,2);assert.equal(d.ref_number,c.ref);
 assert.deepEqual(log.filter(x=>x.startsWith('POST')).map(x=>x.replace(/\d+/g,'#')),['POST /api/#/receipts','POST /api/#/deals','POST /api/#/wallet_txns/#/reconcile','POST /api/#/wallet_txns/#/create_deal']);
 const u=await W.undo({token:TOKEN,company:p.company,results:r.results});
 assert.deepEqual(u.map(x=>x.state),['undone','undone']);assert.equal(F.txns.get(c.txnId).status,1);assert.equal(F.deals.size,0);assert.equal(F.receipts.size,1);
});

test('C：消し込めなければ、作った取引だけ消して元に戻す（証憑は残す）。証憑を受け付けてもらえなければ取引を作らない',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ']);p.items[0].receipt={name:'a.png',mime:'image/png',bytes:PNG};failOn='reconcile';
 const r=await W.register({token:TOKEN,plan:p,runId:'c2'});
 assert.equal(r.results[0].state,'failed');assert.match(r.results[0].reason,/作った取引は消しました/);assert.equal(F.deals.size,0);assert.equal(F.txns.get(p.items[0].txnId).status,1);assert.equal(F.receipts.size,1);
 reset();failOn='receipts';const r2=await W.register({token:TOKEN,plan:p,runId:'c3'});
 assert.equal(r2.results[0].state,'failed');assert.equal(F.deals.size,0);assert.ok(!log.some(x=>x.includes('/deals')&&x.startsWith('POST')));
});

test('C の取り消し：証憑を外したり科目を直したりした取引は消さない',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ']);p.items[0].receipt={name:'a.png',mime:'image/png',bytes:PNG};
 const r=await W.register({token:TOKEN,plan:p,runId:'c4'});F.deals.get(r.results[0].dealIds[0]).receipts=[];
 const u=await W.undo({token:TOKEN,company:p.company,results:r.results});assert.equal(u[0].state,'skipped');assert.equal(F.deals.size,1);
});

test('送る中身の検査：事業所が違う・管理番号がない・口座の決済が付いた取引は送らない',()=>{
 const fd=new FormData();fd.append('company_id','2');
 assert.throws(()=>W.checkBody('POST','/api/1/receipts',{form:fd,cid:1}),/事業所/);
 assert.throws(()=>W.checkBody('POST','/api/1/deals',{body:{company_id:2,ref_number:'v46-a-1'},cid:1}),/事業所/);
 assert.throws(()=>W.checkBody('POST','/api/1/deals',{body:{company_id:1,ref_number:'x'},cid:1}),/管理番号/);
 assert.throws(()=>W.checkBody('POST','/api/1/deals',{body:{company_id:1,ref_number:'v46-a-1',payments:[{from_walletable_type:'bank_account'}]},cid:1}),/二重/);
 const ok={company_id:1,ref_number:'v46-a-1',issue_date:'2026-11-18',details:[{amount:4400}],payments:[{from_walletable_type:'private_account_item',from_walletable_id:9,amount:4400,date:'2026-11-18'}]};W.checkBody('POST','/api/1/deals',{body:ok,cid:1});
 for(const bad of [{amount:4000},{date:'2026-11-19'},{from_walletable_id:'9'}])assert.throws(()=>W.checkBody('POST','/api/1/deals',{body:{...ok,payments:[{...ok.payments[0],...bad}]},cid:1}),/合わない/);
});

test('C：取引を作る途中で通信が切れたら、管理番号で探して見つかった取引で続ける（送り直さない）',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ']);p.items[0].receipt={name:'a.png',mime:'image/png',bytes:PNG};failOn='deals-cut';
 const r=await W.register({token:TOKEN,plan:p,runId:'c5'});
 assert.equal(r.results[0].state,'done');assert.equal(F.deals.size,1);assert.equal(log.filter(x=>x==='POST /api/1/deals').length,1);
});

test('C：消し込めず、作った取引も消せなかったら「要確認」（もう一度送らない）',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ']);p.items[0].receipt={name:'a.png',mime:'image/png',bytes:PNG};failOn='reconcile+delete';
 const r=await W.register({token:TOKEN,plan:p,runId:'c6'});assert.equal(r.results[0].state,'unknown');assert.match(r.results[0].reason,/消せませんでした/);
});

test('C の取り消し：証憑を別のものに差し替えた取引は消さない',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ']);p.items[0].receipt={name:'a.png',mime:'image/png',bytes:PNG};
 const r=await W.register({token:TOKEN,plan:p,runId:'c7'});F.deals.get(r.results[0].dealIds[0]).receipts=[{id:123456}];
 const u=await W.undo({token:TOKEN,company:p.company,results:r.results});assert.equal(u[0].state,'skipped');
});

test('B（立替経費）：証憑を上げて、立替の相手科目で決済した取引を作る。明細とは消し込まない。未決済も選べる。証憑がなければ登録しない',async()=>{
 reset();
 const base={kind:'B',side:'expense',date:'2026-11-18',amount:4400,fields:{account_item_id:205,tax_code:136,partner_id:null},receipt:{name:'立替.jpg',mime:'image/jpeg',bytes:PNG}};
 const p={company:{id:CID,name:'架空'},by:'架空',items:[{...base,txnId:'B-1',settle:{type:'private',account_item_id:999}},{...base,txnId:'B-2',settle:{type:'unsettled'}},{...base,txnId:'B-3',receipt:null}]};
 const r=await W.register({token:TOKEN,plan:p,runId:'b1'});
 assert.deepEqual(r.results.map(x=>[x.kind,x.state]),[['B','done'],['B','done'],['B','skipped']]);
 const d1=F.deals.get(r.results[0].dealIds[0]),d2=F.deals.get(r.results[1].dealIds[0]);
 assert.deepEqual(d1.payments,[{amount:4400,from_walletable_type:'private_account_item',from_walletable_id:999,date:'2026-11-18'}]);assert.equal(d1.status,'settled');
 assert.equal(d2.payments.length,0);assert.equal(d2.status,'unsettled');assert.equal(d1.receipts.length,1);
 assert.ok(!log.some(x=>/reconcile|create_deal|wallet_txns/.test(x)),'明細には触れない');
 const u=await W.undo({token:TOKEN,company:p.company,results:r.results});assert.deepEqual(u.map(x=>x.state),['undone','undone']);assert.equal(F.deals.size,0);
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

test('締め・承認（事業所ロック）で止まったら、残りは送らない',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ','ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ','ｶｸｳｼｮｳﾃﾝ']);
 const real=globalThis.fetch;let n=0;
 globalThis.fetch=async(url,init={})=>{if(/create_deal$/.test(new URL(url).pathname)&&++n===1)return new Response(JSON.stringify({errors:[{messages:['事業所ロックされているため登録できません']}]}),{status:403,headers:{'content-type':'application/json'}});return real(url,init);};
 try{const r=await W.register({token:TOKEN,plan:p,runId:'lk'});
  assert.deepEqual(r.results.map(x=>x.state),['failed','skipped','skipped']);assert.match(r.results[1].reason,/ロック/);
 }finally{globalThis.fetch=real;}
 assert.equal(F.deals.size,0);
});

test('登録のあとに freee を読み直して確かめる（明細は消込済み・証憑が付いた）',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ','ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ']);p.items[0].receipt={name:'a.png',mime:'image/png',bytes:PNG};
 const r=await W.register({token:TOKEN,plan:p,runId:'vf'});
 assert.deepEqual(r.results.map(x=>x.verified),[true,true]);
});

test('ファイルボックスに同じ証憑（メモに印）があれば、上げずに止める',async()=>{
 reset();const p=plan(['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ']);const hash='ab'.repeat(32);p.items[0].receipt={name:'a.png',mime:'image/png',bytes:PNG};p.items[0].receiptHash=hash;
 const real=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>new URL(url).pathname==='/api/1/receipts'&&(init.method||'GET')==='GET'?new Response(JSON.stringify({receipts:[{id:77,description:'v4.6 登録案（v46-x-1・証憑 '+hash.slice(0,16)+'）'}]}),{status:200,headers:{'content-type':'application/json'}}):real(url,init);
 try{const r=await W.register({token:TOKEN,plan:p,runId:'dp'});assert.equal(r.results[0].state,'skipped');assert.match(r.results[0].reason,/ID 77/);}finally{globalThis.fetch=real;}
 assert.equal(F.deals.size,0);assert.equal(F.receipts.size,0);
});
