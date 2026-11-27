// v4.4b F04（第一段）：利益と現預金の差の説明文（架空の計算結果だけを使う）
'use strict';
const test=require('node:test'),assert=require('assert'),path=require('path');
const X=require(path.join(__dirname,'..','src','v44','cash-explain.js'));
const month={month:'2026-03',openingCash:1000000,closingCash:800000,profit:1000000,status:'reference',residual:30000,reasons:[],
 lines:[{kind:'profit',amount:1000000,status:'reference'},{kind:'working-capital',account:'売掛金',role:'asset',amount:-600000,status:'reference'},
  {kind:'working-capital',account:'未払費用',role:'liability',amount:370000,status:'reference'},{kind:'working-capital',account:'セゾンカード',role:'liability',amount:-50000,status:'reference'},
  {kind:'working-capital',account:'買掛金',role:'liability',amount:0,status:'reference'},{kind:'financing',label:'事業主資金',amount:-300000,status:'reference'},{kind:'financing',label:'事業主資金',amount:-200000,status:'reference'},
  {kind:'working-capital',account:'前払費用',role:'asset',amount:-1,status:'pending'}]};

test('見出し：利益と現預金の増減（前月末→月末）',()=>{
 const e=X.explain(month,{type:'individual'});
 assert.strictEqual(e.headline,'2026年3月は利益が1,000,000円出ていますが、現預金は200,000円減りました（1,000,000円→800,000円）。');
});
test('減らした要因・増やした要因を大きい順に、平易な言葉で（0円・保留の行は使わない）',()=>{
 const e=X.explain(month,{type:'individual'});
 assert.deepStrictEqual(e.decreases,['売掛金の増加（まだ入金されていない売上など） 600,000円','事業主貸（事業のお金を事業主が引き出した額） 500,000円','セゾンカードの残高の減少（カード代金の引落し） 50,000円']);
 assert.deepStrictEqual(e.increases,['未払費用の増加（まだ支払っていない費用など） 370,000円']);
});
test('個人なら事業主貸は経費ではないと説明。法人では書かない',()=>{
 assert.match(X.explain(month,{type:'individual'}).owner,/事業主貸の500,000円は、事業のお金を事業主が引き出した額で、経費ではありません/);
 assert.strictEqual(X.explain(month,{type:'corp'}).owner,'');
});
test('確定した月は未解明差額を示す（0にしない）。保留の月は数字を作らず理由を示す',()=>{
 assert.match(X.text(X.explain(month,{type:'individual'})),/説明できない差が30,000円残っています（強制的に0にはしていません）/);
 const p=X.text(X.explain({...month,status:'pending',residual:null,reasons:['当期仕訳の全取引・全口座を含むか未確認です。']},{type:'corp'}));
 assert.match(p,/参考（条件未確定）：.*当期仕訳の全取引・全口座を含むか未確認です。/);assert.doesNotMatch(p,/説明できない差/);
});
test('現預金の残高がそろわない月は計算できないと書く',()=>{
 assert.match(X.explain({month:'2026-04',openingCash:null,closingCash:5,profit:1,lines:[],status:'pending',reasons:[]}).headline,/計算できていません/);
});

test('利益と現預金が同じ向きなら「出ていて」',()=>{
 assert.match(X.explain({...month,closingCash:1200000}).headline,/利益が1,000,000円出ていて、現預金は200,000円増えました/);
});
test('同じ月の事業主貸は合計して1行に（300,000円＋200,000円）',()=>{
 const e=X.explain(month,{type:'individual'});
 assert.strictEqual(e.decreases.filter(x=>/事業主貸/.test(x)).length,1);
 assert.match(e.owner,/事業主貸の500,000円/);
});

test('負債の科目は意味ごとに説明する（預り金・買掛金・未払の税金）',()=>{
 const e=X.explain({month:'2026-05',openingCash:0,closingCash:0,profit:0,status:'pending',reasons:[],lines:[
  {kind:'working-capital',account:'預り金',role:'liability',amount:25000,status:'reference'},{kind:'working-capital',account:'買掛金',role:'liability',amount:-1000,status:'reference'},
  {kind:'working-capital',account:'未払消費税',role:'liability',amount:-500,status:'reference'}]});
 assert.deepStrictEqual(e.increases,['預り金の増加（源泉税・社会保険料などの預かり。後で納める） 25,000円']);
 assert.deepStrictEqual(e.decreases,['買掛金の減少（仕入代金の支払い） 1,000円','未払消費税の減少（税金の納付） 500円']);
});
