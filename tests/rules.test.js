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
 let x=st(R.assess({type:'corp',closingMonth:3,start:'2025-04',end:'2026-03'}),'IT-SHOKYAKU-40');assert.match(x.message,/30万円未満。/);assert.doesNotMatch(x.message,/40万/);
 x=st(R.assess({type:'corp',closingMonth:12,start:'2026-01',end:'2026-12'}),'IT-SHOKYAKU-40');assert.match(x.message,/30万円未満→40万円未満/);assert.match(x.message,/途中で基準が切り替わる/);
 x=st(R.assess({type:'corp',closingMonth:3,start:'2028-04',end:'2029-03'}),'IT-SHOKYAKU-40');assert.strictEqual(x.status,'possible');
 x=st(R.assess({type:'corp',closingMonth:3,start:'2029-04',end:'2030-03'}),'IT-SHOKYAKU-40');assert.strictEqual(x.status,'pending');assert.match(x.message,/延長の法律を確認するまで判定しない/);
});

test('インボイスの経過措置：2026/10/1で80%→70%',()=>{
 const x=st(R.assess({type:'corp',closingMonth:3,start:'2026-04',end:'2027-03'}),'CT-INV-RATIO');
 assert.match(x.message,/80%→70%/);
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
