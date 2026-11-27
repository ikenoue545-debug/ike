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
// 運転資金の科目の増減を、現預金への向きと平易な言葉で
function wcText(l){
 const a=l.account||l.label||'',asset=l.role==='asset'||(!l.role&&/^(売掛|未収|前払|棚卸|商品|製品|仕掛|原材料|貯蔵|立替|仮払)/.test(a));
 const card=/カード|クレジット|セゾン|アメックス|AMEX|JCB|VISA/i.test(a);
 if(asset)return l.amount<0?`${a}の増加${/^売掛|^未収/.test(a)?'（まだ入金されていない売上など）':''}`:`${a}の減少${/^売掛|^未収/.test(a)?'（売上代金の回収など）':''}`;
 if(card)return l.amount<0?`${a}の残高の減少（カード代金の引落し）`:`${a}の残高の増加（カードで払い、まだ引き落とされていない分）`;
 // 負債の科目は、科目ごとに意味を分ける（預り金は費用ではなく預かり、買掛金は仕入、未払の税金は納付前の税金）
 const kind=/^預り金/.test(a)?['（源泉税・社会保険料などの預かり。後で納める）','（預かった源泉税などの納付）']
  :/^買掛金/.test(a)?['（まだ支払っていない仕入）','（仕入代金の支払い）']
  :/^未払(消費税|法人税|事業税|住民税|所得税)/.test(a)?['（まだ納めていない税金）','（税金の納付）']
  :/^前受/.test(a)?['（先に受け取った代金）','（前受けの売上への振替など）']
  :/^(借入|長期借入|短期借入)/.test(a)?['（借入の増加）','（借入の返済）']
  :['（まだ支払っていない費用など）','（支払い）'];
 return l.amount<0?`${a}の減少${kind[1]}`:`${a}の増加${kind[0]}`;
}
function explain(m,{type}={}){
 if(!m||!m.month)return null;
 const out={month:m.month,status:m.status,headline:'',decreases:[],increases:[],owner:'',pending:[],residual:null};
 const hasCash=fin(m.openingCash)&&fin(m.closingCash),change=hasCash?m.closingCash-m.openingCash:null;
 if(fin(m.profit)&&fin(change)){
  // 利益と現預金が同じ向きなら「出ていて」、逆なら「出ていますが」
  const same=(m.profit>=0)===(change>=0)&&change!==0;
  out.headline=`${label(m.month)}は${m.profit>=0?'利益が':'損失が'}${yen(m.profit)}${same?'出ていて':'出ていますが'}、現預金は${change===0?'増減していません':yen(change)+(change>0?'増えました':'減りました')}（${yen(m.openingCash)}→${yen(m.closingCash)}）。`;
 }
 else if(fin(change))out.headline=`${label(m.month)}の現預金は${change===0?'増減していません':yen(change)+(change>0?'増えました':'減りました')}。利益は計算できていません。`;
 else out.headline=`${label(m.month)}の現預金の増減は、月末・前月末の残高がそろわないため計算できていません。`;
 const items=[];let draw=0,put=0;
 for(const l of m.lines||[]){
  if(!fin(l.amount)||l.amount===0||l.status==='pending')continue;
  if(l.kind==='working-capital')items.push({amount:l.amount,text:wcText(l)});
  else if(l.kind==='financing'&&/事業主/.test(l.label||'')){if(l.amount<0)draw+=l.amount;else put+=l.amount;}   // 同じ月の事業主資金は向きごとに合計する
 }
 if(draw)items.push({amount:draw,text:'事業主貸（事業のお金を事業主が引き出した額）'});
 if(put)items.push({amount:put,text:'事業主借（事業主が事業にお金を入れた額）'});
 if(type==='individual')out.owner=[draw?`事業主貸の${yen(draw)}は、事業のお金を事業主が引き出した額で、経費ではありません。`:'',put?`事業主借の${yen(put)}は、事業主が事業にお金を入れた額で、売上ではありません。`:''].join('');
 items.sort((a,b)=>Math.abs(b.amount)-Math.abs(a.amount));
 out.decreases=items.filter(i=>i.amount<0).map(i=>`${i.text} ${yen(i.amount)}`);
 out.increases=items.filter(i=>i.amount>0).map(i=>`${i.text} ${yen(i.amount)}`);
 if(m.status!=='reference'){
  out.pending=[...new Set(m.reasons||[])];
 }else if(fin(m.residual))out.residual=m.residual;
 return out;
}
function text(e){
 if(!e)return '';
 const parts=[e.headline];
 if(e.decreases.length)parts.push('現預金を減らした要因（大きい順）：'+e.decreases.slice(0,5).join('、')+(e.decreases.length>5?`ほか${e.decreases.length-5}件`:'')+'。');
 if(e.increases.length)parts.push('現預金を増やした要因（大きい順）：'+e.increases.slice(0,5).join('、')+(e.increases.length>5?`ほか${e.increases.length-5}件`:'')+'。');
 if(e.owner)parts.push(e.owner);
 if(e.status==='reference')parts.push(fin(e.residual)?(e.residual===0?'区分ごとの説明で、現預金の増減をすべて説明できています。':`説明できない差が${yen(e.residual)}残っています（強制的に0にはしていません）。`):'');
 else parts.push('参考（条件未確定）：減価償却などの非資金・投資・借入返済などの区分と未解明差額は、次の条件が確認できるまで計算していません。'+(e.pending.length?e.pending.join(' '):''));
 return parts.filter(Boolean).join('');
}
function html(e,esc){
 if(!e)return '';
 const list=(title,xs)=>xs.length?`<p class="v44-cash-sub">${esc(title)}</p><ul>${xs.slice(0,8).map(x=>`<li>${esc(x)}</li>`).join('')}${xs.length>8?`<li>ほか${xs.length-8}件</li>`:''}</ul>`:'';
 const tail=e.status==='reference'?(fin(e.residual)?(e.residual===0?'<p>区分ごとの説明で、現預金の増減をすべて説明できています。</p>':`<p>説明できない差が${esc(yen(e.residual))}残っています（強制的に0にはしていません）。</p>`):''):`<p class="small notice">参考（条件未確定）：減価償却などの非資金・投資・借入返済などの区分と未解明差額は、次の条件が確認できるまで計算していません。${esc(e.pending.join(' '))}</p>`;
 return `<p><strong>${esc(e.headline)}</strong></p>${list('現預金を減らした要因（大きい順）',e.decreases)}${list('現預金を増やした要因（大きい順）',e.increases)}${e.owner?`<p>${esc(e.owner)}</p>`:''}${tail}`;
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
 return `<section class="panel monthly-panel v44-cash-explain" id="cashExplain" aria-labelledby="cashExplainTitle"><div class="panelhead"><div><h2 id="cashExplainTitle">利益と現預金の差（説明）</h2><span class="small">参考資金増減分析（正式なキャッシュ・フロー計算書ではありません）。下の「資金の動き」の欄の数字を、月ごとに文で説明します。新しい数字は作っていません。</span></div></div><div class="panelbody">${items}</div></section>`;
}
const original=F.page;
F.page=function(session,result){
 const html=original.apply(this,arguments);let add='';try{add=panel(session,result);}catch(_){add='';}
 if(!add)return html;
 const at=html.indexOf('<section class="panel monthly-panel treasury-panel"');
 return at<0?html+add:html.slice(0,at)+add+html.slice(at);
};
try{Object.defineProperty(F,'__v44CashExplain',{value:true});}catch(_){}
})(typeof window!=='undefined'?window:globalThis);
