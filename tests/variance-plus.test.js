// v4.4b F03（第一段）：月次変動の根拠の補足（架空の資料だけを使う）
'use strict';
const test=require('node:test'),assert=require('assert'),path=require('path');
globalThis.ReviewVariance={findingHTML:()=> '<section>v4.3</section>'};
require(path.join(__dirname,'..','src','v44','variance-plus.js'));
const P=globalThis.ReviewVariancePlus,V=globalThis.ReviewVariance;
const esc=v=>String(v);
const j=(date,debit,credit,amount,extra={})=>({date,debit,credit,debitAmount:amount,creditAmount:amount,description:'',...extra});
const rows=[j('2026-03-08','広告宣伝費','普通預金',186000,{debitParty:'A社'}),j('2026-03-10','広告宣伝費','普通預金',4000),j('2026-03-20','普通預金','広告宣伝費',4000,{creditParty:'B社'}),
 j('2026-03-21','広告宣伝費','未払金',4000,{debitParty:'B社'}),j('2026-03-25','広告宣伝費','普通預金',-1000,{debitParty:'C社'}),j('2026-02-10','広告宣伝費','普通預金',9999,{debitParty:'A社'})];
const finding={monthlyCheck:true,account:'広告宣伝費',months:['2026-03'],title:'広告宣伝費の月次金額が前月から大きく変動'};

test('PL：当月の借方・貸方の合計、取引先が空欄の分（対象側だけ）、返金・取消の候補',()=>{
 const x=P.facts(finding,{datasets:{current:rows}},{financial:{comparisons:[{type:'PL',account:'広告宣伝費',month:'2026-03',status:'agree'}]}});
 assert.strictEqual(x.debit,186000+4000+4000-1000);assert.strictEqual(x.credit,4000);
 assert.deepStrictEqual(x.untagged,{amount:4000,count:1,total:186000+4000+4000+1000+4000});
 assert.deepStrictEqual(x.reversals,[{party:'B社',amount:4000,dates:['2026-03-21','2026-03-20']}]);
 assert.strictEqual(x.negatives.length,1);assert.strictEqual(x.reconcile,'agree');
 const h=P.html(x,esc);assert.doesNotMatch(h,/照合未確定/);assert.match(h,/仕訳の件数は販売数量ではありません/);
});
test('BS：月末残高の差と当月の取引額を別の行に。照合が一致でなければ「参考（照合未確定）」',()=>{
 const f={monthlyCheck:true,account:'売掛金',months:['2026-03'],title:'売掛金の月末残高が前月から大きく変動'};
 const x=P.facts(f,{datasets:{current:[j('2026-03-31','売掛金','売上高',500000,{debitParty:'A社'}),j('2026-03-15','普通預金','売掛金',200000,{creditParty:'A社'})]}},
  {financial:{bs:[{account:'売掛金',role:'asset',values:{'2026-02':100000,'2026-03':400000}}],comparisons:[{type:'BS',account:'売掛金',month:'2026-03',status:'pending'}]}});
 assert.deepStrictEqual(x.balance,{now:400000,before:100000,diff:300000});assert.strictEqual(x.debit,500000);assert.strictEqual(x.credit,200000);
 const h=P.html(x,esc);
 assert.match(h,/月末残高の差（帳票）<\/th><td>300,000円（前月末 100,000円 → 月末 400,000円）/);
 assert.match(h,/当月の借方合計（仕訳）<\/th><td>500,000円/);assert.match(h,/参考（照合未確定）/);assert.match(h,/混ぜて読まないでください/);
});
test('対象外の候補（変動でないもの）には足さない。findingHTML の後ろに足す',()=>{
 assert.strictEqual(P.facts({monthlyCheck:true,account:'X',months:['2026-03'],title:'別の候補'},{},{}),null);
 assert.match(V.findingHTML(finding,{datasets:{current:rows}},{financial:{comparisons:[]}}),/^<section>v4\.3<\/section><section class="v44-variance-plus">/);
});
