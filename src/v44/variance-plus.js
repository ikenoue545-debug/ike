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

// 種類は v4.3 の所見のタイトルの固定の末尾で決める（科目名に「月末残高」を含む場合に取り違えない）
const kindOf=t=>/の月末残高が前月から大きく変動$/.test(t||'')?'BS':/の月次金額が前月から大きく変動$/.test(t||'')?'PL':null;
// v4.3 の照合の状態（監査の処理が status を付ける）。状態がなければ「なし」とし、一致とはみなさない
const statusOf=(result,type,acc,m)=>{const c=(result?.financial?.comparisons||[]).find(c=>c.type===type&&c.account===acc&&c.month===m);return c?(c.status||'pending'):'none';};
const partyOf=(r,side)=>{try{return typeof V.tag==='function'?V.tag(r,side,'party'):String(r[side+'Party']||'').trim();}catch(_){return String(r[side+'Party']||'').trim();}};
// 同じ仕訳（複合仕訳の別の行を含む）かどうか：日付・伝票番号・取込元。伝票番号がなければ行そのもの
const jkey=r=>{const id=String(r.journalId??r.id??r.exportNo??'');return id?JSON.stringify([r.date||'',id,r.importSource||'']):null;};
const sameJournal=(a,b)=>a===b||(jkey(a)!==null&&jkey(a)===jkey(b));

function facts(f,session,result){
 if(!f?.monthlyCheck||!f.account)return null;
 const type=kindOf(f.title),month=(f.months||[]).at(-1);if(!type||!month)return null;
 const acc=f.account;   // v4.3 と同じく完全一致で引く
 const cov=(result?.financial?.audit?.coverage||[]).find(c=>c.month===month);
 // 仕訳の有無は仕訳そのもので見る（照合の範囲の判定 coverage.available は、帳票の読取エラーなどでも false になるため）
 const available=(session?.datasets?.current||[]).some(r=>!r.opening&&String(r.date||'').slice(0,7)===month);
 const out={type,month,account:acc,available,partial:!!cov&&(cov.ready===false||cov.available===false),debit:0,credit:0,lines:0,untagged:{amount:0,lines:0,total:0},reversals:[],negatives:[],reconcile:'none',balance:null};
 // 照合の状態：PL は比べる2つの月、BS は当月（前月末を参照する当月の増減の照合）
 const st=type==='PL'?[statusOf(result,'PL',acc,prev(month)),statusOf(result,'PL',acc,month)]:[statusOf(result,'BS',acc,month)];
 out.reconcile=st.every(x=>x==='agree')?'agree':st.includes('none')?'none':'pending';
 if(type==='BS'){
  const g=(result?.financial?.bs||[]).find(g=>g.account===acc&&g.role!=='summary');
  const now=g?.values?.[month],before=g?.values?.[prev(month)];
  out.balance={now:fin(now)?now:null,before:fin(before)?before:null,diff:fin(now)&&fin(before)?now-before:null};
 }
 if(!available)return out;
 const rows=(session?.datasets?.current||[]).filter(r=>!r.opening&&String(r.date||'').slice(0,7)===month&&(r.debit===acc||r.credit===acc));
 for(const r of rows){
  for(const side of ['debit','credit']){
   if(r[side]!==acc)continue;const a=r[side+'Amount'];if(!fin(a))continue;
   out[side]+=a;out.lines++;out.untagged.total+=Math.abs(a);
   if(!partyOf(r,side))(out.untagged.amount+=Math.abs(a),out.untagged.lines++);   // 対象側の取引先だけ（v4.3 と同じ判定）
   if(a<0)out.negatives.push({date:r.date,amount:a,party:partyOf(r,side),description:r.description||''});
  }
 }
 // 同額の逆方向取引：別の仕訳で、この科目の借方と貸方、同じ取引先・同じ額、相手の科目も逆（取消・返金の候補。同じ月の中だけ）
 const index=new Map();
 for(const b of rows){if(b.credit!==acc||!fin(b.creditAmount)||b.creditAmount<=0)continue;const p=partyOf(b,'credit');if(!p)continue;const k=JSON.stringify([p,b.creditAmount,b.debit]);if(!index.has(k))index.set(k,[]);index.get(k).push(b);}
 const used=new Set();
 for(const a of rows){
  if(a.debit!==acc||!fin(a.debitAmount)||a.debitAmount<=0)continue;const p=partyOf(a,'debit');if(!p)continue;
  const b=(index.get(JSON.stringify([p,a.debitAmount,a.credit]))||[]).find(b=>!sameJournal(a,b)&&!used.has(b));
  if(b){used.add(b);out.reversals.push({party:p,amount:a.debitAmount,dates:[a.date,b.date],counter:a.credit});if(out.reversals.length>=5)break;}
 }
 return out;
}

function html(x,esc){
 if(!x)return '';
 const rows=[];
 if(x.type==='BS'){
  const b=x.balance||{};
  rows.push(['月末残高の差（帳票）',b.diff===null||b.diff===undefined?'前月末・月末の残高がそろわないため計算できません':`${yen(b.diff)}（前月末 ${b.before===null?'不明':yen(b.before)} → 月末 ${b.now===null?'不明':yen(b.now)}）`]);
 }
 if(!x.available){rows.push(['当月の借方・貸方の合計（仕訳）','未集計（この月の仕訳が読み込まれていません）']);}
 else{
  const note=x.partial?'（読み込んだ仕訳の分。この月は読込範囲・照合の条件がそろっていません）':'';
  rows.push(['当月の借方合計（仕訳）',yen(x.debit)+note]);rows.push(['当月の貸方合計（仕訳）',yen(x.credit)+note]);
  const u=x.untagged;
  rows.push(['取引先が空欄の明細（この科目の側）',u.total?`${yen(u.amount)}・${u.lines}明細（この科目の側の金額の絶対値の合計に占める割合 ${Math.round(u.amount/u.total*1000)/10}%）`:'該当なし']);
 }
 const ok=x.reconcile==='agree';
 if(ok&&x.available)rows.push(['同額の逆方向取引（取消・返金の候補。同じ月の中だけ）',x.reversals.length||x.negatives.length?[...x.reversals.map(r=>`${r.party}：${yen(r.amount)}（${r.dates.join('・')}、相手科目 ${r.counter}）`),...x.negatives.slice(0,5).map(n=>`マイナスの金額 ${yen(n.amount)}（${n.date}${n.party?'・'+n.party:''}${n.description?'・'+n.description:''}）`)].join('／'):'見当たりません']);
 const mark=ok?'':`<p class="notice small amber">${x.reconcile==='none'?'照合結果なし：この科目×月には帳票と仕訳の照合の結果がありません。':'参考（照合未確定）：この科目×月の帳票と仕訳の照合が「一致」ではありません。'}比較の数字は表示しますが、原因の候補（理由の推測、取消・返金の候補）は、照合を確かめるまで表示しません。ほかの欄（「誤りとは限らない理由」など）に出る一般的な理由も、照合を確かめてから読んでください。</p>`;
 return `<section class="v44-variance-plus"><h4>根拠の補足（v4.4b）</h4>${mark}<table><tbody>${rows.map(([k,v])=>`<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</tbody></table><p class="small">${x.type==='BS'?'BSの月末残高の差と、当月の取引額（借方・貸方の合計）は別のものです。混ぜて読まないでください。':''}仕訳の件数は販売数量ではありません。数量・単価がない資料から、値上げや数量の変化とは断定しません。</p></section>`;
}

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const original=V.findingHTML;
V.findingHTML=function(f,session,result){
 let base=original.apply(this,arguments);if(!base)return base;
 let x=null,add='';try{x=facts(f,session,result);add=html(x,esc);}catch(_){x=null;add='';}
 // 照合が「一致」でなければ、v4.3 の「理由の推測」（原因の候補）を表示から外す（F03 ①）
 if(x&&x.reconcile!=='agree')base=base.replace(/<ul class="vx-infer">[\s\S]*?<\/ul>/,'<p class="small">（理由の推測は、照合を確かめるまで表示しません）</p>');
 return add?base+add:base;
};
try{Object.defineProperty(V,'__v44Plus',{value:true});}catch(_){}
root.ReviewVariancePlus=Object.freeze({facts,html});
})(typeof window!=='undefined'?window:globalThis);
