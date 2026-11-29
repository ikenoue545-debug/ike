/* v4.4b S2（F01 ①(1)・④）：当期の仕訳帳に対象期間の外の行があるとき、資料ページで知らせ、対象期間を広げる。
 *
 * v3.9 にあった「対象期間を◯◯まで広げる」を、v4.3 の土台に戻す（v4.3 では月次の数値照合の欄に件数の注意が出るだけ）。
 *   - 対象期間より「後」の行：事業年度の終わり（会社の決算月。未設定なら開始月から12か月）までを上限に、広げる先を提案する。
 *     上限より後の行は翌期のものとして、広げずに案内だけ出す。
 *   - 対象期間より「前」の行：前期の資料が当期として読み込まれている可能性があるため、広げる提案はせず、確認を促す。
 *   - 日付が読めない行は、件数だけ示す（0行・0円とはみなさない）。
 * 期間の変更は、アプリの設定欄と同じ処理（ReviewAppBridge.setPeriod：確認済みの記録の再確認・再集計・保存）で行う。
 * 押す前に「確認済みの記録は再確認に戻る」ことを示し、2回目の確認で変更する。
 */
(function(root){
'use strict';
const A=root.ReviewAppBridge,RI=root.ReviewIntake,W=root.ReviewWorkspace,E=root.ReviewEngine;
if(!A||!RI||!W||!E)return;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const count=n=>Number(n||0).toLocaleString('ja-JP');
const monthOk=m=>/^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const addMonths=(m,n)=>{const [y,mo]=m.split('-').map(Number),t=y*12+(mo-1)+n;return String(Math.floor(t/12)).padStart(4,'0')+'-'+String(t%12+1).padStart(2,'0');};
const label=m=>m?Number(m.slice(0,4))+'年'+Number(m.slice(5,7))+'月':'';

// 事業年度の終わり：開始月から数えて最初に来る決算月（未設定なら開始月から12か月目）
function fiscalEnd(start,closingMonth){
 if(!monthOk(start))return null;
 const c=Number(closingMonth);
 if(Number.isInteger(c)&&c>=1&&c<=12){for(let i=0;i<12;i++){const m=addMonths(start,i);if(Number(m.slice(5,7))===c)return m;}}
 return addMonths(start,11);
}

// 当期の仕訳帳の、対象期間の外の行（期首の開始残高の行は数えない）
function outside(session,closingMonth){
 const p=session?.project||{},rows=session?.datasets?.current||[];
 if(!monthOk(p.start)||!monthOk(p.end)||!rows.length)return null;
 const after=new Map(),before=new Map();let unknown=0;
 for(const r of rows){
  if(r?.opening)continue;
  const m=String(r?.date||'').slice(0,7);
  if(!monthOk(m)){unknown++;continue;}
  if(m>p.end)after.set(m,(after.get(m)||0)+1);else if(m<p.start)before.set(m,(before.get(m)||0)+1);
 }
 if(!after.size&&!before.size&&!unknown)return null;
 const fe=fiscalEnd(p.start,closingMonth),afterMonths=[...after.keys()].sort(),beforeMonths=[...before.keys()].sort();
 // 広げる先：後ろの行の最後の月。ただし事業年度の終わりまで、かつ36か月以内
 let proposal=null,beyond=0;
 if(afterMonths.length){
  // 事業年度の終わり（fe）より後の行は翌期のもの。対象期間がすでに事業年度の終わりまであれば、広げる提案はしない
  beyond=afterMonths.filter(m=>!fe||m>fe).reduce((n,m)=>n+after.get(m),0);
  const within=afterMonths.filter(m=>fe&&m<=fe);
  if(within.length){
   const target=within.at(-1),months=E.monthRange?E.monthRange(p.start,target):[];
   if(target>p.end&&months.length&&months.at(-1)===target&&months.length<=36)proposal={start:p.start,end:target,rows:within.reduce((n,m)=>n+after.get(m),0)};
  }
 }
 return {start:p.start,end:p.end,fiscalEnd:fe,after:afterMonths.map(m=>[m,after.get(m)]),before:beforeMonths.map(m=>[m,before.get(m)]),unknown,proposal,beyond,
  afterRows:[...after.values()].reduce((a,b)=>a+b,0),beforeRows:[...before.values()].reduce((a,b)=>a+b,0)};
}

let confirming=null;   // 確認を始めた時点の状態（会社・会社の資料・期間・決算月・当期の仕訳帳・提案先）
// 当期の仕訳帳の版（取込の指紋と行数）。差し替えたら別の版になる
const journalVersion=s=>JSON.stringify((s?.imports||[]).filter(i=>i.type==='current').map(i=>[i.fingerprint||i.importSource||'',i.count||0]))+':'+(s?.datasets?.current||[]).length;
const stateOf=(company,s,x)=>JSON.stringify([company?.id||'',x.start,x.end,company?.closingMonth??null,journalVersion(s),x.proposal?.end||'']);
// 確認中の状態が今も同じか（違えば確認をやり直させる）
const stillConfirming=(company,s,x)=>!!confirming&&confirming.session===s&&confirming.key===stateOf(company,s,x);
function banner(session){
 const ws=A.workspace(),company=W.current(ws),x=outside(session,company?.closingMonth);
 if(!x)return '';
 const parts=[];
 const span=list=>list.length?label(list[0][0])+(list.length>1?'〜'+label(list.at(-1)[0]):''):'';
 if(x.afterRows){
  parts.push(`<p>当期の仕訳帳に、対象期間（${esc(label(x.start))}〜${esc(label(x.end))}）より後の行が${count(x.afterRows)}行あります（${esc(span(x.after))}）。この行は、今の対象期間では集計していません。</p>`);
  if(x.proposal){
   const ok=stillConfirming(company,session,x);
   parts.push(ok
    ?`<p class="small">対象期間を変えると、v4.3 と同じく、確認済みの記録は「再確認」に戻り、集計し直します（対象期間が変わるため、完了記録の引継ぎもしません）。</p><button class="btn small primary" data-period-extend="confirm" data-period-end="${esc(x.proposal.end)}">${esc(label(x.proposal.end))}まで広げる（確定）</button> <button class="btn small" data-period-extend="cancel">やめる</button>`
    :`<button class="btn small" data-period-extend="ask" data-period-end="${esc(x.proposal.end)}">対象期間を${esc(label(x.proposal.end))}まで広げる</button>`);
  }
  if(x.beyond)parts.push(`<p class="small">事業年度の終わり（${esc(label(x.fiscalEnd))}${company?.closingMonth?'':'。決算月が未設定のため、開始月から12か月目とみなしました'}）より後の${count(x.beyond)}行は、翌期の取引の可能性があるため、対象期間には含めません。翌期の資料として確認してください。</p>`);
 }
 if(x.beforeRows)parts.push(`<p>当期の仕訳帳に、対象期間の開始（${esc(label(x.start))}）より前の行が${count(x.beforeRows)}行あります（${esc(span(x.before))}）。前期の資料が当期として読み込まれていないか、出力した期間を確認してください（対象期間は自動では広げません）。</p>`);
 // 取込のときに日付が読めなかった行は除外行として扱われ、ここには出ない（読込の画面の除外行で確認する）。ここでは取込済みの行のうち日付のないもの
 if(x.unknown)parts.push(`<p class="small">読み込んだ行のうち、日付のない行が${count(x.unknown)}行あります。この行は対象期間の判定に使っていません。</p>`);
 return `<section class="panel inbox-banner v44-period" id="periodBanner" aria-label="対象期間の外の行">${parts.join('')}</section>`;
}

const basePage=RI.page;
if(typeof basePage==='function'){
 RI.page=function(session){
  const html=basePage.apply(this,arguments);let b='';try{b=banner(session)+taxSection(session)+rulesSection(session);}catch(_){b='';}
  if(!b)return html;const i=html.indexOf('<div class="intake-section-heading">');
  return i>=0?html.slice(0,i)+b+html.slice(i):html;
 };
}
root.document?.addEventListener('click',e=>{
 const b=e.target.closest?.('[data-period-extend]');if(!b)return;e.preventDefault();
 const company=W.current(A.workspace()),kind=b.dataset.periodExtend;
 if(kind==='cancel'){confirming=null;return A.render();}
 if(kind==='ask'){const s=A.session(),x=outside(s,company?.closingMonth);if(!x?.proposal||x.proposal.end!==b.dataset.periodEnd)return A.render();confirming={session:s,key:stateOf(company,s,x)};return A.render();}
 if(kind==='confirm'){
  const s=A.session(),x=outside(s,company?.closingMonth),ok=x&&stillConfirming(company,s,x);confirming=null;
  if(!ok||!x.proposal||x.proposal.end!==b.dataset.periodEnd){A.render();return A.toast('資料・期間・決算月が変わったため、対象期間の提案を出し直しました。もう一度確認してください');}
  try{A.setPeriod(x.proposal.start,x.proposal.end);}catch(err){A.toast(err.message||String(err));}
 }
});
/* ---------- 消費税の経理方式（F01 ①(3)） ----------
 * 仕訳帳からの推定（ReviewTaxMethod）と、会社の設定（session.v44.facts.taxInclusive）を並べて示す。表示と記録だけで、候補の判定は変えない。
 */
const KIND={'explicit-inclusive':'方式の列が「税込」','explicit-exclusive':'方式の列が「税抜」','paired-tax-line':'課税の明細と同じ仕訳に仮払・仮受消費税の明細','unpaired-tax-line':'課税の明細と対応しない仮払・仮受消費税の明細','taxable-without-tax-line':'仮払・仮受消費税の明細がない課税の明細','taxable-with-unmatched-tax-line':'対応の取れない課税の明細','non-taxable':'対象外・非課税・不課税の明細','tax-amount-column':'税額の列に値がある課税の明細'};
const METHOD={inclusive:'税込',exclusive:'税抜',mixed:'混在',unknown:'判定できない'};
function taxSection(session){
 const T=root.ReviewTaxMethod,rows=session?.datasets?.current||[];if(!T||!rows.length)return '';
 let x;try{x=T.infer(rows);}catch(_){return '';}
 const setting=session.v44?.facts?.taxInclusive,c=T.compare(x,setting);
 const ev=x.evidence.filter(e=>e.count).map(e=>`${esc(KIND[e.kind]||e.kind)} ${count(e.count)}件`).join('、');
 const opt=(v,l)=>`<option value="${v}"${(setting||'')===v?' selected':''}>${l}</option>`;
 const tone=c.status==='difference'?' amber':'';
 return `<section class="panel inbox-banner v44-tax" id="taxMethodBanner" aria-label="消費税の経理方式"><p><strong>消費税の経理方式</strong>　仕訳帳からの推定：${esc(METHOD[x.method]||x.method)}${x.pending?'（判定保留）':'（確からしさ：'+esc({high:'高',medium:'中',low:'低'}[x.confidence]||x.confidence)+'）'}</p>${x.reasons.length?`<p class="small">${esc(x.reasons.join(' '))}</p>`:''}${ev?`<p class="small">根拠：${ev}</p>`:''}${x.reasons.includes(c.message)?'':`<p class="notice small${tone}">${esc(c.message)}</p>`}<label class="small">会社の設定：<select data-tax-setting>${opt('','未設定')}${opt('inclusive','税込')}${opt('exclusive','税抜')}${opt('unknown','分からない')}</select></label></section>`;
}
root.document?.addEventListener('change',e=>{
 const t=e.target;if(!t?.matches?.('[data-tax-setting]'))return;
 const s=A.session();if(!s)return;s.v44=s.v44||{schema:1,settings:{legacyInvalidate:false},facts:{}};s.v44.facts=s.v44.facts||{};
 if(t.value)s.v44.facts.taxInclusive=t.value;else delete s.v44.facts.taxInclusive;
 A.save();A.render();
});

/* ---------- 制度の確認（F02 第一段・表示だけ） ----------
 * 制度ルール表（ReviewRules）から、会社の区分（会社情報の entityType。未設定なら判定保留）・決算月・対象期間で、各制度の状態を示す。
 */
const RULE_STATUS={possible:['適用し得る',''],excluded:['対象外',''],pending:['判定保留','amber'],unused:['判定に使わない',''],info:['参考','']};
function rulesSection(session){
 const RR=root.ReviewRules;if(!RR||!session?.project)return '';
 const company=W.current(A.workspace()),p=session.project;
 const x=RR.assess({type:company?.entityType||'',closingMonth:company?.closingMonth,start:p.start,end:p.end});
 const counts=x.items.reduce((m,i)=>(m[i.status]=(m[i.status]||0)+1,m),{});
 const head=`制度の確認（適用し得る ${count(counts.possible||0)}・判定保留 ${count(counts.pending||0)}）`;
 const rows=x.items.map(i=>{const [l,tone]=RULE_STATUS[i.status]||[i.status,''];return `<tr><th scope="row">${esc(i.rule.name)}<br><span class="small">${esc(i.rule.stage)}／出典 ${esc(i.rule.source)}（設計書 §5）</span></th><td><span class="v44-rule-status ${tone}">${esc(l)}</span></td><td>${esc(i.message).replace(/／/g,'<br>')}<br><span class="small">判定に使う日：${esc(i.rule.dateKind)}<br>対象者：${esc(i.rule.target)}${i.rule.requirement?'<br>要件・例外：'+esc(i.rule.requirement):''}</span></td></tr>`;}).join('');
 const legacyNote=p.end>='2029-04'?`<p class="notice small amber">この対象期間には2029/4/1以後が含まれます。少額減価償却資産の候補の判定・説明は特例の期限（2029/3/31までの取得）を反映していますが、v4.3 から引き継いだ一般的な説明（過去との比較の原因の候補、用語集など）には「40万円未満」の記載が残ります。延長の法律を確認してください。</p>`:'';
 return `<details class="panel v44-rules" id="rulesPanel"><summary>${esc(head)}</summary><div class="panelbody"><p class="small">会社の区分：${esc(company?.entityType==='corp'?'法人':company?.entityType==='individual'?'個人':'未設定')}／決算月：${esc(company?.closingMonth?company.closingMonth+'月':'未設定')}／${x.periods.length?'対象期間に重なる課税期間・事業年度：'+x.periods.map(q=>esc(q.start)+'〜'+esc(q.end)).join('、'):'課税期間・事業年度：未確定'}。制度の内容は ${esc(x.verified)} に一次資料で確認したもの（設計書 §1.5.1）。判定の基準日は各制度が定める日で、仕訳日や今日の日付ではありません。要件（規模・届出など）はCSVから分からないため、「適用し得る」は結論ではありません。</p>${x.stale?`<p class="notice small amber">制度の確認日（${esc(x.verified)}）から${count(x.days)}日が過ぎています。改正がないか、一次資料で再確認してください。</p>`:''}${legacyNote}<div class="v44-rules-table"><table><thead><tr><th>制度</th><th>状態</th><th>内容</th></tr></thead><tbody>${rows}</tbody></table></div></div></details>`;
}

root.ReviewPeriodExtend=Object.freeze({outside,fiscalEnd,taxSection,rulesSection});
})(typeof window!=='undefined'?window:globalThis);
