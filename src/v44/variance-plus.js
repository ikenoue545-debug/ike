/* v4.4b F03（第一段）：月次変動の根拠の補足（候補の詳細の「月次変動の説明」に足す。表示だけ）。
 *
 * v4.3 の ReviewVariance（前月比・前年同月比、増加先と減少先、大口、根拠の仕訳）はそのまま使い、設計 F03 の次の点を補う。
 *   (2) BS では「月末残高の差」と「当月の借方合計・貸方合計」を別の行に置く（混ぜない）
 *   (5) 対象側のタグ（取引先）が空欄の額・件数・割合（反対側のタグで補わない）
 *   (6) 返金・取消の候補（同じ月・同じ取引先・同じ額の逆向きの仕訳、マイナスの金額）
 *   ① 帳票と仕訳の照合が「一致」でない科目×月は「参考（照合未確定）」の印を付ける
 * 補足は ReviewVariance.findingHTML（画面）にだけ足す。findingText（S1 の根拠の指紋・コピー用の文）は変えない。
 */
(function(root){
'use strict';
const V=root.ReviewVariance,E=root.ReviewEngine;
if(!V||typeof V.findingHTML!=='function'||V.__v44Plus)return;
const key=s=>String(s??'').normalize('NFKC').replace(/\s/g,'');
const fin=v=>typeof v==='number'&&Number.isFinite(v);
const yen=v=>(v<0?'−':'')+Math.abs(Math.round(v)).toLocaleString('ja-JP')+'円';
const prev=m=>{const [y,mo]=m.split('-').map(Number),t=y*12+mo-2;return String(Math.floor(t/12)).padStart(4,'0')+'-'+String(t%12+1).padStart(2,'0');};

function facts(f,session,result){
 if(!f?.monthlyCheck||!f.account||!/前月から大きく変動/.test(f.title||''))return null;
 const type=/月末残高/.test(f.title)?'BS':'PL',month=(f.months||[]).at(-1);if(!month)return null;
 const acc=key(f.account),rows=(session?.datasets?.current||[]).filter(r=>!r.opening&&String(r.date||'').slice(0,7)===month&&(key(r.debit)===acc||key(r.credit)===acc));
 const out={type,month,account:f.account,debit:0,credit:0,count:rows.length,untagged:{amount:0,count:0,total:0},reversals:[],negatives:[],reconcile:null,balance:null};
 for(const r of rows){
  for(const side of ['debit','credit']){
   if(key(r[side])!==acc)continue;const a=r[side+'Amount'];if(!fin(a))continue;
   out[side]+=a;out.untagged.total+=Math.abs(a);
   if(!key(r[side+'Party']))(out.untagged.amount+=Math.abs(a),out.untagged.count++);   // 対象側のタグだけを見る（反対側で補わない）
   if(a<0)out.negatives.push({date:r.date,amount:a,party:r[side+'Party']||'',description:r.description||''});
  }
 }
 // 返金・取消の候補：同じ月・同じ取引先・同じ額で、この科目が借方の行と貸方の行
 const dr=rows.filter(r=>key(r.debit)===acc&&key(r.debitParty)&&fin(r.debitAmount)&&r.debitAmount>0),cr=rows.filter(r=>key(r.credit)===acc&&key(r.creditParty)&&fin(r.creditAmount)&&r.creditAmount>0),used=new Set();
 for(const a of dr){const b=cr.find(b=>!used.has(b)&&key(b.creditParty)===key(a.debitParty)&&b.creditAmount===a.debitAmount);if(b){used.add(b);out.reversals.push({party:a.debitParty,amount:a.debitAmount,dates:[a.date,b.date]});if(out.reversals.length>=5)break;}}
 if(type==='BS'){
  const g=(result?.financial?.bs||[]).find(g=>key(g.account)===acc&&g.role!=='summary');
  const now=g?.values?.[month],before=g?.values?.[prev(month)];
  out.balance={now:fin(now)?now:null,before:fin(before)?before:null,diff:fin(now)&&fin(before)?now-before:null};
 }
 const c=(result?.financial?.comparisons||[]).find(c=>c.type===type&&key(c.account)===acc&&c.month===month);
 out.reconcile=c?(c.status||(c.ready?(Math.abs(c.difference||0)>0.01?'difference':'agree'):'pending')):'none';
 return out;
}

function html(x,esc){
 if(!x)return '';
 const rows=[];
 if(x.type==='BS'){
  const b=x.balance||{};
  rows.push(['月末残高の差（帳票）',b.diff===null||b.diff===undefined?'前月末・月末の残高がそろわないため計算できません':`${yen(b.diff)}（前月末 ${b.before===null?'不明':yen(b.before)} → 月末 ${b.now===null?'不明':yen(b.now)}）`]);
  rows.push(['当月の借方合計（仕訳）',yen(x.debit)]);rows.push(['当月の貸方合計（仕訳）',yen(x.credit)]);
 }else{
  rows.push(['当月の借方合計（仕訳）',yen(x.debit)]);rows.push(['当月の貸方合計（仕訳）',yen(x.credit)]);
 }
 const u=x.untagged;
 rows.push(['取引先が空欄の分（この科目の側）',u.total?`${yen(u.amount)}・${u.count}件（金額の${Math.round(u.amount/u.total*1000)/10}%）`:'該当なし']);
 rows.push(['返金・取消の候補',x.reversals.length||x.negatives.length?[...x.reversals.map(r=>`${r.party}：同じ額 ${yen(r.amount)} の逆向きの仕訳（${r.dates.join('・')}）`),...x.negatives.slice(0,5).map(n=>`マイナスの金額 ${yen(n.amount)}（${n.date}${n.party?'・'+n.party:''}${n.description?'・'+n.description:''}）`)].join('／'):'見当たりません']);
 const mark=x.reconcile==='agree'?'':'<p class="notice small amber">参考（照合未確定）：この科目×月の帳票と仕訳の照合が「一致」ではありません'+(x.reconcile==='none'?'（照合の対象外）':'')+'。上の原因の候補は参考として読み、照合の差を先に確かめてください。</p>';
 return `<section class="v44-variance-plus"><h4>根拠の補足（v4.4b）</h4>${mark}<table><tbody>${rows.map(([k,v])=>`<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</tbody></table><p class="small">${x.type==='BS'?'BSの月末残高の差と、当月の取引額（借方・貸方の合計）は別のものです。混ぜて読まないでください。':''}仕訳の件数は販売数量ではありません。数量・単価がない資料から、値上げや数量の変化とは断定しません。</p></section>`;
}

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const original=V.findingHTML;
V.findingHTML=function(f,session,result){
 const base=original.apply(this,arguments);if(!base)return base;
 let add='';try{add=html(facts(f,session,result),esc);}catch(_){add='';}
 return add?base+add:base;
};
try{Object.defineProperty(V,'__v44Plus',{value:true});}catch(_){}
root.ReviewVariancePlus=Object.freeze({facts,html});
})(typeof window!=='undefined'?window:globalThis);
