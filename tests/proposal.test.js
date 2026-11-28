// v4.6 段階1：明細の登録案（freee には書かない）。架空データだけを使う
'use strict';
const test=require('node:test'),assert=require('assert'),path=require('path');
const P=require(path.join(__dirname,'..','src','v46','proposal-core.js'));
const E=require(path.join(__dirname,'..','src','v45','evidence-core.js'));

// 架空の事業所：口座 1（銀行）・2（カード）
const BANK={walletable_type:'bank_account',walletable_id:1},CARD={walletable_type:'credit_card',walletable_id:2};
const M={
 walletables:[{type:'bank_account',id:1,name:'架空銀行 普通'},{type:'credit_card',id:2,name:'架空カード'}],
 accountItems:[{id:10,name:'通信費'},{id:11,name:'地代家賃'},{id:12,name:'消耗品費'},{id:13,name:'売上高'},{id:14,name:'旅費交通費'},{id:99,name:'使わない科目',available:false}],
 taxes:[{code:136,name_ja:'課対仕入10%'},{code:137,name_ja:'課対仕入（控80）10%'},{code:21,name_ja:'対象外'},{code:129,name_ja:'課税売上10%'}],
 partners:[{id:100,name:'架空通信株式会社',shortcut1:'ｶｸｳﾂｳｼﾝ'},{id:101,name:'架空不動産'},{id:102,name:'架空商店'}],
 items:[],sections:[],userMatchers:[],
};
let tid=1,did=1;
const txn=(w,date,amount,desc,side='expense',status=2)=>({id:tid++,company_id:1,...w,date,amount,description:desc,entry_side:side,status,due_amount:status===1?amount:0});
const deal=(w,date,amount,line,{type='expense',partner_id=null,lines}={})=>({id:did++,company_id:1,issue_date:date,type,partner_id,amount,
 details:lines||[{account_item_id:line[0],tax_code:line[1],partner_id:line[2]??partner_id,item_id:null,section_id:null,amount}],
 payments:[{date,from_walletable_type:w.walletable_type,from_walletable_id:w.walletable_id,amount}]});
function both(list,w,date,amount,desc,line,o={}){list.t.push(txn(w,date,amount,desc,o.type||'expense'));list.d.push(deal(w,date,amount,line,o));}

function history(){
 const L={t:[],d:[]};
 for(let m=1;m<=12;m++){const mm=String(m).padStart(2,'0');
  both(L,BANK,`2026-${mm}-05`,5500,`ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ ${mm}ｶﾞﾂﾌﾞﾝ`,[10,136,100]);        // 毎月同じ → 高
  both(L,BANK,`2026-${mm}-27`,110000,'ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ',[11,136,101]);                      // 毎月同じ → 高
 }
 // 割れている：同じ摘要で消耗品費と旅費交通費
 both(L,CARD,'2026-03-10',1200,'ｶｸｳｼｮｳﾃﾝ',[12,136,102]);both(L,CARD,'2026-05-10',800,'ｶｸｳｼｮｳﾃﾝ',[12,136,102]);both(L,CARD,'2026-07-10',600,'ｶｸｳｼｮｳﾃﾝ',[14,136,102]);
 // 突き合わせが一意でない（同じ口座・日付・金額の明細が2件）
 L.t.push(txn(BANK,'2026-06-15',3000,'ｶｸｳA'),txn(BANK,'2026-06-15',3000,'ｶｸｳB'));L.d.push(deal(BANK,'2026-06-15',3000,[12,136]),deal(BANK,'2026-06-15',3000,[12,136]));
 return L;
}

test('摘要のキー：全角半角・空白・日付・番号・金額をそろえる',()=>{
 assert.strictEqual(P.descKey('ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ 01ｶﾞﾂﾌﾞﾝ'),P.descKey('ﾂｳｼﾝﾘﾖｳ　ｶｸｳﾂｳｼﾝ　12ｶﾞﾂﾌﾞﾝ'));
 assert.strictEqual(P.descKey('ＡＢＣ商事 2026/11/05 No.123'),P.descKey('abc商事 2026-10-01 NO.9'));
 assert.notStrictEqual(P.descKey('ｶｸｳA'),P.descKey('ｶｸｳB'));
});

test('突き合わせ：口座・日付・金額・入出金が1対1のものだけ組にし、一意でないものは数えるだけ',()=>{
 const L=history(),r=P.linkHistory(L.t,L.d);
 assert.strictEqual(r.stats.txns,29);assert.strictEqual(r.stats.linked,27);assert.strictEqual(r.stats.ambiguous,2);assert.strictEqual(r.stats.none,0);
 // 入出金が逆なら組にしない
 const t=[txn(BANK,'2026-01-01',100,'x','income')],d=[deal(BANK,'2026-01-01',100,[13,129])];
 assert.strictEqual(P.linkHistory(t,d).stats.linked,0);
});

test('案：毎月同じ登録は「高」、割れていれば多い方を「中」、マスタの名前を付ける',()=>{
 const L=history();
 const open=[txn(BANK,'2026-12-20',5500,'ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ 13ｶﾞﾂﾌﾞﾝ','expense',1),txn(CARD,'2026-12-21',990,'ｶｸｳｼｮｳﾃﾝ','expense',1)];
 const r=P.propose({...M,walletTxns:[...L.t,...open],deals:L.d});
 assert.strictEqual(r.length,2);
 const [a,b]=r;
 assert.strictEqual(a.level,'high');assert.deepStrictEqual(a.names,{account:'通信費',tax:'課対仕入10%',partner:'架空通信株式会社',item:null,section:null});
 assert.strictEqual(b.level,'mid');assert.strictEqual(b.names.account,'消耗品費');assert.strictEqual(b.spread.length,2);assert.match(b.reasons[0],/2通りに分かれている/);
});

test('案にしない：給与・借入返済・振替らしいもの・一部消込・自動登録ルールの対象・初めての収入',()=>{
 const L=history();
 const open=[
  txn(BANK,'2026-12-25',300000,'ｷﾕｳﾖ ｶｸｳ','expense',1),
  txn(BANK,'2026-12-26',50000,'ｶｸｳｷﾞﾝｺｳ ﾍﾝｻｲ','expense',1),
  txn(BANK,'2026-12-10',45000,'ｶｸｳｶｰﾄﾞ','expense',1),txn(CARD,'2026-12-10',45000,'ｺﾞﾆﾕｳｷﾝ','income',1),
  {...txn(BANK,'2026-12-11',8000,'ﾌﾞﾌﾞﾝ','expense',4),due_amount:3000},
  txn(BANK,'2026-12-12',2200,'ｱﾏｿﾞﾝ ﾙｰﾙ','expense',1),
  txn(BANK,'2026-12-13',77000,'ｶｸｳｺｷｬｸ ﾌﾘｺﾐ','income',1),
 ];
 const rules=[{id:1,active:true,condition:0,description:'ｱﾏｿﾞﾝ',entry_side_str:'expense',act:1,account_item_name:'消耗品費'}];
 const r=P.propose({...M,userMatchers:rules,walletTxns:[...L.t,...open],deals:L.d});
 const why=r.map(x=>[x.level,x.reasons[0]]);
 assert.ok(why.every(([l])=>l==='human'),JSON.stringify(why));
 assert.match(why[0][1],/給与/);assert.match(why[1][1],/借入/);assert.match(why[2][1],/振替らしい/);assert.match(why[3][1],/振替らしい/);
 assert.match(why[4][1],/消込中/);assert.match(why[5][1],/自動登録ルール/);assert.match(why[6][1],/初めての種類の収入/);
 assert.strictEqual(r[5].rule.id,1);
});

test('「推測する」ルール（act 0）は参考に付けるだけで、案は履歴から作る',()=>{
 const L=history(),open=[txn(BANK,'2026-12-20',5500,'ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ 12ｶﾞﾂﾌﾞﾝ','expense',1)];
 const r=P.propose({...M,userMatchers:[{id:7,condition:1,description:'ﾂｳｼﾝ',act:0,account_item_name:'通信費'}],walletTxns:[...L.t,...open],deals:L.d});
 assert.strictEqual(r[0].level,'high');assert.strictEqual(r[0].rule.id,7);
});

test('履歴がなくても、摘要に取引先名があればその取引先の過去の登録を「低」で',()=>{
 const L=history(),open=[txn(BANK,'2026-12-20',9900,'ｶｸｳﾂｳｼﾝ ｵﾌﾟｼｮﾝ','expense',1)];
 const r=P.propose({...M,walletTxns:[...L.t,...open],deals:L.d});
 assert.strictEqual(r[0].level,'low');assert.strictEqual(r[0].names.account,'通信費');assert.match(r[0].reasons[0],/架空通信株式会社/);
});

test('案の科目・税区分が今のマスタにない（使わない設定）なら「人が決める」',()=>{
 const L={t:[],d:[]};for(let m=1;m<=4;m++)both(L,BANK,`2026-0${m}-03`,1000,'ｶｸｳｻｰﾋﾞｽ',[99,136]);
 const r=P.propose({...M,walletTxns:[...L.t,txn(BANK,'2026-05-03',1000,'ｶｸｳｻｰﾋﾞｽ','expense',1)],deals:L.d});
 assert.strictEqual(r[0].level,'human');assert.match(r[0].reasons.at(-1),/勘定科目が今のマスタにない/);
});

test('複数行に分けた取引は案の値にしない',()=>{
 const L={t:[],d:[]};for(let m=1;m<=4;m++)both(L,BANK,`2026-0${m}-03`,1000,'ｶｸｳﾌｸｺﾞｳ',null,{lines:[{account_item_id:10,tax_code:136,amount:600},{account_item_id:12,tax_code:136,amount:400}]});
 const r=P.propose({...M,walletTxns:[...L.t,txn(BANK,'2026-05-03',1000,'ｶｸｳﾌｸｺﾞｳ','expense',1)],deals:L.d});
 assert.strictEqual(r[0].level,'human');assert.ok(r[0].reasons.some(x=>/複数行/.test(x)));
});

test('証憑：金額・日付・取引先で1対1に付け、Claude の読み取りは案の値を変えずにメモだけ足す',()=>{
 const L=history(),open=[txn(BANK,'2026-12-20',5500,'ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ 12ｶﾞﾂﾌﾞﾝ','expense',1),txn(CARD,'2026-12-21',990,'ｶｸｳｼｮｳﾃﾝ','expense',1)];
 const r=P.propose({...M,walletTxns:[...L.t,...open],deals:L.d});
 const docs=[{id:'d1',name:'a.pdf',facts:{date:'2026-12-18',total:5500,counterparty:'架空通信株式会社',registration_no:'T1234567890123',tax_lines:[{rate:10,amount:5500}],suggested_account:'通信費'}},
  {id:'d2',name:'b.jpg',facts:{date:'2026-12-21',total:990,counterparty:'架空商店',registration_no:null,tax_lines:[{rate:8,amount:540},{rate:10,amount:450}],suggested_account:'会議費'}},
  {id:'d3',name:'c.jpg',facts:{date:'2026-12-21',total:12345,counterparty:'別の店'}}];
 P.attachEvidence(r,docs,{similar:E.similar});
 assert.strictEqual(r[0].evidence.id,'d1');assert.strictEqual(r[0].level,'high');assert.deepStrictEqual(r[0].notes,[]);assert.strictEqual(r[0].names.account,'通信費');
 assert.strictEqual(r[1].evidence.id,'d2');assert.strictEqual(r[1].level,'human');assert.strictEqual(r[1].names.account,'消耗品費');
 assert.ok(r[1].notes.some(x=>/登録番号/.test(x))&&r[1].notes.some(x=>/混在/.test(x))&&r[1].notes.some(x=>/会議費/.test(x)));
});

test('精度：過去の月を隠して当て、高・中・低ごとに人が直さずに済んだ割合を出す',()=>{
 const L=history(),b=P.backtest({...M,walletTxns:L.t,deals:L.d},{from:'2026-05',to:'2026-12'});
 assert.deepStrictEqual(b.months,['2026-05','2026-06','2026-07','2026-08','2026-09','2026-10','2026-11','2026-12']);
 // 5月以降：通信費・家賃は4か月目から「高」で全部当たる。カードの店は7月に割れて外れる
 assert.strictEqual(b.byLevel.high.n,16);assert.strictEqual(b.byLevel.high.correct,16);assert.strictEqual(b.byLevel.high.rate,1);
 assert.strictEqual(b.byLevel.mid.n,2);assert.strictEqual(b.byLevel.mid.correct,1);
 assert.strictEqual(b.link.linked,27);
});

test('「口座振替」（引落し）は振替として外さない',()=>{
 const L={t:[],d:[]};for(let m=1;m<=4;m++)both(L,BANK,`2026-0${m}-26`,8800,'ｺｳｻﾞﾌﾘｶｴ ｶｸｳﾃﾞﾝﾘﾖｸ',[10,136]);
 const r=P.propose({...M,walletTxns:[...L.t,txn(BANK,'2026-05-26',9100,'ｺｳｻﾞﾌﾘｶｴ ｶｸｳﾃﾞﾝﾘﾖｸ','expense',1)],deals:L.d});
 assert.strictEqual(r[0].level,'high');
 const r2=P.propose({...M,walletTxns:[txn(BANK,'2026-05-26',9100,'ﾌﾘｶｴ ｶｸｳﾁﾖｷﾝ','expense',1)],deals:[]});
 assert.match(r2[0].reasons[0],/振替は案にしない/);
});

test('摘要のキー：年なしの日付・和暦・「◯月分」もそろえる',()=>{
 assert.strictEqual(P.descKey('架空電力 11月5日 ご利用分'),P.descKey('架空電力 12月20日 ご利用分'));
 assert.strictEqual(P.descKey('架空保険 令和8年11月分'),P.descKey('架空保険 令和8年12月分'));
 assert.strictEqual(P.descKey('ｶｸｳﾘｰｽ 20261105'),P.descKey('ｶｸｳﾘｰｽ 20261205'));
});

test('自動登録ルール：条件（前方・後方・完全一致・指定なし）、口座名、金額の範囲、無効、推測と登録の別',()=>{
 const t=(desc,amount=1000,w=BANK)=>txn(w,'2026-12-01',amount,desc,'expense',1);
 const R=(o)=>({id:o.id||1,active:true,entry_side_str:'expense',act:1,...o});
 assert.ok(P.ruleFor(t('ｶｸｳABC'),[R({condition:1,description:'ｶｸｳ'})]));
 assert.equal(P.ruleFor(t('Xｶｸｳ'),[R({condition:1,description:'ｶｸｳ'})]),null);
 assert.ok(P.ruleFor(t('Xｶｸｳ'),[R({condition:2,description:'ｶｸｳ'})]));
 assert.equal(P.ruleFor(t('ｶｸｳX'),[R({condition:3,description:'ｶｸｳ'})]),null);
 assert.ok(P.ruleFor(t('なんでも'),[R({condition:4,description:''})]));
 assert.equal(P.ruleFor(t('ｶｸｳ',999),[R({condition:0,description:'ｶｸｳ',min_amount:1000})]),null);
 assert.ok(P.ruleFor(t('ｶｸｳ',1000),[R({condition:0,description:'ｶｸｳ',min_amount:1000,max_amount:1000})]));
 assert.equal(P.ruleFor(t('ｶｸｳ'),[R({condition:0,description:'ｶｸｳ',walletable:'架空カード'})],'架空銀行 普通'),null);
 assert.equal(P.ruleFor(t('ｶｸｳ'),[R({condition:0,description:'ｶｸｳ',active:false})]),null);
 // 「推測する」と「登録する」が両方当たるなら、登録する方（自動で処理される）を返す
 assert.strictEqual(P.ruleFor(t('ｶｸｳ'),[R({id:1,condition:0,description:'ｶｸｳ',act:0}),R({id:2,condition:0,description:'ｶｸｳ',act:1})]).id,2);
 // 推測だけ（act 0・2・10 など）なら案は外さない
 const L=history(),r=P.propose({...M,userMatchers:[R({condition:0,description:'ｶｸｳﾂｳｼﾝ',act:10})],walletTxns:[...L.t,txn(BANK,'2026-12-20',5500,'ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ 12ｶﾞﾂﾌﾞﾝ','expense',1)],deals:L.d});
 assert.strictEqual(r[0].level,'high');assert.strictEqual(r[0].rule.act,10);
});

test('証憑：金額と日付が合っても、取引先が案の取引先と違えば付けない。取引先が確かめられないものは日付が近いときだけ付けて注意を出す',()=>{
 const L=history(),open=[txn(BANK,'2026-12-20',5500,'ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ 12ｶﾞﾂﾌﾞﾝ','expense',1),txn(BANK,'2026-12-21',7700,'ﾌﾘｺﾐ ABC','expense',1)];
 const r=P.propose({...M,walletTxns:[...L.t,...open],deals:L.d});
 P.attachEvidence(r,[{id:'x',name:'x.pdf',facts:{date:'2026-12-19',total:5500,counterparty:'まったく別の会社'}},
  {id:'y',name:'y.pdf',facts:{date:'2026-12-01',total:7700,counterparty:'山田商店'}},{id:'z',name:'z.pdf',facts:{date:'2026-12-20',total:7700,counterparty:'山田商店'}}],{similar:E.similar});
 assert.strictEqual(r[0].evidence,undefined,'取引先が違う');
 assert.strictEqual(r[1].evidence.id,'z');assert.ok(r[1].notes.some(n=>/確かめられません/.test(n)));
});
