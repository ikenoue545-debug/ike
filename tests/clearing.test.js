// v4.4b F06：仮勘定・立替の解消確認（検出の部分。架空のデータだけを使う）
'use strict';
const test=require('node:test'),assert=require('assert'),path=require('path');
// addFindings を包む部分が読み込めるよう、最小の ReviewFinancial を用意してから読み込む
globalThis.ReviewFinancial={addFindings(){}};
require(path.join(__dirname,'..','src','v44','clearing.js'));
const C=globalThis.ReviewClearing;
const months=['2026-01','2026-02','2026-03','2026-04','2026-05','2026-06'];
const group=(account,vals,role='asset')=>({account,role,values:Object.fromEntries(months.map((m,i)=>[m,vals[i]]))});
const tagRows=(account,dim,tag,vals)=>months.map((m,i)=>({date:m,account,amount:vals[i],tagDimension:dim,tagValue:tag}));
const totalRows=(account,vals)=>months.map((m,i)=>({date:m,account,amount:vals[i]}));
const j=(date,debit,credit,amount,extra={})=>({date,debit,credit,debitAmount:amount,creditAmount:amount,description:'',...extra});

test('(1) 科目の残高が0円でなく、3か月以上同じなら候補。2か月なら候補にしない',()=>{
 const model={months,bs:[group('仮払金',[0,5000,5000,5000,5000,5000]),group('立替金',[0,0,0,3000,3000,3000])],current:[]};
 const xs=C.detect(model,{datasets:{}});
 const a=xs.filter(x=>x.kind==='static-total');
 assert.deepStrictEqual(a.map(x=>x.account),['仮払金']);
 assert.match(a[0].reason,/2026-02末から2026-06末まで同じ額/);assert.match(a[0].reason,/観察できる範囲で4か月/);
});

test('(1) 0円のまま・最後に動いた科目・対象外の科目は候補にしない',()=>{
 const model={months,bs:[group('仮払金',[0,0,0,0,0,0]),group('仮受金',[1,1,1,1,1,2],'liability'),group('普通預金',[9,9,9,9,9,9],'cash')],current:[]};
 assert.deepStrictEqual(C.detect(model,{datasets:{}}).filter(x=>x.kind==='static-total'),[]);
});

test('(2) タグ別に±が残り科目合計は0円：精算の付け忘れか精算漏れか（確定しない）',()=>{
 const model={months,bs:[group('立替金',[0,0,0,0,0,0])],current:[]};
 const session={datasets:{monthlyBS:[...totalRows('立替金',[0,0,0,0,0,0]),...tagRows('立替金','item','登録手数料',[0,0,230000,230000,230000,230000]),...tagRows('立替金','item','未選択',[0,0,-230000,-230000,-230000,-230000])]}};
 const xs=C.detect(model,session).filter(x=>x.kind==='static-tag');
 assert.strictEqual(xs.length,1);
 assert.match(xs[0].title,/立替金：品目ごとに見ると、動いていない残高があります（2件）/);
 assert.match(xs[0].reason,/登録手数料 \+230,000円/);assert.match(xs[0].reason,/未選択 -230,000円/);
 assert.match(xs[0].reason,/2026-06末の科目全体では0円ですが、品目ごとに見るとプラスとマイナスが残っています/);
 assert.match(xs[0].reason,/切り口をまたいで金額を足し合わせません/);
 assert.strictEqual(xs[0].amount,230000);   // 切り口の中でも足し合わせない（最大の残高）
 assert.match(xs[0].reason,/どちらかは確定しません/);
});

test('(2) 期首の行は使わない。動いているタグは候補にしない',()=>{
 const model={months,bs:[],current:[]};
 const session={datasets:{monthlyBS:[{date:'2025-12',account:'仮払金',amount:9,tagDimension:'party',tagValue:'A',opening:true},...tagRows('仮払金','party','A',[1,2,3,4,5,6])]}};
 assert.deepStrictEqual(C.detect(model,session).filter(x=>x.kind==='static-tag'),[]);
});

test('(3) 同じ相手の立替が2回以上あり精算がない → 候補。精算があれば候補にしない',()=>{
 const rows=[j('2026-01-10','立替金','普通預金',1000,{debitParty:'架空 太郎'}),j('2026-02-10','立替金','普通預金',2000,{debitParty:'架空 太郎'}),
  j('2026-01-15','立替金','普通預金',500,{debitParty:'架空 花子'}),j('2026-02-15','立替金','普通預金',500,{debitParty:'架空 花子'}),j('2026-03-01','普通預金','立替金',1000,{creditParty:'架空 花子'})];
 const xs=C.detect({months,bs:[],current:rows},{datasets:{}}).filter(x=>x.kind==='unsettled-repeat');
 assert.strictEqual(xs.length,1);
 assert.match(xs[0].reason,/「架空太郎」の借方（発生）が2回（合計 \+3,000円、2026-01〜2026-02）/);
});

test('(3) 仮受金は貸方が発生、借方が精算',()=>{
 const rows=[j('2026-01-10','普通預金','仮受金',1000,{creditParty:'架空商事'}),j('2026-02-10','普通預金','仮受金',1000,{creditParty:'架空商事'})];
 const xs=C.detect({months,bs:[],current:rows},{datasets:{}}).filter(x=>x.kind==='unsettled-repeat');
 assert.strictEqual(xs.length,1);assert.match(xs[0].reason,/貸方（発生）/);
});

test('addFindings に「temp」の候補として渡す（法人なら経済的利益の確認を足す）',()=>{
 const got=[];
 globalThis.ReviewFinancial.addFindings({months,bs:[group('仮払金',[0,5000,5000,5000,5000,5000])],current:[]},{project:{type:'corp'},datasets:{}},(check,title,reason,amount,rows,opts)=>got.push({check,title,amount,opts}));
 assert.strictEqual(got.length,1);assert.strictEqual(got[0].check,'temp');assert.strictEqual(got[0].amount,5000);
 assert.ok(got[0].opts.steps.some(s=>/経済的利益/.test(s)));
 assert.ok(JSON.parse(got[0].opts.reviewContext)[0]==='v44-clearing');
});

test('(2) 同じ月の科目合計が0円でなければ「科目全体では0円」と書かない',()=>{
 const model={months,bs:[group('立替金',[0,0,0,0,50,50])],current:[]};
 const session={datasets:{monthlyBS:[...totalRows('立替金',[0,0,0,0,50,50]),...tagRows('立替金','party','A',[0,0,100,100,100,100]),...tagRows('立替金','party','B',[0,0,-50,-50,-50,-50])]}};
 const x=C.detect(model,session).find(x=>x.kind==='static-tag');
 assert.ok(x);assert.doesNotMatch(x.reason,/科目全体では0円/);
});

test('(2) 同じタグ・同じ月の行が食い違えば、そのタグは判定しない',()=>{
 const session={datasets:{monthlyBS:[...tagRows('仮払金','party','A',[1,1,1,1,1,1]),{date:'2026-06',account:'仮払金',amount:2,tagDimension:'party',tagValue:'A'}]}};
 assert.deepStrictEqual(C.detect({months,bs:[],current:[]},session).filter(x=>x.kind==='static-tag'),[]);
});

test('(1) 期首の行は月数に数えない。最後の月が欠けていれば「最終観察月の時点で」',()=>{
 const rows=[{date:'2026-01',account:'仮払金',amount:5000,opening:true},...['2026-02','2026-03','2026-04'].map(m=>({date:m,account:'仮払金',amount:5000}))];
 const model={months,bs:[group('仮払金',[5000,5000,5000,5000,null,null])],current:[]};
 let xs=C.detect(model,{datasets:{monthlyBS:rows}}).filter(x=>x.kind==='static-total');
 assert.deepStrictEqual(xs,[]);   // 2〜4月の実際の月末は2か月分の遷移しかない
 rows.push({date:'2026-05',account:'仮払金',amount:5000});
 model.bs[0].values['2026-05']=5000;
 xs=C.detect(model,{datasets:{monthlyBS:rows}}).filter(x=>x.kind==='static-total');
 assert.strictEqual(xs.length,1);assert.match(xs[0].reason,/最終観察月（2026-05末）の時点で/);
});

test('(3) 別の取引先の精算・最初の発生より前の行・仮勘定どうしの振替・0円は、精算に数えない',()=>{
 const base=[j('2026-02-10','立替金','普通預金',1000,{debitParty:'A'}),j('2026-03-10','立替金','普通預金',1000,{debitParty:'A'})];
 const extra=[j('2026-04-01','普通預金','立替金',5000,{creditParty:'B'}),j('2026-01-05','普通預金','立替金',2000,{creditParty:'A'}),j('2026-04-02','仮払金','立替金',2000,{creditParty:'A'}),j('2026-04-03','普通預金','立替金',0,{creditParty:'A'})];
 const xs=C.detect({months,bs:[],current:[...base,...extra]},{datasets:{}}).filter(x=>x.kind==='unsettled-repeat'&&/「A」/.test(x.reason));
 assert.strictEqual(xs.length,1);assert.match(xs[0].reason,/合計 0円 です/);
});

test('(3) 精算が一部だけなら、残りの額で候補にする。全額なら候補にしない',()=>{
 const inc=[j('2026-02-10','立替金','普通預金',1000,{debitParty:'A'}),j('2026-03-10','立替金','普通預金',1000,{debitParty:'A'})];
 let xs=C.detect({months,bs:[],current:[...inc,j('2026-04-01','普通預金','立替金',1500,{creditParty:'A'})]},{datasets:{}}).filter(x=>x.kind==='unsettled-repeat');
 assert.strictEqual(xs.length,1);assert.strictEqual(xs[0].amount,500);
 xs=C.detect({months,bs:[],current:[...inc,j('2026-04-01','普通預金','立替金',2000,{creditParty:'A'})]},{datasets:{}}).filter(x=>x.kind==='unsettled-repeat');
 assert.deepStrictEqual(xs,[]);
});

test('根拠の行は、取込の順が変わっても同じ（S1 の引継ぎのため）',()=>{
 const rows=[j('2026-02-10','立替金','普通預金',1000,{debitParty:'A',journalId:'1'}),j('2026-03-10','立替金','普通預金',2000,{debitParty:'A',journalId:'2'})];
 const a=C.detect({months,bs:[],current:rows},{datasets:{}})[0],b=C.detect({months,bs:[],current:rows.slice().reverse()},{datasets:{}})[0];
 assert.deepStrictEqual(a.rows,b.rows);assert.deepStrictEqual(a.context,b.context);
});
