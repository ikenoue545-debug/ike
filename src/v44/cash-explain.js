/* v4.4b F04（第一段）：利益と現預金の差を、月ごとに文で説明する（参考資金増減分析の「初心者への説明」）。
 *
 * 数字は v4.3 の参考資金増減（ReviewTreasury。result.financial.treasury）が計算したものだけを使う。ここで新しい数字は作らない。
 *   - 利益（profit）・期首と月末の現預金（openingCash／closingCash）・運転資金の科目ごとの増減（lines の working-capital）・事業主資金（financing の事業主資金）
 *   - v4.3 が「保留」にした区分（非資金・投資・財務・未解明差額）は数字を出さず、「参考（条件未確定）」として理由を示す
 * 見出しは「参考資金増減分析（正式なキャッシュ・フロー計算書ではありません）」。
 */
(function(root){
'use strict';
const fin=v=>typeof v==='number'&&Number.isFinite(v);
const yen=v=>Math.abs(Math.round(v)).toLocaleString('ja-JP')+'円';
const label=m=>Number(m.slice(0,4))+'年'+Number(m.slice(5,7))+'月';
// 運転資金の科目の残高の増減を、現預金への向きと平易な言葉で。残高の差なので、実際の入出金とは限らない（相殺・振替もある）ため、意味は「例」にとどめる
function wcText(l){
 const a=l.account||l.label||'',asset=l.role==='asset';
 const card=/カード|クレジット|セゾン|アメックス|AMEX|JCB|VISA/i.test(a);
 const up=l.amount<0===asset;   // 残高が増えたか（資産は現預金と逆、負債は同じ向き）
 let ex;
 if(asset)ex=/^売掛|^未収/.test(a)?(up?'例：まだ入金されていない売上':'例：売上代金の回収'):'';
 else if(card)ex=up?'例：カードで払い、まだ引き落とされていない分':'例：カード代金の引落し';
 else if(/^預り金/.test(a))ex=up?'例：源泉税・社会保険料などの預かり。後で納める':'例：預かった源泉税などの納付';
 else if(/^買掛金/.test(a))ex=up?'例：まだ支払っていない仕入':'例：仕入代金の支払い';
 else if(/^未払(消費税|法人税|事業税|住民税|所得税)/.test(a))ex=up?'例：まだ納めていない税金':'例：税金の納付';
 else if(/^前受/.test(a))ex=up?'例：先に受け取った代金':'例：前受けの売上への振替';
 else ex=up?'例：まだ支払っていない費用':'例：支払い';
 return `${a}の残高の${up?'増加':'減少'}${ex?'（'+ex+'。相殺・振替のこともあります）':''}`;
}
const yenSigned=v=>(v<0?'−':'')+yen(v);
const norm=s=>String(s??'').normalize('NFKC').replace(/\s/g,'');
function explain(m,{type}={}){
 if(!m||!m.month)return null;
 const out={month:m.month,status:m.status,headline:'',decreases:[],increases:[],owner:'',pending:[],residual:null};
 const hasCash=fin(m.openingCash)&&fin(m.closingCash),change=fin(m.cashChange)?m.cashChange:hasCash?m.closingCash-m.openingCash:null;
 const balances=hasCash?`（${yenSigned(m.openingCash)}→${yenSigned(m.closingCash)}）`:'';
 if(fin(m.profit)&&fin(change)){
  // 利益と現預金が同じ向きなら「出ていて」、逆なら「出ていますが」
  const same=(m.profit>=0)===(change>=0)&&change!==0;
  out.headline=`${label(m.month)}は${m.profit>=0?'利益が':'損失が'}${yen(m.profit)}${same?'出ていて':'出ていますが'}、現預金は${change===0?'増減していません':yen(change)+(change>0?'増えました':'減りました')}${balances}。`;
 }
 else if(fin(change))out.headline=`${label(m.month)}の現預金は${change===0?'増減していません':yen(change)+(change>0?'増えました':'減りました')}${balances}。利益は計算できていません。`;
 else out.headline=`${label(m.month)}の現預金の増減は、月末・前月末の残高がそろわないため計算できていません。`;
 const items=[],seen=new Set();let owner=0,ownerLines=0;
 for(const l of m.lines||[]){
  if(!fin(l.amount)||l.amount===0||l.status==='pending')continue;
  if(l.kind==='working-capital'){
   if(!['asset','liability'].includes(l.role))continue;            // 向きが決まらない行は使わない
   const k=norm(l.account||l.label);if(seen.has(k))continue;seen.add(k);   // 表記の揺れで同じ科目が2行あっても1回だけ
   items.push({amount:l.amount,text:wcText(l)});
  }
  else if(type==='individual'&&l.kind==='financing'&&/事業主/.test(l.label||'')){owner+=l.amount;ownerLines++;}   // 個人だけ。純額で
 }
 if(owner)items.push({amount:owner,text:'事業主との資金移動（純額。事業主貸・事業主借を含む仕訳の現預金の動き）'});
 if(ownerLines)out.owner='事業主貸（事業のお金を事業主が使った・引き出した分）は経費ではなく、事業主借（事業主が事業に入れたお金）は売上ではありません。';
 items.sort((a,b)=>Math.abs(b.amount)-Math.abs(a.amount));
 out.decreases=items.filter(i=>i.amount<0).map(i=>`${i.text} ${yen(i.amount)}`);
 out.increases=items.filter(i=>i.amount>0).map(i=>`${i.text} ${yen(i.amount)}`);
 if(m.status!=='reference')out.pending=[...new Set(m.reasons||[])];
 out.residual=fin(m.residual)?m.residual:null;   // v4.3 が計算した差額（実際の増減−区分で説明できた増減）。未計算は null
 return out;
}
function residualText(e){
 if(e.residual===null)return e.status==='reference'?'':'減価償却などの非資金・投資・借入返済などの区分と、説明できない差額は、次の条件が確認できるまで計算されていません。';
 if(e.residual===0)return 'v4.3 の全区分（非資金・運転資金・投資・財務など）の合計で、現預金の増減と一致しています（上の一覧はその一部です）。';
 return `v4.3 の全区分で説明できない差が ${yenSigned(e.residual)} あります（強制的に0にはしていません）。`;
}
function text(e){
 if(!e)return '';
 const parts=[e.headline,'以下は、利益から現預金の増減への調整のうち、運転資金の科目と事業主との資金移動の一部です。'];
 if(e.decreases.length)parts.push('現預金を減らす向きの調整（大きい順）：'+e.decreases.slice(0,5).join('、')+(e.decreases.length>5?`ほか${e.decreases.length-5}件`:'')+'。');
 if(e.increases.length)parts.push('現預金を増やす向きの調整（大きい順）：'+e.increases.slice(0,5).join('、')+(e.increases.length>5?`ほか${e.increases.length-5}件`:'')+'。');
 if(e.owner)parts.push(e.owner);
 parts.push(residualText(e));
 if(e.status!=='reference')parts.push('参考（条件未確定）：'+e.pending.join(' '));
 return parts.filter(Boolean).join('');
}
function html(e,esc){
 if(!e)return '';
 const list=(title,xs)=>xs.length?`<p class="v44-cash-sub">${esc(title)}</p><ul>${xs.slice(0,8).map(x=>`<li>${esc(x)}</li>`).join('')}${xs.length>8?`<li>ほか${xs.length-8}件</li>`:''}</ul>`:'';
 const r=residualText(e);
 return `<p><strong>${esc(e.headline)}</strong></p><p class="small">以下は、利益から現預金の増減への調整のうち、運転資金の科目と事業主との資金移動の一部です（残高の差なので、実際の入出金とは限りません）。</p>${list('現預金を減らす向きの調整（大きい順）',e.decreases)}${list('現預金を増やす向きの調整（大きい順）',e.increases)}${e.owner?`<p>${esc(e.owner)}</p>`:''}${r?`<p>${esc(r)}</p>`:''}${e.status!=='reference'?`<p class="small notice">参考（条件未確定）：${esc(e.pending.join(' '))}</p>`:''}`;
}
root.ReviewCashExplain=Object.freeze({explain,text,html});
if(typeof module!=='undefined')module.exports=root.ReviewCashExplain;
})(typeof window!=='undefined'?window:globalThis);

/* ---------- 月次PL・BSの画面に「利益と現預金の差（説明）」の欄を出す ---------- */
(function(root){
'use strict';
const F=root.ReviewFinancial,X=root.ReviewCashExplain;
if(!F||!X||typeof F.page!=='function'||F.__v44CashExplain)return;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function panel(session,result){
 const t=result?.financial?.treasury;if(!t||!Array.isArray(t.monthly)||!t.monthly.length)return '';
 const type=session?.project?.type,months=t.monthly.slice().reverse();
 const items=months.map((m,i)=>{const e=X.explain(m,{type});if(!e)return '';const pending=e.status!=='reference';return `<details class="v44-cash-month"${i===0?' open':''}><summary>${esc(e.month)}${pending?'<span class="small">（参考・条件未確定）</span>':''}</summary><div class="v44-cash-body">${X.html(e,esc)}</div></details>`;}).join('');
 return `<section class="panel monthly-panel v44-cash-explain" id="cashExplain" aria-labelledby="cashExplainTitle"><div class="panelhead"><div><h2 id="cashExplainTitle">利益と現預金の差（説明）</h2><span class="small">参考資金増減分析（正式なキャッシュ・フロー計算書ではありません）。「資金の動き」の欄の数字（v4.3 の計算）の一部を、月ごとに文で説明します。新しい数字は作っていません。</span></div></div><div class="panelbody">${items}</div></section>`;
}
const original=F.page;
F.page=function(session,result){
 const html=original.apply(this,arguments);let add='';try{add=panel(session,result);}catch(_){add='';}
 if(!add)return html;
 // 「資金の動き」の欄の直前。なければ資金繰りのタブの中の先頭。それもなければ末尾
 let at=html.indexOf('<section class="panel monthly-panel treasury-panel"');
 if(at<0){const tab=html.indexOf('data-monthly-panel="cash"');if(tab>=0){const close=html.indexOf('>',tab);if(close>=0)at=close+1;}}
 return at<0?html+add:html.slice(0,at)+add+html.slice(at);
};
try{Object.defineProperty(F,'__v44CashExplain',{value:true});}catch(_){}
})(typeof window!=='undefined'?window:globalThis);
