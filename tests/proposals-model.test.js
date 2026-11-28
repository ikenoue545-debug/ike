// v4.6 段階1：登録案を見て直す画面の中身（extension/proposals-model.js）。架空データだけを使う
'use strict';
const test=require('node:test'),assert=require('assert'),path=require('path'),fs=require('fs');
const ROOT=path.join(__dirname,'..');
const PC=require(path.join(ROOT,'src','v46','proposal-core.js')),PM=require(path.join(ROOT,'extension','proposals-model.js'));
const FB=require('./fixtures/fake-bookkeeping');

// 架空の freee の応答を fetchBookkeeping と同じ形にする（取得の確認は tests/bookkeeping-fetch.test.mjs）
function data(){const D=FB.build();return {walletables:D.walletables,walletTxns:D.txns,deals:D.deals,accountItems:D.account_items,taxes:D.taxes,partners:D.partners,items:D.items,sections:D.sections,userMatchers:D.user_matchers};}
function setup(){const d=data(),M=PM.masterLists(d),rows=PM.build(PC.propose(d),d,d.walletables);return {d,M,rows,by:Object.fromEntries(rows.map(r=>[r.description,r]))};}

test('拡張機能に入れた proposal-core は src/v46 と1文字も違わない',()=>{
 const a=fs.readFileSync(path.join(ROOT,'src/v46/proposal-core.js'),'utf8').replace(/\r\n/g,'\n'),b=fs.readFileSync(path.join(ROOT,'extension/proposal-core.js'),'utf8').replace(/\r\n/g,'\n');
 assert.strictEqual(a,b);
});

test('行：案の値と名前、口座名、確度。「人が決める」は値を空にして出す',()=>{
 const {M,rows,by}=setup();
 assert.strictEqual(rows.length,8);
 const t=by['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ'];
 assert.strictEqual(t.level,'high');assert.strictEqual(t.wallet,'架空銀行 普通');
 assert.strictEqual(PM.nameOf(M,'account_item_id',t.fields.account_item_id),'通信費');assert.strictEqual(PM.nameOf(M,'partner_id',t.fields.partner_id),'架空通信株式会社');
 const g=by['ｷﾕｳﾖ ｶｸｳ'];assert.strictEqual(g.level,'human');assert.ok(PM.FIELDS.every(f=>g.fields[f]===null));
 assert.match(PM.cannotCheck(g,M),/勘定科目が決まっていません/);
});

test('直す：マスタにある ID だけ受け付け、直したら「直した」になり、確認済みは未確認に戻る',()=>{
 const {M,by}=setup(),t=by['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ'];
 PM.setStatus(t,'checked',M,'架空の確認者');assert.strictEqual(t.status,'checked');assert.strictEqual(t.by,'架空の確認者');
 assert.throws(()=>PM.setField(t,'account_item_id',9999,M),/勘定科目がマスタにありません/);
 assert.throws(()=>PM.setField(t,'amount',1,M),/直せない項目/);
 PM.setField(t,'account_item_id','204',M);
 assert.strictEqual(t.fields.account_item_id,204);assert.ok(t.edited);assert.strictEqual(t.status,'open');assert.strictEqual(t.by,null);
 PM.setField(t,'account_item_id',201,M);assert.ok(!t.edited,'元に戻せば「直した」ではなくなる');
 // 使わない設定のマスタは選択肢に出さない
 const d=data();d.accountItems.push({id:299,name:'架空の使わない科目',available:false});assert.ok(!PM.masterLists(d).account_item_id.some(x=>x.id===299));
});

test('まとめて確認：「高」で直していないものだけ。「人が決める」は人が値を入れれば1件ずつ確認できる',()=>{
 const {M,rows,by}=setup();
 PM.setField(by['ｶｸｳｼｮｳﾃﾝ'],'tax_code',21,M);   // 直した「高」はまとめての対象から外れる
 const n=PM.bulkCheck(rows,M,'架空の確認者');
 assert.strictEqual(n,2);assert.deepStrictEqual(rows.filter(r=>r.status==='checked').map(r=>r.description).sort(),['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ','ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ'].sort());
 const g=by['ｷﾕｳﾖ ｶｸｳ'];assert.throws(()=>PM.setStatus(g,'checked',M),/決まっていません/);
 PM.setField(g,'account_item_id',203,M);PM.setField(g,'tax_code',21,M);PM.setStatus(g,'checked',M,'架空の確認者');assert.strictEqual(g.status,'checked');
 PM.setStatus(by['ｱﾏｿﾞﾝ ﾃｽﾄ'],'hold',M);
 const s=PM.summary(rows);
 assert.deepStrictEqual(s.byStatus,{open:4,checked:3,hold:1});assert.strictEqual(s.edited,2);assert.strictEqual(s.checkedAmount,5500+110000+250000);
});

test('保存と復元：明細ID・日付・金額・摘要が同じものだけ当て、変わった明細やマスタにない値は当てない',()=>{
 const a=setup();
 PM.setField(a.by['ｶｸｳｼｮｳﾃﾝ'],'account_item_id',203,a.M);PM.setStatus(a.by['ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ'],'checked',a.M,'架空の確認者');
 const store=PM.saved(a.rows);
 assert.strictEqual(Object.keys(store).length,2);assert.ok(!JSON.stringify(store).includes('ｶｸｳｼｮｳﾃﾝ'),'保存には明細の中身（摘要）を入れない');
 const b=setup();assert.strictEqual(PM.restore(b.rows,store,b.M),0);
 assert.strictEqual(b.by['ｶｸｳｼｮｳﾃﾝ'].fields.account_item_id,203);assert.ok(b.by['ｶｸｳｼｮｳﾃﾝ'].edited);assert.strictEqual(b.by['ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ'].status,'checked');
 // freee 側で金額が変わった明細には当てない
 const d=data();d.walletTxns.find(t=>t.status===1&&t.description==='ｶｸｳｼｮｳﾃﾝ').amount=1300;
 const M=PM.masterLists(d),rows=PM.build(PC.propose(d),d,d.walletables);
 assert.strictEqual(PM.restore(rows,store,M),1);assert.ok(!rows.find(r=>r.description==='ｶｸｳｼｮｳﾃﾝ').edited);
 // マスタから消えた科目は当てない（その行は案のまま）
 const d2=data();d2.accountItems=d2.accountItems.filter(x=>x.id!==203);const M2=PM.masterLists(d2),rows2=PM.build(PC.propose(d2),d2,d2.walletables);
 assert.strictEqual(PM.restore(rows2,store,M2),1);assert.strictEqual(rows2.find(r=>r.description==='ｶｸｳｼｮｳﾃﾝ').fields.account_item_id,204);
});

test('CSV：BOM 付き・名前で出す・式として読まれる文字を無害にする',()=>{
 const {M,rows}=setup();rows[0].description='=HYPERLINK("http://example.invalid")';
 const csv=PM.toCSV(rows,M);
 assert.ok(csv.startsWith('﻿"状態"'));assert.ok(csv.includes('"\'=HYPERLINK(""http://example.invalid"")"'));assert.ok(csv.includes('"通信費"'));
 assert.strictEqual(csv.trim().split('\r\n').length,1+rows.length);
});

test('画面：freee から来た文字列を HTML として入れない（innerHTML などを使わない）。書き込みの操作がない',()=>{
 const src=fs.readFileSync(path.join(ROOT,'extension/proposals.js'),'utf8');
 assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(src));
 assert.ok(!/fetch\(|XMLHttpRequest/.test(src),'画面は通信しない（取得は本体）');
 const msgs=[...src.matchAll(/sendMessage\(\{type:'([^']+)'/g)].map(m=>m[1]);assert.deepStrictEqual([...new Set(msgs)].sort(),['api/proposals','write/forget','write/register','write/setToken','write/status','write/testConnect','write/undo']);
 const bg=fs.readFileSync(path.join(ROOT,'extension/background.js'),'utf8');
 assert.ok(/api\/proposals/.test(bg)&&/事業所IDが一致しない/.test(bg));
});
