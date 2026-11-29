/* v4.6 段階1：明細の「登録案」を作る中身（freee には書かない）。画面・取得は別の部品。
 *
 * - 入力は freee API の応答そのまま（wallet_txns・deals・account_items・taxes・partners・items・sections・user_matchers）。
 * - freee の取引（deals）と明細（wallet_txns）には互いを指す ID がない。消込済み明細（status 2）と取引の支払行（payments）を
 *   「口座・日付・金額・入出金」で突き合わせ、ちょうど1対1に決まったものだけを学習に使う（決まらないものは数えるだけ）。
 * - 摘要を正規化した「キー」ごとに、科目・税区分・取引先・品目・部門の組み合わせを数え、高・中・低・人が決めるに分ける。
 * - 案の値は必ず事業所のマスタの ID。マスタにない・使わない設定の ID は案にしない（人が決める）。
 * - Claude が証憑から読んだ値は、案の値を作らない。照合とメモにだけ使う（金額・日付は明細が正）。
 */
(function(root,factory){const X=factory();if(typeof module==='object'&&module.exports)module.exports=X;else root.ReviewProposalCore=X;})(typeof self!=='undefined'?self:this,function(){
'use strict';

// ---------- 摘要のキー ----------
// 全角半角・大小をそろえ、空白・記号を落とし、日付・番号・金額（数字の並び）を落とす。カナは残す（銀行の摘要は半角カナが多い）
function descKey(s){
 let t=String(s??'').normalize('NFKC').toUpperCase();
 t=t.replace(/\d{2,4}[\/\-.年]\d{1,2}([\/\-.月]\d{1,2}日?)?/g,'').replace(/\d{1,2}月\d{1,2}日|\d{1,2}月分|\d{1,2}日分|\d{1,2}月|R\d{1,2}年|令和\d{1,2}年/g,'');   // 日付（年なし・和暦・「◯月分」も）
 t=t.replace(/[0-9０-９]+/g,'');                                      // 番号・金額
 t=t.replace(/[\s　・･.,，、。\-‐ー―_\/\\()（）\[\]［］「」『』*＊#＃:：;；'"’”`~!！?？@＠&＆+＋=＝|｜<>＜＞{}｛｝%％$＄¥￥円]/g,'');
 return t;
}
const nameKey=s=>String(s??'').normalize('NFKC').toUpperCase().replace(/株式会社|有限会社|合同会社|\(株\)|\(有\)|㈱|㈲|カブシキガイシャ|ｶ\)|\(ｶ|カ\)|\(カ/g,'').replace(/[\s　・･.,、。\-ー()（）]/g,'');

// ---------- 取引の「答え」（学習・比べる単位） ----------
// 明細1件に対する取引の中身。科目などは details の1行目でなく「1行だけの取引」のときだけ使う（複数行は分け方が案にならない）
function outcome(deal){
 const d=deal?.details||[];
 if(d.length!==1)return {sig:null,multi:d.length>1};
 const x=d[0],o={account_item_id:x.account_item_id??null,tax_code:x.tax_code??null,partner_id:(x.partner_id||deal.partner_id||null),item_id:x.item_id??null,section_id:x.section_id??null};
 return {sig:sigOf(o),fields:o,multi:false};
}
const sigOf=o=>[o.account_item_id,o.tax_code,o.partner_id||0,o.item_id||0,o.section_id||0].join('|');
const FIELDS=['account_item_id','tax_code','partner_id','item_id','section_id'];

// ---------- 明細と取引の突き合わせ ----------
const sideOf=t=>t==='income'?'income':'expense';
const linkKey=(type,id,date,amount,side)=>`${type}:${id}:${date}:${amount}:${side}`;
/** 消込済み明細（status 2）と取引の支払行を突き合わせる。返り値 {pairs:[{txn,deal}], stats:{txns, linked, ambiguous, none}} */
function linkHistory(walletTxns,deals){
 const pay=new Map();
 for(const deal of deals||[])for(const p of deal.payments||[]){
  if(!p||!p.from_walletable_type||p.from_walletable_type==='private_account_item')continue;
  const k=linkKey(p.from_walletable_type,p.from_walletable_id,p.date,p.amount,sideOf(deal.type));
  if(!pay.has(k))pay.set(k,[]);pay.get(k).push(deal);
 }
 const txnBy=new Map();
 const done=(walletTxns||[]).filter(t=>t&&t.status===2);
 for(const t of done){const k=linkKey(t.walletable_type,t.walletable_id,t.date,t.amount,t.entry_side);if(!txnBy.has(k))txnBy.set(k,[]);txnBy.get(k).push(t);}
 const pairs=[];let ambiguous=0,none=0;
 for(const [k,ts] of txnBy){
  const ds=pay.get(k)||[];
  if(ts.length===1&&ds.length===1)pairs.push({txn:ts[0],deal:ds[0]});
  else if(!ds.length)none+=ts.length;
  else ambiguous+=ts.length;
 }
 pairs.sort((a,b)=>a.txn.date<b.txn.date?-1:a.txn.date>b.txn.date?1:a.txn.id-b.txn.id);
 return {pairs,stats:{txns:done.length,linked:pairs.length,ambiguous,none}};
}

// ---------- 学習 ----------
const dayNum=d=>Math.round(Date.UTC(+d.slice(0,4),+d.slice(5,7)-1,+d.slice(8,10))/864e5);
const monthsBefore=(date,n)=>{const y=+date.slice(0,4),m=+date.slice(5,7)-n,dt=new Date(Date.UTC(y,m-1,+date.slice(8,10)));return dt.toISOString().slice(0,10);};
/** pairs から、キーごとの傾向と取引先ごとの傾向を作る。asOf（YYYY-MM-DD）より前の24か月だけ使う */
function learn(pairs,{asOf,months=24}={}){
 const from=asOf?monthsBefore(asOf,months):'0000-00-00';
 const byKey=new Map(),byPartner=new Map();
 const add=(map,k,p,o)=>{
  if(!map.has(k))map.set(k,{n:0,multi:0,outcomes:new Map()});const e=map.get(k);e.n++;
  if(!o.sig){if(o.multi)e.multi++;return;}
  if(!e.outcomes.has(o.sig))e.outcomes.set(o.sig,{fields:o.fields,dates:[]});e.outcomes.get(o.sig).dates.push(p.txn.date);
 };
 for(const p of pairs){
  if(asOf&&!(p.txn.date<asOf&&p.txn.date>=from))continue;
  const o=outcome(p.deal),k=p.txn.entry_side+':'+descKey(p.txn.description);
  add(byKey,k,p,o);
  const pid=o.fields?.partner_id;if(pid)add(byPartner,p.txn.entry_side+':'+pid,p,o);
 }
 return {byKey,byPartner,asOf:asOf||null};
}

// ---------- マスタ ----------
function masters(m={}){
 const idx=(list,key='id')=>new Map((list||[]).map(x=>[x[key],x]));
 return {account:idx(m.accountItems),tax:idx(m.taxes,'code'),partner:idx(m.partners),item:idx(m.items),section:idx(m.sections),partners:m.partners||[],accountItems:m.accountItems||[],taxes:m.taxes||[]};
}
const usable=x=>x&&x.available!==false;
// 案の値がすべて今のマスタで使えるか。使えない項目の名前を返す
function invalidFields(f,M){
 const bad=[];
 if(!usable(M.account.get(f.account_item_id)))bad.push('勘定科目');
 if(f.tax_code==null||!usable(M.tax.get(f.tax_code)))bad.push('税区分');
 if(f.partner_id&&!usable(M.partner.get(f.partner_id)))bad.push('取引先');
 if(f.item_id&&!usable(M.item.get(f.item_id)))bad.push('品目');
 if(f.section_id&&!usable(M.section.get(f.section_id)))bad.push('部門');
 return bad;
}
function names(f,M){
 if(!f)return null;
 return {account:M.account.get(f.account_item_id)?.name??null,tax:M.tax.get(f.tax_code)?.name_ja??M.tax.get(f.tax_code)?.name??null,
  partner:f.partner_id?M.partner.get(f.partner_id)?.name??null:null,item:f.item_id?M.item.get(f.item_id)?.name??null:null,section:f.section_id?M.section.get(f.section_id)?.name??null:null};
}

// ---------- 案にしないもの ----------
const HUMAN=[
 [/給与|給料|賞与|キユウヨ|キュウヨ|シヨウヨ|ショウヨ/,'給与・賞与'],   // 摘要は NFKC で全角カナにしてから見る
 [/借入|返済|ローン|ヘンサイ|ユウシ|融資|利息|リソク/,'借入・返済・利息'],
 [/(?<!口座|コウザ)(振替|フリカエ)/,'振替'],   // 「口座振替」（公共料金などの引落し）は振替ではないので除く
];
// 自動登録ルール（user_matchers）に当たるか。condition 0 部分一致／1 前方一致／2 後方一致／3 完全一致／4 指定なし
// act のうち「登録する・無視する」（freee が自動で処理する）もの。ほかは「推測する」（参考に付けるだけ）
const AUTO_ACTS=new Set([1,3,4,7,9,12]);
function ruleFor(txn,rules,walletName){
 const d=String(txn.description??'').normalize('NFKC');
 const hits=(rules||[]).filter(r=>r&&r.active!==false&&r.active!=='inactive').filter(r=>{
  if(r.entry_side_str&&r.entry_side_str!==txn.entry_side)return false;
  if(r.walletable&&walletName&&r.walletable!==walletName)return false;
  if(r.min_amount!=null&&txn.amount<r.min_amount)return false;
  if(r.max_amount!=null&&txn.amount>r.max_amount)return false;
  const s=String(r.description??'').normalize('NFKC');
  switch(r.condition){case 0:return !!s&&d.includes(s);case 1:return !!s&&d.startsWith(s);case 2:return !!s&&d.endsWith(s);case 3:return d===s;case 4:return true;default:return false;}
 });
 // 自動で処理するルールを先に。同じ種類の中は優先度（priority）の大きい順。どれが勝つかは freee の判断なので、案では「ルールに任せる」にとどめる
 hits.sort((a,b)=>(AUTO_ACTS.has(b.act)-AUTO_ACTS.has(a.act))||((b.priority??0)-(a.priority??0)));
 return hits[0]||null;
}
// 同じ金額・逆向きの明細が、別の口座に3日以内にある（口座間の振替・カードの引落しらしい）
function transferPeer(txn,all){
 const d=dayNum(txn.date);
 return (all||[]).find(t=>t!==txn&&t.amount===txn.amount&&t.entry_side!==txn.entry_side&&!(t.walletable_type===txn.walletable_type&&t.walletable_id===txn.walletable_id)&&Math.abs(dayNum(t.date)-d)<=3)||null;
}

// ---------- 未決済の取引（売掛・買掛）と、源泉徴収らしい入金 ----------
function unsettledFor(txn,deals){
 const d0=dayNum(txn.date),type=txn.entry_side==='income'?'income':'expense';
 return (deals||[]).filter(d=>d&&d.status==='unsettled'&&d.type===type&&d.due_amount===txn.amount&&d.issue_date&&d.issue_date<=txn.date&&d0-dayNum(d.issue_date)<=120);
}
// 入金額 n が「x − x×10.21%（1円未満切捨て）」になる、1,000円単位の x があれば x を返す（100万円以下の報酬）
function withholdingLike(n){
 for(let x=Math.ceil(n/1000)*1000;x<=Math.ceil(n/0.8979/1000)*1000+1000&&x<=1000000;x+=1000){if(x-Math.floor(x*0.1021)===n)return x;}
 return 0;
}
// ---------- 当てはめ ----------
/**
 * 未処理の明細（status 1）ごとに登録案を作る。
 * input: {walletTxns, deals, accountItems, taxes, partners, items, sections, userMatchers, walletables}
 * opt: {asOf（学習の基準日。省略時は各明細の日付）, model（learn の結果を渡すとそれを使う）, minCount:3, recentMonths:12}
 * 返り値: [{txn, key, level:'high'|'mid'|'low'|'human', reasons:[...], fields, names, spread:[{fields,names,count}], rule}]
 */
function propose(input,opt={}){
 const M=masters(input),minCount=opt.minCount??3,recent=opt.recentMonths??12;
 const wname=new Map((input.walletables||[]).map(w=>[w.type+':'+w.id,w.name]));
 const model=opt.model||learn(linkHistory(input.walletTxns,input.deals).pairs,{asOf:opt.asOf});
 const all=input.walletTxns||[],out=[];
 for(const txn of all){
  if(!txn||(txn.status!==1&&txn.status!==4))continue;
  const r={txn,key:txn.entry_side+':'+descKey(txn.description),level:'human',reasons:[],fields:null,names:null,spread:[],rule:null};out.push(r);
  if(txn.status===4){r.reasons.push('一部だけ取引が登録されている明細（消込中）');continue;}
  const rule=ruleFor(txn,input.userMatchers,wname.get(txn.walletable_type+':'+txn.walletable_id));
  if(rule){r.rule={id:rule.id,act:rule.act,description:rule.description??'',account:rule.account_item_name??null,partner:rule.partner_name??null};
   if(AUTO_ACTS.has(rule.act)){r.reasons.push('freee の自動登録ルールの対象（ルールに任せる）');continue;}}
  const hit=HUMAN.find(([re])=>re.test(String(txn.description??'').normalize('NFKC')));
  if(hit){r.reasons.push(hit[1]+'は案にしない');continue;}
  const peer=transferPeer(txn,all);
  if(peer){r.reasons.push(`振替らしい（${peer.date} に別の口座で同じ金額の${peer.entry_side==='income'?'入金':'出金'}）`);continue;}
  // 未決済の取引（売掛金・買掛金など）の入金・支払らしい：残額が同じ未決済の取引が、120日以内に1件だけ
  const open=unsettledFor(txn,input.deals);
  if(open.length===1){const d=open[0];r.kind='R';r.level='mid';r.target={deal_id:d.id,issue_date:d.issue_date,due_date:d.due_date??null,amount:d.amount,due_amount:d.due_amount,partner:d.partner_id?M.partner.get(d.partner_id)?.name??null:null,ref_number:d.ref_number??null};
   r.reasons.push(`${txn.entry_side==='income'?'入金':'支払'}：未決済の取引（${d.issue_date}・残り ${d.due_amount.toLocaleString('ja-JP')}円${r.target.partner?'・'+r.target.partner:''}）と消し込む案`);continue;}
  if(open.length>1){r.reasons.push(`残額が同じ未決済の取引が ${open.length}件あります（どれと消し込むか人が決める）`);continue;}
  // 源泉徴収後の入金らしい（税込の額から 10.21% を引いた額に近い）
  if(txn.entry_side==='income'&&withholdingLike(txn.amount))r.notes=[`源泉徴収後の入金かもしれません（${withholdingLike(txn.amount).toLocaleString('ja-JP')}円から10.21%を引いた額）。売上と源泉所得税を分けて登録するか確かめてください`];
  const hist=model.byKey.get(r.key);
  const since=monthsBefore(opt.asOf||txn.date,recent);
  if(hist&&hist.outcomes.size){
   const ranked=[...hist.outcomes.values()].map(o=>({fields:o.fields,count:o.dates.length,recent:o.dates.filter(d=>d>=since).length,last:o.dates.reduce((a,b)=>a>b?a:b)}))
    .sort((a,b)=>b.recent-a.recent||b.count-a.count||(a.last<b.last?1:-1));
   r.spread=ranked.map(x=>({fields:x.fields,names:names(x.fields,M),count:x.count,recent:x.recent,last:x.last}));
   const top=ranked[0],recentTotal=ranked.reduce((s,x)=>s+x.recent,0);
   r.fields=top.fields;r.names=names(top.fields,M);
   if(ranked.length===1&&top.recent>=minCount&&!hist.multi){r.level='high';r.reasons.push(`同じ摘要で直近${recent}か月に${top.recent}回、すべて同じ登録`);}
   else{r.level='mid';r.reasons.push(ranked.length>1?`同じ摘要の登録が${ranked.length}通りに分かれている（多い方を案にした）`:`同じ摘要の登録が直近${recent}か月で${recentTotal}回（${minCount}回未満）`);if(hist.multi)r.reasons.push(`同じ摘要で複数行に分けた取引が${hist.multi}件ある`);}
  }else{
   // 履歴なし：摘要に取引先名（またはショートカット）が含まれていれば、その取引先の過去の登録を「低」で
   const d=nameKey(txn.description);
   const ps=d?M.partners.filter(p=>usable(p)&&[p.name,p.shortcut1,p.shortcut2,p.name_kana].some(n=>{const k=nameKey(n);return k.length>=2&&d.includes(k);})):[];
   const ph=ps.length===1?model.byPartner.get(txn.entry_side+':'+ps[0].id):null;
   if(ph&&ph.outcomes.size){
    const top=[...ph.outcomes.values()].sort((a,b)=>b.dates.length-a.dates.length)[0];
    r.fields=top.fields;r.names=names(top.fields,M);r.level='low';r.reasons.push(`この摘要の履歴はない。摘要に取引先「${ps[0].name}」があり、その取引先の過去の登録を案にした`);
   }else{
    r.reasons.push(txn.entry_side==='income'?'初めての種類の収入（履歴なし）':'この摘要の履歴がない');
    if(hist&&hist.multi)r.reasons.push(`同じ摘要で複数行に分けた取引が${hist.multi}件ある`);
   }
  }
  if(r.fields){const bad=invalidFields(r.fields,M);if(bad.length){r.level='human';r.reasons.push(`案の${bad.join('・')}が今のマスタにない（使わない設定を含む）`);}}
 }
 return out;
}

// ---------- 証憑の情報で確かめる（Claude の読み取り値は案の値を変えない） ----------
/**
 * proposals に、合う証憑（Claude が読んだ facts）を1対1で付け、気づいた点を notes に足す。
 * docs: [{id,name,facts:{date,total,counterparty,registration_no,tax_lines,suggested_account}}]
 * similar: 名前の近さ（evidence-core の similar を渡す。なければ包含だけ）
 */
function attachEvidence(proposals,docs,{similar,window:win=45}={}){
 const sim=similar||((a,b)=>{const x=nameKey(a),y=nameKey(b);if(!x||!y)return null;return x.includes(y)||y.includes(x);});
 const cand=[];
 proposals.forEach((p,i)=>(docs||[]).forEach((d,j)=>{const f=d.facts||{};if(!Number.isFinite(f.total)||f.total!==p.txn.amount||!f.date)return;
  const gap=Math.abs(dayNum(p.txn.date)-dayNum(f.date));if(gap>win)return;
  // 取引先：明細の摘要（銀行の表記）か、案の取引先名のどちらかと近ければ「合う」。どちらとも違う証憑は付けない（誤付けを防ぐ）
  const sd=sim(f.counterparty,p.txn.description),sp=p.names?.partner?sim(f.counterparty,p.names.partner):null,s=sd===true||sp===true?true:sd===false&&sp!==null?false:sp===false?false:null;
  if(s===false)return;
  if(s===null&&gap>7)return;   // 取引先が確かめられないものは、日付が近いときだけ
  cand.push({i,j,score:gap*10+(s===true?0:20),unsure:s!==true});}));
 cand.sort((a,b)=>a.score-b.score);
 const usedP=new Set(),usedD=new Set();
 for(const c of cand){if(usedP.has(c.i)||usedD.has(c.j))continue;usedP.add(c.i);usedD.add(c.j);
  const p=proposals[c.i],d=docs[c.j],f=d.facts;p.evidence={id:d.id,name:d.name};p.notes=p.notes||[];
  if(c.unsure)p.notes.push('証憑の取引先が明細と合うか確かめられません。画像を見て確かめてください');
  if(!f.registration_no)p.notes.push('証憑に登録番号が見当たらない（適格請求書でなければ80%控除などの税区分を検討）');
  const rates=new Set((f.tax_lines||[]).map(t=>t.rate).filter(r=>r===8||r===10));
  if(rates.size>1){p.notes.push('証憑に8%と10%が混在（1行の案では分けられないので人が決める）');p.level='human';}
  if(f.suggested_account&&p.names?.account&&String(f.suggested_account).normalize('NFKC')!==String(p.names.account).normalize('NFKC'))p.notes.push(`証憑の内容からの科目の参考：Claude は「${f.suggested_account}」と見た（案は「${p.names.account}」）`);
 }
 return proposals;
}

// ---------- 精度を測る（過去の月を答えとして隠す） ----------
/**
 * 消込済み明細と取引の 1対1 の組を使い、各月 M について「M より前の24か月」で学んで M の明細に案を出し、実際の取引と比べる。
 * 返り値 {months:[...], byLevel:{high:{n,correct},mid:…,low:…,human:{n}}, link:{txns,linked,ambiguous,none}}
 * correct：勘定科目・税区分・取引先・品目・部門がすべて実際と同じ（人が直さずに済んだ）
 */
function backtest(input,{from,to,minCount,recentMonths}={}){
 const L=linkHistory(input.walletTxns,input.deals),byLevel={high:{n:0,correct:0},mid:{n:0,correct:0},low:{n:0,correct:0},human:{n:0}};
 const months=[...new Set(L.pairs.map(p=>p.txn.date.slice(0,7)))].sort().filter(m=>(!from||m>=from)&&(!to||m<=to));
 for(const m of months){
  // 月末にその月の未処理をまとめて案にする使い方を想定：学習はその月より前だけ。振替らしさの判定には同じ月の明細も使う（月末には見えているため）
  const asOf=m+'-01',model=learn(L.pairs,{asOf});
  const target=L.pairs.filter(p=>p.txn.date.slice(0,7)===m);
  const asOpen=target.map(p=>({...p.txn,status:1}));
  const others=(input.walletTxns||[]).filter(t=>t.date<asOf);
  const res=propose({...input,walletTxns:[...others.map(t=>({...t,status:t.status===1?0:t.status})),...asOpen]},{asOf,model,minCount,recentMonths});
  const byId=new Map(res.map(r=>[r.txn.id,r]));
  for(const p of target){
   const r=byId.get(p.txn.id),o=outcome(p.deal);if(!r)continue;
   const b=byLevel[r.level];b.n++;
   if(r.level!=='human'&&o.sig&&r.fields&&sigOf(r.fields)===o.sig)b.correct++;
  }
 }
 for(const k of ['high','mid','low'])byLevel[k].rate=byLevel[k].n?byLevel[k].correct/byLevel[k].n:null;
 return {months,byLevel,link:L.stats};
}

return {descKey,linkHistory,learn,unsettledFor,withholdingLike,propose,attachEvidence,backtest,outcome,ruleFor,AUTO_ACTS,FIELDS};
});
