// v4.4b F03（第一段）：月次変動の根拠の補足（架空の資料だけを使う）
'use strict';
const test=require('node:test'),assert=require('assert'),path=require('path');
globalThis.ReviewVariance={findingHTML:()=> '<div><ul class="vx-infer"><li>推測</li></ul></div>',tag:(r,side,dim)=>String(r[side+'Party']||r.party||'').trim()};
require(path.join(__dirname,'..','src','v44','variance-plus.js'));
const P=globalThis.ReviewVariancePlus,V=globalThis.ReviewVariance;
const esc=v=>String(v);
const j=(date,debit,credit,amount,extra={})=>({date,debit,credit,debitAmount:amount,creditAmount:amount,description:'',...extra});
const pl={monthlyCheck:true,account:'広告宣伝費',months:['2026-03'],title:'広告宣伝費の月次金額が前月から大きく変動'};
const agree=(type,acc,...ms)=>({financial:{comparisons:ms.map(m=>({type,account:acc,month:m,status:'agree'})),audit:{coverage:[{month:'2026-03',available:true,ready:true}]}}});
const rows=[j('2026-03-08','広告宣伝費','普通預金',186000,{debitParty:'A社'}),j('2026-03-10','広告宣伝費','普通預金',4000),j('2026-03-11','広告宣伝費','普通預金',3000,{party:'共通欄の取引先'}),
 j('2026-03-20','普通預金','広告宣伝費',5000,{creditParty:'B社'}),j('2026-03-21','広告宣伝費','普通預金',5000,{debitParty:'B社',journalId:'9'}),
 j('2026-03-22','広告宣伝費','未払金',7000,{debitParty:'C社'}),j('2026-03-23','普通預金','広告宣伝費',7000,{creditParty:'C社'}),
 j('2026-03-25','広告宣伝費','普通預金',-1000,{debitParty:'D社'}),j('2026-03-26','広告宣伝費','広告宣伝費',2000,{debitParty:'E社',creditParty:'E社'}),j('2026-02-10','広告宣伝費','普通預金',9999,{debitParty:'A社'})];

test('PL：当月の借方・貸方の合計（科目は完全一致）、取引先が空欄の明細は v4.3 と同じ判定',()=>{
 const x=P.facts(pl,{datasets:{current:[...rows,j('2026-03-30','広告 宣伝費','普通預金',99)]}},agree('PL','広告宣伝費','2026-02','2026-03'));
 assert.strictEqual(x.debit,186000+4000+3000+5000+7000-1000+2000);assert.strictEqual(x.credit,5000+7000+2000);
 assert.deepStrictEqual(x.untagged,{amount:4000,lines:1,total:186000+4000+3000+5000+5000+7000+7000+1000+2000+2000});   // 共通欄の取引先は空欄とみなさない
});
test('同額の逆方向取引：相手の科目が逆のときだけ。同じ行・同じ仕訳とは組み合わせない',()=>{
 const x=P.facts(pl,{datasets:{current:rows}},agree('PL','広告宣伝費','2026-02','2026-03'));
 assert.deepStrictEqual(x.reversals.map(r=>[r.party,r.amount,r.counter]),[['B社',5000,'普通預金']]);   // C社は相手科目が逆でない（未払金と普通預金）、E社は同じ行
 assert.strictEqual(x.negatives.length,1);
});
test('PLは比べる2つの月の照合がどちらも一致のときだけ原因の候補を出す',()=>{
 const half={financial:{comparisons:[{type:'PL',account:'広告宣伝費',month:'2026-03',status:'agree'},{type:'PL',account:'広告宣伝費',month:'2026-02',status:'pending'}]}};
 const x=P.facts(pl,{datasets:{current:rows}},half);assert.strictEqual(x.reconcile,'pending');
 const h=P.html(x,esc);assert.match(h,/参考（照合未確定）/);assert.doesNotMatch(h,/同額の逆方向取引/);
 assert.match(V.findingHTML(pl,{datasets:{current:rows}},half),/理由の推測は、照合を確かめるまで表示しません/);
 assert.doesNotMatch(V.findingHTML(pl,{datasets:{current:rows}},half),/vx-infer/);
 assert.match(V.findingHTML(pl,{datasets:{current:rows}},agree('PL','広告宣伝費','2026-02','2026-03')),/vx-infer/);
});
test('照合の結果がなければ「照合結果なし」（一致とはみなさない）',()=>{
 const x=P.facts(pl,{datasets:{current:rows}},{financial:{comparisons:[]}});assert.strictEqual(x.reconcile,'none');assert.match(P.html(x,esc),/照合結果なし/);
});
test('BS：月末残高の差と当月の取引額を別の行に。仕訳が未読込の月は「未集計」（0円にしない）',()=>{
 const f={monthlyCheck:true,account:'売掛金',months:['2026-03'],title:'売掛金の月末残高が前月から大きく変動'};
 const res={financial:{bs:[{account:'売掛金',role:'asset',values:{'2026-02':100000,'2026-03':400000}}],comparisons:[{type:'BS',account:'売掛金',month:'2026-03',status:'agree'}],audit:{coverage:[{month:'2026-03',available:false}]}}};
 const x=P.facts(f,{datasets:{current:[]}},res);
 assert.deepStrictEqual(x.balance,{now:400000,before:100000,diff:300000});assert.strictEqual(x.available,false);
 const h=P.html(x,esc);assert.match(h,/月末残高の差（帳票）<\/th><td>300,000円/);assert.match(h,/未集計（この月の仕訳が読み込まれていません）/);assert.doesNotMatch(h,/0円<\/td>/);
});
test('種類はタイトルの末尾で決める（科目名に「月末残高」を含んでも取り違えない）。対象外の候補には足さない',()=>{
 assert.strictEqual(P.facts({monthlyCheck:true,account:'月末残高調整',months:['2026-03'],title:'月末残高調整の月次金額が前月から大きく変動'},{datasets:{current:[]}},{}).type,'PL');
 assert.strictEqual(P.facts({monthlyCheck:true,account:'X',months:['2026-03'],title:'別の候補'},{},{}),null);
});

test('同じ複合仕訳の別の行どうしは、逆方向取引として組み合わせない',()=>{
 const a=j('2026-03-05','広告宣伝費','普通預金',3000,{debitParty:'F社',journalId:'77',importSource:'x',line:10}),b=j('2026-03-05','普通預金','広告宣伝費',3000,{creditParty:'F社',journalId:'77',importSource:'x',line:11});
 const x=P.facts(pl,{datasets:{current:[a,b]}},agree('PL','広告宣伝費','2026-02','2026-03'));assert.deepStrictEqual(x.reversals,[]);
});
test('照合の範囲外（coverage.available=false）でも、当月の仕訳があれば集計を示し「読み込まれていません」とは書かない',()=>{
 const res={financial:{comparisons:[],audit:{coverage:[{month:'2026-03',available:false}]}}};
 const x=P.facts(pl,{datasets:{current:rows}},res);assert.strictEqual(x.available,true);assert.strictEqual(x.partial,true);
 const h=P.html(x,esc);assert.doesNotMatch(h,/読み込まれていません/);assert.match(h,/読込範囲・照合の条件がそろっていません/);
});
