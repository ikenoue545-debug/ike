// v4.5（試作）証憑照合：ZIP の読み取りと突き合わせ（架空データだけを使う）
'use strict';
const test=require('node:test'),assert=require('assert'),path=require('path'),zlib=require('zlib');
const X=require(path.join(__dirname,'..','src','v45','evidence-core.js'));

// 小さな ZIP を作る（method 0/8、UTF-8 の印あり・なし、暗号化の印）
function zip(entries){
 const locals=[],central=[];let off=0;
 for(const e of entries){
  const name=Buffer.isBuffer(e.name)?e.name:Buffer.from(e.name,'utf8'),data=Buffer.from(e.data),method=e.method??8;
  const body=method===8?zlib.deflateRawSync(data):data,flag=(e.utf8===false?0:0x800)|(e.encrypted?1:0);
  const lh=Buffer.alloc(30);lh.writeUInt32LE(0x04034b50,0);lh.writeUInt16LE(20,4);lh.writeUInt16LE(flag,6);lh.writeUInt16LE(method,8);
  lh.writeUInt32LE(body.length,18);lh.writeUInt32LE(data.length,22);lh.writeUInt16LE(name.length,26);
  const ch=Buffer.alloc(46);ch.writeUInt32LE(0x02014b50,0);ch.writeUInt16LE(20,4);ch.writeUInt16LE(20,6);ch.writeUInt16LE(flag,8);ch.writeUInt16LE(method,10);
  ch.writeUInt32LE(body.length,20);ch.writeUInt32LE(data.length,24);ch.writeUInt16LE(name.length,28);ch.writeUInt32LE(off,42);
  locals.push(lh,name,body);central.push(ch,name);off+=30+name.length+body.length;
 }
 const cd=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);
 end.writeUInt32LE(cd.length,12);end.writeUInt32LE(off,16);
 return Buffer.concat([...locals,cd,end]);
}

test('ZIP：PDF・画像を取り出し、フォルダ・Mac の付属ファイル・読めない形式を分ける',async()=>{
 const sjis=Buffer.concat([Buffer.from([0x97,0xcc,0x8e,0xfb,0x8f,0x91]),Buffer.from('.png')]); // 「領収書.png」（Shift_JIS）
 const z=zip([{name:'4月/',data:'',method:0},{name:'4月/a.pdf',data:'%PDF-1.4 fake'},{name:sjis,data:'PNGDATA',utf8:false,method:0},
  {name:'__MACOSX/4月/._a.pdf',data:'x'},{name:'memo.txt',data:'hello'},{name:'secret.jpg',data:'x',encrypted:true,method:0}]);
 const r=await X.readZip(z);
 assert.deepStrictEqual(r.files.map(f=>[f.name,f.mime,Buffer.from(f.bytes).toString()]),[['4月/a.pdf','application/pdf','%PDF-1.4 fake'],['領収書.png','image/png','PNGDATA']]);
 assert.deepStrictEqual(r.skipped.map(s=>[s.name,s.reason]),[['memo.txt','証憑として読めない形式'],['secret.jpg','パスワード付き']]);
});
test('ZIP：ZIP でないもの・壊れたものは断る',async()=>{
 await assert.rejects(X.readZip(Buffer.from('not a zip at all, just some text bytes here')),/ZIP ファイルとして読めません/);
 const z=zip([{name:'a.pdf',data:'%PDF'}]);z.writeUInt32LE(0x12345678,z.length-22+16);
 await assert.rejects(X.readZip(z),/壊れて/);
});

// 架空の仕訳（freee の汎用仕訳の形）
const R=(id,date,debit,amount,credit,o={})=>({journalId:id,date,debit,debitAmount:amount,credit,creditAmount:amount,debitParty:o.party||'',debitTax:o.tax??'課対仕入10%',creditTax:'',description:o.desc||''});
const rows=[
 R('101','2026/04/03','消耗品費',3300,'現金',{party:'株式会社みどり文具'}),
 R('102','2026/04/10','会議費',1100,'現金',{party:'喫茶ひかり'}),
 {...R('102','2026/04/10','会議費',540,'現金',{party:'喫茶ひかり',tax:'課対仕入8%（軽）'})},
 R('103','2026/04/15','旅費交通費',12800,'普通預金',{party:'さくら交通'}),
 R('104','2026/04/20','接待交際費',55000,'未払金',{party:'料亭あおい'}),
 R('105','2026/04/25','地代家賃',120000,'普通預金',{party:'ほしぞら不動産'}),
 R('106','2026/04/28','減価償却費',80000,'工具器具備品',{tax:'対象外'}),
 R('107','2026/04/30','外注費',88000,'普通預金',{party:'デザイン室こだま'}),
];
const F=(o)=>({kind:'receipt',confidence:'high',notes:'',tax_lines:[],registration_no:'T1234567890123',...o});

test('取引（伝票）単位：複合仕訳を1つにし、税率ごとの金額をまとめる',()=>{
 const e=X.entries(rows).find(x=>x.id==='102');
 assert.strictEqual(e.total,1640);assert.deepStrictEqual([...e.byRate],[[10,1100],[8,540]]);assert.deepStrictEqual(e.accounts,['会議費']);
 assert.strictEqual(X.entries(rows).find(x=>x.id==='106').needsVoucher,false);
});

test('突き合わせ：一致・要確認・金額違い・帳簿に見当たらない・読めない・証憑が見当たらない',()=>{
 const docs=[
  {id:'a',name:'文具.pdf',facts:F({date:'2026-04-03',total:3300,counterparty:'(株)みどり文具 駅前店',tax_lines:[{rate:10,amount:3300}],suggested_account:'消耗品費'})},
  {id:'b',name:'喫茶.jpg',facts:F({date:'2026-04-10',total:1640,counterparty:'喫茶ひかり',tax_lines:[{rate:10,amount:1100},{rate:8,amount:540}],suggested_account:'会議費'})},
  {id:'c',name:'タクシー.jpg',facts:F({date:'2026-04-02',total:12800,counterparty:'さくら交通',registration_no:null,tax_lines:[{rate:10,amount:12800}]})},
  {id:'d',name:'料亭.pdf',facts:F({kind:'invoice',date:'2026-04-20',total:50000,counterparty:'料亭あおい',tax_lines:[{rate:10,amount:50000}]})},
  {id:'e',name:'謎.png',facts:F({date:'2026-04-22',total:7700,counterparty:'ネットショップ'})},
  {id:'f',name:'かすれ.jpg',facts:F({kind:'unreadable',date:null,total:null})},
  {id:'g',name:'外注.pdf',facts:F({kind:'invoice',date:'2026-04-30',total:88000,counterparty:'デザイン室こだま',suggested_account:'広告宣伝費',tax_lines:[{rate:10,amount:88000}]})},
 ];
 const r=X.match(docs,rows,{threshold:30000});
 const by=Object.fromEntries(r.items.map(it=>[it.doc.id,it]));
 assert.strictEqual(by.a.status,'ok');assert.strictEqual(by.a.entry.id,'101');
 assert.strictEqual(by.b.status,'ok');assert.strictEqual(by.b.entry.id,'102');
 // 日付13日ずれ＋登録番号なし（通常の控除）→ 要確認
 assert.strictEqual(by.c.status,'check');assert.strictEqual(by.c.entry.id,'103');
 assert.ok(by.c.findings.some(x=>/日付が13日ずれて/.test(x.text)));assert.ok(by.c.findings.some(x=>/登録番号/.test(x.text)));
 // 取引先と日付が同じで金額が違う → 金額違い
 assert.strictEqual(by.d.status,'amount');assert.strictEqual(by.d.entry.id,'104');assert.match(by.d.findings[0].text,/証憑 50,000円・帳簿 55,000円（差 5,000円）/);
 assert.strictEqual(by.e.status,'missing');
 assert.strictEqual(by.f.status,'unreadable');
 // 科目の見立てが違うだけなら「一致」のまま、参考として出す
 assert.strictEqual(by.g.status,'ok');assert.ok(by.g.findings.some(x=>x.level==='info'&&/広告宣伝費/.test(x.text)));
 // 期間（4/2〜4/30）の中で証憑のない3万円以上の費用（減価償却費は除く）
 assert.deepStrictEqual(r.unmatched.map(e=>e.id),['105']);
 assert.deepStrictEqual(r.range,{from:'2026-04-02',to:'2026-04-30'});
});

test('税率：証憑に8%があるのに帳簿が10%だけなら要確認',()=>{
 const r=X.match([{id:'x',name:'x',facts:F({date:'2026-04-03',total:3300,counterparty:'みどり文具',tax_lines:[{rate:8,amount:3300}]})}],rows);
 assert.strictEqual(r.items[0].status,'check');assert.ok(r.items[0].findings.some(x=>/8%の対象/.test(x.text)));
});

test('同じ金額の仕訳が2つあれば、日付と取引先の近い方に1対1で決める',()=>{
 const rs=[R('1','2026/05/01','消耗品費',1000,'現金',{party:'A商店'}),R('2','2026/05/20','消耗品費',1000,'現金',{party:'B商店'})];
 const r=X.match([{id:'p',name:'p',facts:F({date:'2026-05-19',total:1000,counterparty:'B商店'})},{id:'q',name:'q',facts:F({date:'2026-05-02',total:1000,counterparty:'A商店'})}],rs);
 assert.deepStrictEqual(r.items.map(it=>it.entry.id),['2','1']);
});

test('名前の近さ：会社の種類・支店名・記号の違いは同じとみなす',()=>{
 assert.strictEqual(X.similar('株式会社みどり文具','(株)みどり文具 駅前店'),true);
 assert.strictEqual(X.similar('Google Japan G.K.','google japan'),true);
 assert.strictEqual(X.similar('喫茶ひかり','料亭あおい'),false);
 assert.strictEqual(X.similar('','x'),null);
});

test('結果のCSV：BOM付き・判定と気づいた点',()=>{
 const r=X.match([{id:'e',name:'謎.png',facts:F({date:'2026-04-22',total:7700,counterparty:'ネットショップ'})}],rows);
 const csv=X.toCSV(r);assert.ok(csv.startsWith('﻿"判定"'));assert.match(csv,/"帳簿に見当たらない","謎.png","2026-04-22","7700"/);
});

test('ZIP：呼ぶ側で件数・合計の上限を小さくでき、展開しながら止める（画面は200件・150MBまで）',async()=>{
 const z=zip([{name:'a.pdf',data:'%PDF-1.4 aaaa'},{name:'b.pdf',data:'%PDF-1.4 bbbb'},{name:'c.pdf',data:'%PDF-1.4 cccc'}]);
 await assert.rejects(X.readZip(z,{files:2}),/多すぎます（2件まで）/);
 await assert.rejects(X.readZip(z,{totalBytes:20}),/合計0MBを超えて/);
 assert.equal((await X.readZip(z)).files.length,3);
});
