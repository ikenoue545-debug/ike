// v4.4b S2（F02 第一段）：制度ルール表の境界の確認（架空の会社設定だけを使う）
'use strict';
const test=require('node:test'),assert=require('assert'),path=require('path');
const R=require(path.join(__dirname,'..','src','v44','rules.js'));
const st=(x,id)=>x.items.find(i=>i.rule.id===id);

test('事業年度の計算（決算月から）',()=>{
 assert.deepStrictEqual(R.fiscalYear('2026-04',3),{start:'2026-04',end:'2027-03'});
 assert.deepStrictEqual(R.fiscalYear('2026-01',12),{start:'2026-01',end:'2026-12'});
 assert.deepStrictEqual(R.fiscalYear('2026-11','3'),{start:'2026-04',end:'2027-03'});   // 期の途中から始まる対象期間・文字列の決算月
 assert.strictEqual(R.fiscalYear('2026-04',null),null);
});

test('2割特例：課税期間が2026/9/30を含むか',()=>{
 assert.strictEqual(st(R.assess({type:'corp',closingMonth:3,start:'2026-04',end:'2027-03'}),'CT-2WARI').status,'possible');   // 2027年3月期まで
 assert.strictEqual(st(R.assess({type:'corp',closingMonth:3,start:'2027-04',end:'2028-03'}),'CT-2WARI').status,'excluded');
 assert.strictEqual(st(R.assess({type:'corp',closingMonth:9,start:'2025-10',end:'2026-09'}),'CT-2WARI').status,'possible');   // 9/30 で終わる期
 assert.strictEqual(st(R.assess({type:'corp',closingMonth:8,start:'2025-09',end:'2026-08'}),'CT-2WARI').status,'excluded');   // 8月決算は9/30を含まない
 assert.strictEqual(st(R.assess({type:'individual',start:'2026-01',end:'2026-12'}),'CT-2WARI').status,'possible');           // 個人は2026年分まで
 assert.strictEqual(st(R.assess({type:'individual',start:'2027-01',end:'2027-12'}),'CT-2WARI').status,'excluded');
 assert.strictEqual(st(R.assess({type:'corp',closingMonth:null,start:'2026-04',end:'2027-03'}),'CT-2WARI').status,'pending');
});

test('3割特例：個人の2027年分・2028年分だけ',()=>{
 for(const [y,s] of [[2026,'excluded'],[2027,'possible'],[2028,'possible'],[2029,'excluded']])assert.strictEqual(st(R.assess({type:'individual',start:y+'-01',end:y+'-12'}),'CT-3WARI').status,s,String(y));
 assert.strictEqual(st(R.assess({type:'corp',closingMonth:12,start:'2027-01',end:'2027-12'}),'CT-3WARI').status,'excluded');
});

test('防衛特別法人税：2026/4/1以後に開始する事業年度',()=>{
 assert.strictEqual(st(R.assess({type:'corp',closingMonth:3,start:'2026-04',end:'2027-03'}),'CORP-BOEI').status,'possible');
 assert.strictEqual(st(R.assess({type:'corp',closingMonth:2,start:'2026-03',end:'2027-02'}),'CORP-BOEI').status,'excluded');
 assert.strictEqual(st(R.assess({type:'individual',start:'2026-01',end:'2026-12'}),'CORP-BOEI').status,'excluded');
});

test('中小法人の交際費の特例：2027/3/31以前に開始する事業年度まで。以後は判定しない',()=>{
 assert.strictEqual(st(R.assess({type:'corp',closingMonth:2,start:'2026-03',end:'2027-02'}),'CORP-SETTAI-SME').status,'possible');
 assert.strictEqual(st(R.assess({type:'corp',closingMonth:3,start:'2027-04',end:'2028-03'}),'CORP-SETTAI-SME').status,'pending');
});

test('少額減価償却資産：2026/4/1で30万→40万。2029/4/1以後は判定しない',()=>{
 let x=st(R.assess({type:'corp',closingMonth:3,start:'2025-04',end:'2026-03'}),'IT-SHOKYAKU-40');assert.match(x.message,/2025-04〜2026-03：30万円未満/);assert.doesNotMatch(x.message,/40万/);
 x=st(R.assess({type:'corp',closingMonth:12,start:'2026-01',end:'2026-12'}),'IT-SHOKYAKU-40');assert.match(x.message,/2026-01〜2026-03：30万円未満／2026-04〜2026-12：40万円未満/);
 x=st(R.assess({type:'corp',closingMonth:12,start:'2029-01',end:'2029-12'}),'IT-SHOKYAKU-40');assert.match(x.message,/2029-01〜2029-03：40万円未満／2029-04〜2029-12：2029\/4\/1以後の取得は、延長の法律を確認するまで判定しない/);
 x=st(R.assess({type:'corp',closingMonth:3,start:'2028-04',end:'2029-03'}),'IT-SHOKYAKU-40');assert.strictEqual(x.status,'possible');
 x=st(R.assess({type:'corp',closingMonth:3,start:'2029-04',end:'2030-03'}),'IT-SHOKYAKU-40');assert.strictEqual(x.status,'pending');assert.match(x.message,/延長の法律を確認するまで判定しない/);
});

test('インボイスの経過措置：2026/10/1で80%→70%。2031/10/1以後は経過措置なし',()=>{
 let x=st(R.assess({type:'corp',closingMonth:3,start:'2026-04',end:'2027-03'}),'CT-INV-RATIO');
 assert.match(x.message,/2026-04〜2026-09：80%／2026-10〜2027-03：70%/);
 x=st(R.assess({type:'corp',closingMonth:3,start:'2032-04',end:'2033-03'}),'CT-INV-RATIO');
 assert.strictEqual(x.status,'excluded');assert.match(x.message,/経過措置なし/);
});

test('対象期間が2つの事業年度にまたがると、年度ごとに判定する（3月決算・2026年3月〜10月）',()=>{
 const a=R.assess({type:'corp',closingMonth:3,start:'2026-03',end:'2026-10'});
 assert.deepStrictEqual(a.periods,[{start:'2025-04',end:'2026-03'},{start:'2026-04',end:'2027-03'}]);
 const boei=st(a,'CORP-BOEI');assert.strictEqual(boei.status,'possible');assert.match(boei.message,/2025-04〜2026-03：2026\/4\/1より前に開始した事業年度は対象外／2026-04〜2027-03：開始日の要件を満たします/);
 assert.strictEqual(st(a,'CT-2WARI').status,'possible');
});

test('設定が足りなければ結論を出さない（法人で決算月なし・未知の区分・対象期間なし）',()=>{
 for(const a of [R.assess({type:'corp',closingMonth:null,start:'2026-04',end:'2027-03'}),R.assess({type:'corp',closingMonth:'',start:'2026-04',end:'2027-03'})])
  for(const id of ['CT-INV-RATIO','IT-SHOKYAKU-40','CORP-SETTAI','CORP-BOEI','CT-2WARI'])assert.strictEqual(st(a,id).status,'pending',id);
 const odd=R.assess({type:'company',closingMonth:3,start:'2026-04',end:'2027-03'});
 assert.ok(odd.items.filter(i=>!i.rule.unused).every(i=>i.status==='pending'));
 const noStart=R.assess({type:'individual',start:'',end:''});
 assert.strictEqual(st(noStart,'CT-3WARI').status,'pending');
});

test('中小法人の交際費の特例：2014/4/1より前に開始した事業年度は対象外',()=>{
 assert.strictEqual(st(R.assess({type:'corp',closingMonth:3,start:'2013-04',end:'2014-03'}),'CORP-SETTAI-SME').status,'excluded');
});

test('防衛特別法人税は「対象」と断定しない（開始日の要件と、法人税を課される法人という条件を示す）',()=>{
 const x=st(R.assess({type:'corp',closingMonth:3,start:'2026-04',end:'2027-03'}),'CORP-BOEI');
 assert.match(x.message,/開始日の要件を満たします。法人税を課される法人は/);assert.doesNotMatch(x.message,/対象です/);
});

test('改正案（未成立）は判定に使わない。区分が未設定なら結論を出さない',()=>{
 const a=R.assess({type:'corp',closingMonth:3,start:'2026-04',end:'2027-03'});
 assert.strictEqual(st(a,'CT-RATE-CUT').status,'unused');
 const b=R.assess({type:'',closingMonth:3,start:'2026-04',end:'2027-03'});
 assert.ok(b.items.filter(i=>!i.rule.unused).every(i=>i.status==='pending'));
});

test('確認日から180日を過ぎたら再確認を促す',()=>{
 assert.strictEqual(R.assess({type:'corp',closingMonth:3,start:'2026-04',end:'2027-03',today:'2027-04-07'}).stale,false);
 assert.strictEqual(R.assess({type:'corp',closingMonth:3,start:'2026-04',end:'2027-03',today:'2027-04-08'}).stale,true);
});

test('取引の日で決まる制度の表示範囲は、対象期間の中に収まる',()=>{
 let x=st(R.assess({type:'corp',closingMonth:3,start:'2023-01',end:'2023-02'}),'CT-INV-RATIO');
 assert.strictEqual(x.message,'2023-01〜2023-02：この表の期間より前');
 x=st(R.assess({type:'corp',closingMonth:3,start:'2032-01',end:'2032-02'}),'CT-INV-RATIO');
 assert.strictEqual(x.message,'2032-01〜2032-02：2031/10/1以後の課税仕入れは経過措置なし');
});

test('年度が上限を超えるときは、黙って落とさず判定保留',()=>{
 const a=R.assess({type:'individual',start:'2017-12',end:'2027-01'});
 assert.strictEqual(st(a,'CT-3WARI').status,'pending');assert.match(st(a,'CT-3WARI').message,/超えるため/);
});
