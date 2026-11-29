// v4.4b F04（第一段）：利益と現預金の差の説明文（架空の計算結果だけを使う）
'use strict';
const test=require('node:test'),assert=require('assert'),path=require('path');
const X=require(path.join(__dirname,'..','src','v44','cash-explain.js'));
const month={month:'2026-03',openingCash:1000000,closingCash:800000,cashChange:-200000,profit:1000000,status:'reference',residual:30000,reasons:[],
 lines:[{kind:'profit',amount:1000000,status:'reference'},{kind:'working-capital',account:'売掛金',role:'asset',amount:-600000,status:'reference'},
  {kind:'working-capital',account:'未払費用',role:'liability',amount:370000,status:'reference'},{kind:'working-capital',account:'セゾンカード',role:'liability',amount:-50000,status:'reference'},
  {kind:'working-capital',account:'買掛金',role:'liability',amount:0,status:'reference'},{kind:'financing',label:'事業主資金',amount:-300000,status:'reference'},{kind:'financing',label:'事業主資金',amount:-200000,status:'reference'},
  {kind:'working-capital',account:'前払費用',role:'asset',amount:-1,status:'pending'},{kind:'working-capital',account:'仮払金',role:'contra',amount:-7,status:'reference'}]};

test('見出し：利益と現預金の増減（v4.3 の cashChange、前月末→月末）',()=>{
 assert.strictEqual(X.explain(month,{type:'individual'}).headline,'2026年3月は利益が1,000,000円出ていますが、現預金は200,000円減りました（1,000,000円→800,000円）。');
});
test('利益と現預金が同じ向きなら「出ていて」。残高がマイナスなら符号を残す',()=>{
 assert.match(X.explain({...month,closingCash:1200000,cashChange:200000}).headline,/利益が1,000,000円出ていて、現預金は200,000円増えました/);
 assert.match(X.explain({...month,openingCash:-100,closingCash:-300,cashChange:-200}).headline,/（−100円→−300円）/);
});
test('調整は「残高の増減」として書き、意味は例にとどめる（0円・保留・向きの決まらない行は使わない）',()=>{
 const e=X.explain(month,{type:'individual'});
 assert.deepStrictEqual(e.decreases,['売掛金の残高の増加（例：まだ入金されていない売上。相殺・振替のこともあります） 600,000円','事業主との資金移動（純額。事業主貸・事業主借を含む仕訳の現預金の動き） 500,000円','セゾンカードの残高の減少（例：カード代金の引落し。相殺・振替のこともあります） 50,000円']);
 assert.deepStrictEqual(e.increases,['未払費用の残高の増加（例：まだ支払っていない費用。相殺・振替のこともあります） 370,000円']);
});
test('事業主との資金移動は個人だけ（法人の一覧には出さない）',()=>{
 assert.match(X.explain(month,{type:'individual'}).owner,/事業主貸.*経費ではなく、事業主借.*売上ではありません/);
 const c=X.explain(month,{type:'corp'});assert.strictEqual(c.owner,'');assert.ok(!c.decreases.some(x=>/事業主/.test(x)));
});
test('差額：v4.3 が計算した値を符号付きで示す（保留の月でも）。未計算なら計算されていないと書く',()=>{
 assert.match(X.text(X.explain(month,{type:'individual'})),/v4\.3 の全区分で説明できない差が 30,000円 あります（強制的に0にはしていません）/);
 const pend=X.text(X.explain({...month,status:'pending',residual:-5000,reasons:['条件A']},{type:'corp'}));
 assert.match(pend,/説明できない差が −5,000円 あります/);assert.match(pend,/参考（条件未確定）：条件A/);
 const none=X.text(X.explain({...month,status:'pending',residual:null,reasons:['条件B']},{type:'corp'}));
 assert.match(none,/計算されていません/);assert.doesNotMatch(none,/説明できない差が/);
});
test('差額0円は「全区分の合計で一致（一覧はその一部）」と書き、「すべて説明」とは書かない',()=>{
 const t=X.text(X.explain({...month,residual:0},{type:'corp'}));
 assert.match(t,/全区分（非資金・運転資金・投資・財務など）の合計で、現預金の増減と一致しています（上の一覧はその一部です）/);
 assert.match(t,/調整のうち、運転資金の科目と事業主との資金移動の一部です/);
});
test('表記の揺れで同じ科目が2行あっても1回だけ数える',()=>{
 const e=X.explain({...month,lines:[{kind:'working-capital',account:'売掛金',role:'asset',amount:50,status:'reference'},{kind:'working-capital',account:'売 掛金',role:'asset',amount:50,status:'reference'}]},{type:'corp'});
 assert.strictEqual(e.increases.length,1);
});
test('負債の科目は意味ごとに例を分ける（預り金・買掛金・未払の税金）',()=>{
 const e=X.explain({month:'2026-05',openingCash:0,closingCash:0,profit:0,status:'pending',reasons:[],lines:[
  {kind:'working-capital',account:'預り金',role:'liability',amount:25000,status:'reference'},{kind:'working-capital',account:'買掛金',role:'liability',amount:-1000,status:'reference'},
  {kind:'working-capital',account:'未払消費税',role:'liability',amount:-500,status:'reference'}]});
 assert.match(e.increases[0],/^預り金の残高の増加（例：源泉税・社会保険料などの預かり/);
 assert.match(e.decreases[0],/^買掛金の残高の減少（例：仕入代金の支払い/);assert.match(e.decreases[1],/^未払消費税の残高の減少（例：税金の納付/);
});
