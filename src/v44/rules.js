/* v4.4b S2（F02 の第一段）：制度ルール表と、会社ごとの「制度の確認」。
 *
 * 表の値は v4.4 設計書 §1.5.1（2026-10-09 に一次資料で再確認）から写したもの。出典の記号（S25 など）は設計書 §5 の出典一覧を指す。
 * 判定の基準日は各制度が定める日（課税期間・事業年度の開始日・年分・取得日など）。今日の日付や仕訳日では決めない。
 * この第一段は「表示だけ」：会社の区分・決算月・対象期間から、各制度が適用し得るか／対象外か／判定保留かを示す。既存の判定（v4.3 の LAW）は変えない。
 *   - 対象期間に重なる事業年度（法人）・暦年（個人）をすべて並べ、年度ごとに判定する
 *   - 区分が法人・個人のどちらでもない、法人で決算月がない、対象期間がないときは結論を出さない（判定保留）
 *   - 「適用し得る」は日付・区分の条件を満たすという意味で、要件（規模・届出・書類など）は確かめていない
 *   - 改正案（未成立）のルールは判定に使わない。確認日から180日を過ぎたら、制度の再確認を促す
 */
(function(root){
'use strict';
const VERIFIED='2026-10-09',STALE_DAYS=180,MAX_PERIODS=10;
// window：[開始月, 終了月, 説明]（月は YYYY-MM、空は限りなし）。適用の単位（tx=取引・取得の日、fy=課税期間・事業年度の開始日）
const RULES=[
 {id:'CT-INV-RATIO',name:'適格請求書発行事業者以外からの課税仕入れの経過措置（控除割合）',stage:'成立・施行済み（令和8年法律第12号）',by:'tx',
  dateKind:'課税仕入れを行った日（商品は引渡日、役務は全部完了日。支払日・請求日ではない）',target:'事業者（本則課税で税額に影響。簡易課税・2割・3割特例では仕入側の区分は税額に影響しない）',
  windows:[['2023-10','2026-09','80%'],['2026-10','2028-09','70%'],['2028-10','2030-09','50%'],['2030-10','2031-09','30%']],afterStatus:'excluded',afterText:'2031/10/1以後の課税仕入れは経過措置なし',
  requirement:'区分記載請求書等と同様の請求書等の保存と、帳簿への「経過措置の適用を受ける旨」の記載',source:'S25、Q113、Q113-3'},
 {id:'CT-INV-CAP',name:'上の経過措置の相手方別の上限',stage:'成立・施行済み',by:'fy',both:true,
  dateKind:'課税期間の開始日',target:'事業者',
  windows:[['','2024-09','上限なし'],['2024-10','2026-09','一の相手方ごとに年10億円'],['2026-10','','一の相手方ごとに年1億円']],
  requirement:'一の相手方からの課税仕入れ（税込）の年・事業年度合計のうち、上限を超える部分は対象外。同じ相手方の名寄せが必要（タグ名だけで同一人と決めない）',source:'Q113（注）'},
 {id:'CT-2WARI',name:'2割特例',stage:'成立・施行済み',by:'period',both:true,
  dateKind:'課税期間が2026/9/30を含むか',target:'法人・個人（免税事業者が登録で課税事業者になった期間など）',
  requirement:'基準期間の課税売上高1,000万円超など、登録以外の理由で課税事業者になる期間は不可',source:'S25（リーフレット※1）'},
 {id:'CT-3WARI',name:'3割特例',stage:'成立・将来施行',by:'year',
  dateKind:'年分（2027年分・2028年分）',target:'個人のインボイス発行事業者のみ（法人は不可）',
  requirement:'問115-2 の①〜⑧（基準期間の課税売上高1,000万円超、課税期間の短縮など）は不可。事前の届出は不要で、申告書に付記',source:'S25、Q115-2'},
 {id:'CT-SHOGAKU',name:'少額特例（税込1万円未満の課税仕入れは帳簿だけの保存で控除）',stage:'成立・施行済み',by:'tx',sizeUnknown:true,
  dateKind:'課税仕入れを行った日（課税期間の途中でも2029/10/1以後は対象外）',target:'基準期間の課税売上高1億円以下、または特定期間の課税売上高5,000万円以下（特定期間は給与の額で代えられない）',
  windows:[['2023-10','2029-09','対象期間']],afterStatus:'excluded',afterText:'2029/10/1以後の課税仕入れは対象外',
  requirement:'判定単位は一回の取引（商品ごとでも月まとめでもない）。相手の登録の有無は問わない',source:'S26、Q112'},
 {id:'CT-KANI-TODOKE',name:'簡易課税制度選択届出書の提出期限の特例',stage:'成立・施行済み',info:true,
  dateKind:'翌課税期間が2026/10/1以後に終わる場合',target:'法人・個人',
  note:'2割・3割特例を適用した課税期間の翌課税期間の確定申告期限までに届け出れば、その翌課税期間から簡易課税を使える。申告期限の延長特例がある法人は延長後の期限',source:'S25'},
 {id:'CT-RATE',name:'消費税の税率',stage:'成立・施行済み',info:true,dateKind:'譲渡等を行う時',target:'事業者',note:'2019/10/1以後、標準10%・軽減8%。外食・ケータリングは軽減の対象外',source:'S38'},
 {id:'IT-SHOKYAKU-40',name:'少額減価償却資産の取得価額の特例',stage:'成立・施行済み（措法67の5・28の2）',by:'tx',
  dateKind:'取得等をした日（金額の基準）。損金・必要経費になるのは事業の用に供した年度・年分',
  target:'法人：青色申告の中小企業者等（資本金1億円以下が基本。従業員の基準は取得日で切替：2026/4/1以後は400人以下（特定法人は300人以下）、それより前は改正前の基準）。個人：一定の青色申告者',
  windows:[['2006-04','2026-03','30万円未満'],['2026-04','2029-03','40万円未満']],afterStatus:'pending',afterText:'2029/4/1以後の取得は、延長の法律を確認するまで判定しない',
  requirement:'年300万円まで（1年に満たない事業年度・業務の開始廃止の年は月数で按分）。法人は損金経理と別表16(7)。貸付けの用に供した資産は対象外。10万円未満・一括償却・特別償却などとは重ねて使えない',source:'S09、S10'},
 {id:'IT-SHOKYAKU-STD',name:'10万円未満・20万円未満（一括償却）',stage:'成立・施行済み',info:true,dateKind:'取得価額・供用',target:'法人・個人',note:'上の特例とは別の制度で、選択と要件がある。判定単位は「通常1単位として取引される単位」',source:'S10'},
 {id:'CT-DEPR-GUARD',name:'消耗品費などに入れた少額資産',stage:'通達（法基通7-5-1(6)）',info:true,corpOnly:true,dateKind:'―',target:'法人',note:'おおむね60万円以下の少額資産を消耗品費などで損金経理した額は「償却費として損金経理した金額」に含まれる。消耗品費にある＝償却の漏れ、とは判定しない',source:'S11'},
 {id:'CORP-SETTAI',name:'交際費等から除く飲食費',stage:'成立・施行済み',by:'tx',corpOnly:true,
  dateKind:'支出した日',target:'法人のみ',windows:[['','2024-03','1人5,000円以下'],['2024-04','','1人1万円以下']],
  requirement:'参加人数・参加者・保存すべき事項（5項目）。社内の者だけの飲食は除外の対象外。金額は法人の経理方式（税抜・税込）で判定',source:'S42'},
 {id:'CORP-SETTAI-SME',name:'中小法人の交際費の800万円定額控除・接待飲食費50%',stage:'成立・施行済み（期限つき）',by:'fy',corpOnly:true,
  dateKind:'事業年度の開始日（2014/4/1〜2027/3/31に開始）',target:'中小法人（期末の資本金で判定）',
  windows:[['2014-04','2027-03','中小法人なら適用し得る']],beforeStatus:'excluded',beforeText:'2014/4/1より前に開始した事業年度はこの表の対象外',afterStatus:'pending',afterText:'2027/4/1以後に開始する事業年度は、延長の法律を確認するまで判定しない',
  requirement:'延長の要望は未成立（2026/10/9 時点）',source:'S42、措法61の4'},
 {id:'CORP-BOEI',name:'防衛特別法人税',stage:'成立・施行済み（令和7年法律第13号）',by:'fy',corpOnly:true,
  dateKind:'事業年度の開始日（2026/4/1以後に開始）',target:'法人税を課される法人',
  windows:[['2026-04','','開始日の要件を満たします。法人税を課される法人は、税額が0でも申告が必要']],beforeStatus:'excluded',beforeText:'2026/4/1より前に開始した事業年度は対象外',
  requirement:'（基準法人税額−年500万円）×4%。1年に満たない事業年度は500万円を月数で按分。中間申告は2027/4/1以後に開始する事業年度から。基準法人税額は会計利益や最終の納付額ではない',source:'S45'},
 {id:'PIT-LOAN-RATE',name:'役員・使用人への貸付の利息（課税しない利率の目安）',stage:'成立・施行済み',info:true,dateKind:'貸付けを行った日の属する年',target:'役員・使用人に貸し付ける雇用者',
  note:'2026年中の貸付：1.3%。2022〜2025年：0.9%。2021年：1.0%。2018〜2020年：1.6%。借入金を転貸した場合はその借入金の利率。課税しなくてよい場合：災害・病気等の臨時の生活資金、合理的な貸付利率を定めた場合、利息の差額が年5,000円以下',source:'S20'},
 {id:'ACC-ASBJ27',name:'法人税等に関する会計基準（2026年改正）',stage:'公表済み・将来適用',info:true,dateKind:'事業年度の開始日',target:'基準を適用する会社（中小会計指針・要領を使う会社には一律に当てはめない）',
  note:'2028/4/1以後に開始する事業年度から適用。2026/7/7以後に開始する事業年度から早期適用できる。住民税均等割、事業税の付加価値割・資本割は「法人税等」に含めない',source:'S44、S43'},
 {id:'ACC-ASBJ34',name:'リースに関する会計基準',stage:'公表済み',info:true,dateKind:'事業年度の開始日',target:'基準を適用する会社',note:'2027/4/1以後に開始する事業年度から適用（2025/4/1以後に開始する事業年度から早期適用可）。科目名（地代家賃・リース料）だけで計上漏れとしない',source:'S28'},
 {id:'ACC-ASBJ29',name:'収益認識に関する会計基準',stage:'公表済み・適用中',info:true,dateKind:'事業年度の開始日',target:'基準を適用する会社',note:'2021/4/1以後に開始する事業年度から。中小会計指針・要領は取り込んでいない',source:'S27'},
 {id:'INFO-BOEI-SHOTOKU',name:'防衛特別所得税',stage:'成立・将来施行',info:true,dateKind:'年分',target:'個人',note:'2027年分以後。預金利息の源泉の合計税率は変わらない。判定ルールは変えず、説明用の情報にとどめる',source:'S21'},
 {id:'CT-RATE-CUT',name:'飲食料品の消費税率引下げ（2027/4/1〜2029/3/31 に1%）',stage:'改正案（未成立）',unused:true,dateKind:'―',target:'―',
  note:'法律として成立していないため、この画面の判定には使わない（2026/10/9 確認）',source:'S39'}
];
const monthOk=m=>/^\d{4}-(0[1-9]|1[0-2])$/.test(m||'');
const addMonths=(m,n)=>{const [y,mo]=m.split('-').map(Number),t=y*12+(mo-1)+n;return String(Math.floor(t/12)).padStart(4,'0')+'-'+String(t%12+1).padStart(2,'0');};
// 月 start を含む事業年度（会社の決算月から）。決算月が不正なら null
function fiscalYear(start,closingMonth){
 const c=Number(closingMonth);if(!monthOk(start)||closingMonth===null||closingMonth===undefined||closingMonth===''||!Number.isInteger(c)||c<1||c>12)return null;
 let end=null;for(let i=0;i<12;i++){const m=addMonths(start,i);if(Number(m.slice(5,7))===c){end=m;break;}}
 return {start:addMonths(end,-11),end};
}
// 対象期間 [start,end] に重なる課税期間・事業年度（法人）、暦年（個人）
function periodsFor(type,closingMonth,start,end){
 if(!monthOk(start)||!monthOk(end)||start>end)return null;
 // 年度の数に上限（MAX_PERIODS）。超えるときは黙って落とさず null（判定保留）にする
 if(type==='corp'){const first=fiscalYear(start,closingMonth);if(!first)return null;const out=[];for(let s=first.start;s<=end;s=addMonths(s,12)){if(out.length>=MAX_PERIODS)return null;out.push({start:s,end:addMonths(s,11)});}return out;}
 if(type==='individual'){const out=[];for(let y=Number(start.slice(0,4));y<=Number(end.slice(0,4));y++){if(out.length>=MAX_PERIODS)return null;out.push({start:y+'-01',end:y+'-12'});}return out;}
 return null;
}
const span=p=>`${p.start}〜${p.end}`;
// 月の区間 [a,b] に重なる window
const overlapping=(windows,a,b)=>windows.filter(([s,e])=>(!e||e>=a)&&(!s||s<=b));
const ORDER={possible:3,pending:2,info:1,excluded:0};
function judge(r,periods,start,end,type){
 const lines=[];let best=null;const put=(status,text)=>{lines.push(text);if(best===null||ORDER[status]>ORDER[best])best=status;};
 if(r.by==='tx'){ // 取引・取得の日：対象期間の月に重なる区分を、日付順に
  const first=r.windows[0][0],last=r.windows.at(-1)[1];
  const lo=(a,b)=>a<b?a:b,hi=(a,b)=>a>b?a:b;
  if(first&&start<first)put(r.beforeStatus||'excluded',`${start}〜${lo(end,addMonths(first,-1))}：この表の期間より前`);
  for(const [s,e,label]of overlapping(r.windows,start,end)){const a=s&&s>start?s:start,b=e&&e<end?e:end;put(r.sizeUnknown?'pending':'possible',`${a}〜${b}：${label}`);}
  if(last&&end>last)put(r.afterStatus||'excluded',`${hi(start,addMonths(last,1))}〜${end}：${r.afterText||'この表の期間より後'}`);
  if(r.sizeUnknown)lines.push('規模の要件はCSVから分からないため、結論は出しません。');
  return {status:best,message:lines.join('／')};
 }
 if(r.by==='fy'){ // 課税期間・事業年度の開始日
  for(const p of periods){
   const w=r.windows.find(([s,e])=>(!s||s<=p.start)&&(!e||p.start<=e));
   if(w)put('possible',`${span(p)}：${w[2]}`);
   else if(r.windows[0][0]&&p.start<r.windows[0][0])put(r.beforeStatus||'excluded',`${span(p)}：${r.beforeText||'この表の期間より前'}`);
   else put(r.afterStatus||'excluded',`${span(p)}：${r.afterText||'この表の期間より後'}`);
  }
  return {status:best,message:lines.join('／')};
 }
 if(r.by==='period'){ // 2割特例：課税期間が2026/9/30を含むか
  for(const p of periods){const has=p.start<='2026-09'&&'2026-09'<=p.end;put(has?'possible':'excluded',`${span(p)}：${has?'2026/9/30を含むため、要件を満たせば適用し得る':'2026/9/30を含まないため対象外'}`);}
  return {status:best,message:lines.join('／')};
 }
 if(r.by==='year'){ // 3割特例：個人の2027・2028年分
  for(const p of periods){const y=Number(p.start.slice(0,4)),ok=y===2027||y===2028;put(ok?'possible':'excluded',`${y}年分：${ok?'個人のインボイス発行事業者で要件を満たせば適用し得る':'対象外（2027年分・2028年分のみ）'}`);}
  return {status:best,message:lines.join('／')};
 }
 return {status:'info',message:r.note||''};
}

// 会社の区分（'corp'／'individual'。それ以外は未設定）・決算月・対象期間から、各制度の状態を返す
function assess({type,closingMonth,start,end,today}={}){
 const t=today||new Date().toISOString().slice(0,10);
 const days=Math.floor((Date.parse(t)-Date.parse(VERIFIED))/86400000);
 const known=type==='corp'||type==='individual';
 const periods=known?periodsFor(type,closingMonth,start,end):null;
 const items=[];const add=(rule,status,message)=>items.push({rule,status,message});
 for(const r of RULES){
  if(r.unused){add(r,'unused',r.note);continue;}
  if(!known){add(r,'pending','会社の区分（法人／個人）が未設定のため、判定しません。');continue;}
  if(r.corpOnly&&type!=='corp'){add(r,'excluded','法人のみの制度です。');continue;}
  if(r.id==='CT-3WARI'&&type!=='individual'){add(r,'excluded','法人は対象外です（個人のみ）。');continue;}
  if(r.info){add(r,'info',r.note||'');continue;}
  if(!periods){add(r,'pending',type==='corp'&&!fiscalYear(monthOk(start)?start:'2000-01',closingMonth)?'決算月が未設定のため、事業年度・課税期間を決められません。判定しません。':monthOk(start)&&monthOk(end)&&start<=end?`対象期間に重なる年度が${MAX_PERIODS}を超えるため、判定しません。`:'対象期間が未設定です。判定しません。');continue;}
  const j=judge(r,periods,start,end,type);add(r,j.status||'pending',j.message);
 }
 return {verified:VERIFIED,days,stale:days>STALE_DAYS,periods:periods||[],fiscalYear:periods?.[0]||null,items};
}
root.ReviewRules=Object.freeze({RULES,VERIFIED,STALE_DAYS,assess,fiscalYear,periodsFor});
if(typeof module!=='undefined')module.exports=root.ReviewRules;
})(typeof window!=='undefined'?window:globalThis);
