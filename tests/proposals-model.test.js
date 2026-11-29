// v4.6 段階1：登録案を見て直す画面の中身（extension/proposals-model.js）。架空データだけを使う
'use strict';
const test=require('node:test'),assert=require('assert'),path=require('path'),fs=require('fs');
const ROOT=path.join(__dirname,'..');
const PC=require(path.join(ROOT,'src','v46','proposal-core.js')),PM=require(path.join(ROOT,'extension','proposals-model.js'));
const FB=require('./fixtures/fake-bookkeeping');

// 架空の freee の応答を fetchBookkeeping と同じ形にする（取得の確認は tests/bookkeeping-fetch.test.mjs）
function data(){const D=FB.build();return {walletables:D.walletables,walletTxns:D.txns,deals:D.deals,accountItems:D.account_items,taxes:D.taxes,partners:D.partners,items:D.items,sections:D.sections,userMatchers:D.user_matchers};}
function setup(){const d=data(),M=PM.masterLists(d),rows=PM.build(PC.propose(d),d,d.walletables);return {d,M,rows,by:Object.fromEntries(rows.map(r=>[r.description,r]))};}

test('拡張機能に入れた evidence-core は src/v45 と1文字も違わない',()=>{
 const nl=f=>fs.readFileSync(path.join(ROOT,f),'utf8').replace(/\r\n/g,'\n');
 const a=nl('src/v45/evidence-core.js'),b=nl('extension/evidence-core.js');
 assert.strictEqual(a,b);
});

test('証憑：付けると保存に印（SHA-256）と名前だけ残り、付け替えたら確認し直し。中身は保存しない',()=>{
 const {M,rows,by}=setup(),t=by['ｶｸｳｼｮｳﾃﾝ'];PM.setStatus(t,'checked',M,'架空');
 assert.throws(()=>PM.setEvidence(t,{hash:'abc',name:'x'}),/印/);
 PM.setEvidence(t,{hash:'a'.repeat(64),name:'領収書.png',mime:'image/png',bytes:[1,2,3]});assert.strictEqual(t.status,'open');
 const st=PM.saved(rows),v=Object.values(st)[0];assert.deepStrictEqual(v.evidence,{hash:'a'.repeat(64),name:'領収書.png',mime:'image/png'});
 const b=setup();PM.restore(b.rows,st,b.M);assert.strictEqual(b.by['ｶｸｳｼｮｳﾃﾝ'].evidence.name,'領収書.png');
 assert.ok(PM.toCSV(rows,M).includes('"領収書.png"'));
});

test('拡張機能に入れた proposal-core は src/v46 と1文字も違わない',()=>{
 const a=fs.readFileSync(path.join(ROOT,'src/v46/proposal-core.js'),'utf8').replace(/\r\n/g,'\n'),b=fs.readFileSync(path.join(ROOT,'extension/proposal-core.js'),'utf8').replace(/\r\n/g,'\n');
 assert.strictEqual(a,b);
});

test('行：案の値と名前、口座名、確度。「人が決める」は値を空にして出す',()=>{
 const {M,rows,by}=setup();
 assert.strictEqual(rows.length,10);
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
 assert.throws(()=>PM.setField(t,'amount',1,M),/修正できない項目/);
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
 assert.deepStrictEqual(s.byStatus,{open:6,checked:3,hold:1});assert.strictEqual(s.edited,2);assert.strictEqual(s.checkedAmount,5500+110000+250000);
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

test('ボタン1回の自動（autoRun）：freee から読む・証憑を読むまで。登録（write/…）は送らず、最初にモーダルで確かめる',()=>{
 const pg=fs.readFileSync(path.join(ROOT,'extension/proposals.js'),'utf8').split('\r\n').join('\n');
 const start=pg.indexOf('async function autoRun(){'),body=pg.slice(start,pg.indexOf('\n}\n',start));
 assert.ok(body.length>200);
 assert.ok(!/write\/|registerReady|bulkCheck|setStatus/.test(body),'登録・確認済みにする処理を呼ばない');
 assert.ok(body.indexOf('UI.modal')>=0&&body.indexOf('UI.modal')<body.indexOf("sendMessage"),'送る前にモーダルで確かめる');
});

test('UI 部品（ui-kit.js）：文字は HTML として入れない・通信しない・確認は window.confirm ではなくモーダル',()=>{
 const ui=fs.readFileSync(path.join(ROOT,'extension/ui-kit.js'),'utf8'),pg=fs.readFileSync(path.join(ROOT,'extension/proposals.js'),'utf8');
 assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|fetch\(|XMLHttpRequest/.test(ui));
 assert.ok(!/[^.\w]confirm\(/.test(pg),'proposals.js は window.confirm を使わない');
 assert.ok(!/\.click\(\)/.test(pg),'proposals.js はボタンを .click() で押さない（画面の自動操作をしない）');
 for(const k of ['modal','hamburger','breadcrumbs','carousel','accordion','radios','pulldown','autocomplete','pullToRefresh','countUp','donut','meter'])assert.match(ui,new RegExp(k+'[,}]'));
 const html=fs.readFileSync(path.join(ROOT,'extension/proposals.html'),'utf8');for(const f of ['ds.css','ds-ui.css','ui-kit.js'])assert.ok(html.includes(f),f);
});

test('画面：freee から来た文字列を HTML として入れない（innerHTML などを使わない）。書き込みの操作がない',()=>{
 const src=fs.readFileSync(path.join(ROOT,'extension/proposals.js'),'utf8');
 assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(src));
 assert.ok(!/XMLHttpRequest|WebSocket|sendBeacon/.test(src));
 const fetches=[...src.matchAll(/fetch\(([^,)]+)/g)].map(m=>m[1]);assert.deepStrictEqual(fetches,['BRIDGE+path'],'画面が通信するのは、この PC の中継役（127.0.0.1:47615）だけ。freee は本体');
 assert.match(src,/const BRIDGE='http:\/\/127\.0\.0\.1:47615';/);
 const msgs=[...src.matchAll(/sendMessage\(\{type:'([^']+)'/g)].map(m=>m[1]);assert.deepStrictEqual([...new Set(msgs)].sort(),['api/proposals','write/exportLog','write/forget','write/importLog','write/register','write/setToken','write/settle','write/status','write/testConnect','write/undo']);
 const bg=fs.readFileSync(path.join(ROOT,'extension/background.js'),'utf8');
 assert.ok(/api\/proposals/.test(bg)&&/事業所IDが一致しない/.test(bg));
});

test('立替経費（B）：明細に合わなかった証憑から行を作る。日付・金額は人が確かめる。まとめて確認には入らない。保存から作り直せる',()=>{
 const {M,rows}=setup();
 const doc={hash:'b'.repeat(64),name:'立替_タクシー.jpg',mime:'image/jpeg',facts:{date:'2026-11-18',total:4400,counterparty:'架空交通',items_summary:'タクシー',suggested_account:'会議費',tax_lines:[{rate:10,amount:4400}],registration_no:null}};
 const b=PM.buildB(doc,M,{});rows.push(b);
 assert.strictEqual(b.level,'tatekae');assert.strictEqual(b.amount,4400);assert.strictEqual(PM.nameOf(M,'account_item_id',b.fields.account_item_id),'会議費');
 assert.strictEqual(PM.nameOf(M,'tax_code',b.fields.tax_code),'課対仕入10%');assert.ok(b.notes.some(n=>/登録番号/.test(n)));
 assert.ok(!PM.bulkCheckable(rows,M).includes(b),'まとめて確認には入らない');
 assert.throws(()=>PM.setBValue(b,'amount','-5'),/1円以上/);assert.throws(()=>PM.setBValue(b,'date','11/18'),/形/);
 PM.setBValue(b,'amount','4,500');assert.strictEqual(b.amount,4500);assert.throws(()=>PM.setBValue(b,'date','2026-02-30'),/ある日付/);
 assert.throws(()=>PM.setStatus(b,'checked',M,'架空 確認者'),/確かめた印/);PM.setBVerified(b,true);
 PM.setStatus(b,'checked',M,'架空 確認者');
 const st=PM.saved(rows),c=setup();PM.restore(c.rows,st,c.M);
 const b2=c.rows.find(r=>r.kind==='B');assert.ok(b2);assert.strictEqual(b2.amount,4500);assert.strictEqual(b2.status,'checked');assert.strictEqual(b2.evidence.name,'立替_タクシー.jpg');assert.strictEqual(b2.verified,true);
 const nb=PM.buildB({hash:'c'.repeat(64),name:'x.pdf',facts:{total:null}},M,{});assert.match(PM.cannotCheck(nb,M),/日付/);
});
