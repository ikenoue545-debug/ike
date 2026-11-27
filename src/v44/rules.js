/* v4.4b S2（F02 の第一段）：制度ルール表と、会社ごとの「制度の確認」。
 *
 * 表の値は v4.4 設計書 §1.5.1（2026-10-09 に一次資料で再確認）から写したもの。出典の記号（S25 など）は設計書 §5 の出典一覧を指す。
 * 判定の基準日は各制度が定める日（課税期間・事業年度の開始日・年分・取得日など）。今日の日付や仕訳日では決めない。
 * この第一段は「表示だけ」：会社の区分・決算月・対象期間から、各制度が適用し得るか／対象外か／判定保留かを示す。既存の判定（v4.3 の LAW）は変えない。
 *   - 改正案（未成立）のルールは判定に使わない
 *   - 設定がない（法人／個人・決算月）ときは結論を出さず判定保留
 *   - 確認日から180日を過ぎたら、制度の再確認を促す
 */
(function(root){
'use strict';
const VERIFIED='2026-10-09',STALE_DAYS=180;
const RULES=[
 {id:'CT-INV-RATIO',name:'適格請求書発行事業者以外からの課税仕入れの経過措置（控除割合）',stage:'成立・施行済み',dateKind:'課税仕入れを行った日（商品は引渡日、役務は全部完了日。支払日・請求日ではない）',target:'事業者（本則課税で税額に影響）',
  periods:[['2023-10-01','2026-09-30','80%'],['2026-10-01','2028-09-30','70%'],['2028-10-01','2030-09-30','50%'],['2030-10-01','2031-09-30','30%']],after:'2031-10-01以後：なし',requirement:'区分記載請求書等と同様の請求書等の保存と、帳簿への「経過措置の適用を受ける旨」の記載',source:'S25、Q113、Q113-3'},
 {id:'CT-INV-CAP',name:'上の経過措置の相手方別の上限',stage:'成立・施行済み',dateKind:'課税期間の開始日',target:'事業者',
  note:'開始日が2024/10/1〜2026/9/30の課税期間：10億円。2026/10/1以後に開始する課税期間：1億円。同じ相手方の名寄せが必要（タグ名だけで同一人と決めない）',source:'Q113（注）'},
 {id:'CT-2WARI',name:'2割特例',stage:'成立・施行済み',dateKind:'課税期間が2026/9/30を含むか',target:'法人・個人（免税事業者が登録で課税事業者になった期間など）',
  requirement:'基準期間の課税売上高1,000万円超など、登録以外の理由で課税事業者になる期間は不可',source:'S25'},
 {id:'CT-3WARI',name:'3割特例',stage:'成立・将来施行',dateKind:'年分（2027年分・2028年分）',target:'個人のインボイス発行事業者のみ（法人は不可）',
  requirement:'問115-2 の①〜⑧（基準期間の課税売上高1,000万円超、課税期間の短縮など）。事前の届出は不要で、申告書に付記',source:'S25、Q115-2'},
 {id:'CT-SHOGAKU',name:'少額特例（税込1万円未満の課税仕入れは帳簿だけの保存で控除）',stage:'成立・施行済み',dateKind:'課税仕入れを行った日（2023/10/1〜2029/9/30）',target:'基準期間の課税売上高1億円以下、または特定期間の課税売上高5,000万円以下',
  requirement:'判定単位は一回の取引（商品ごとでも月まとめでもない）',source:'S26、Q112'},
 {id:'IT-SHOKYAKU-40',name:'少額減価償却資産の取得価額の特例',stage:'成立・施行済み',dateKind:'取得等をした日（金額の基準）。損金・必要経費は事業の用に供した年度',target:'法人：青色申告の中小企業者等。個人：一定の青色申告者',
  periods:[['2006-04-01','2026-03-31','30万円未満'],['2026-04-01','2029-03-31','40万円未満']],after:'2029/4/1以後の取得：延長の法律を確認するまで判定しない',requirement:'年300万円まで。法人は損金経理と別表16(7)。10万円未満・一括償却などとは重ねて使えない',source:'S09、S10'},
 {id:'CORP-SETTAI',name:'交際費等から除く飲食費',stage:'成立・施行済み',dateKind:'支出した日',target:'法人のみ',
  periods:[['','2024-03-31','1人5,000円以下'],['2024-04-01','','1人1万円以下']],requirement:'参加人数・参加者・保存すべき事項。社内の者だけの飲食は除外の対象外。金額は法人の経理方式（税抜・税込）で判定',source:'S42'},
 {id:'CORP-SETTAI-SME',name:'中小法人の交際費の800万円定額控除・接待飲食費50%',stage:'成立・施行済み（期限つき）',dateKind:'事業年度の開始日（2014/4/1〜2027/3/31に開始）',target:'中小法人（期末の資本金で判定）',
  requirement:'2027/4/1以後に開始する事業年度は、延長の法律を確認するまで判定しない',source:'S42、措法61の4'},
 {id:'CORP-BOEI',name:'防衛特別法人税',stage:'成立・施行済み',dateKind:'事業年度の開始日（2026/4/1以後に開始）',target:'法人税を課される法人',
  requirement:'（基準法人税額−年500万円）×4%。税額が0でも申告が必要。中間申告は2027/4/1以後に開始する事業年度から',source:'S45'},
 {id:'PIT-LOAN-RATE',name:'役員・使用人への貸付の利息（課税しない利率の目安）',stage:'成立・施行済み',dateKind:'貸付けを行った日の属する年',target:'役員・使用人に貸し付ける雇用者',
  note:'2026年中の貸付：1.3%。2022〜2025年：0.9%。2021年：1.0%。2018〜2020年：1.6%',source:'S20'},
 {id:'CT-RATE-CUT',name:'飲食料品の消費税率引下げ（2027/4/1〜2029/3/31 に1%）',stage:'改正案（未成立）',dateKind:'―',target:'―',
  note:'法律として成立していないため、この画面の判定には使わない（2026/10/9 確認）',source:'S39',unused:true}
];
const monthOk=m=>/^\d{4}-(0[1-9]|1[0-2])$/.test(m||'');
const addMonths=(m,n)=>{const [y,mo]=m.split('-').map(Number),t=y*12+(mo-1)+n;return String(Math.floor(t/12)).padStart(4,'0')+'-'+String(t%12+1).padStart(2,'0');};
// 対象期間の開始月を含む事業年度（会社の決算月から）。決算月がなければ null
function fiscalYear(start,closingMonth){
 const c=Number(closingMonth);if(!monthOk(start)||!Number.isInteger(c)||c<1||c>12)return null;
 let end=null;for(let i=0;i<12;i++){const m=addMonths(start,i);if(Number(m.slice(5,7))===c){end=m;break;}}
 return {start:addMonths(end,-11),end};
}
const ym=d=>String(d||'').slice(0,7);
// 会社の区分（corp／individual／''）・決算月・対象期間から、各制度の状態を返す
function assess({type,closingMonth,start,end,today}={}){
 const t=today||new Date().toISOString().slice(0,10);
 const days=Math.floor((Date.parse(t)-Date.parse(VERIFIED))/86400000);
 const corp=type==='corp',indiv=type==='individual';
 // 消費税の課税期間・法人の事業年度（法人は事業年度、個人は暦年）。設定がなければ null
 const fy=corp?fiscalYear(start,closingMonth):indiv&&monthOk(start)?{start:start.slice(0,4)+'-01',end:start.slice(0,4)+'-12'}:null;
 const out=[];
 const add=(rule,status,message)=>out.push({rule,status,message});
 for(const r of RULES){
  if(r.unused){add(r,'unused',r.note);continue;}
  if(!type){add(r,'pending','会社の区分（法人／個人）が未設定のため、判定しません。');continue;}
  switch(r.id){
   case 'CT-2WARI':{
    if(!fy){add(r,'pending','決算月が未設定のため、課税期間を決められません。');break;}
    const has=fy.start<='2026-09'&&'2026-09'<=fy.end;
    add(r,has?'possible':'excluded',has?`課税期間（${fy.start}〜${fy.end}）が2026/9/30を含むため、要件を満たせば適用し得ます（登録以外の理由で課税事業者の期間は不可）。`:`課税期間（${fy.start}〜${fy.end}）が2026/9/30を含まないため、対象外です。`);break;}
   case 'CT-3WARI':{
    if(corp){add(r,'excluded','法人は対象外です（個人のみ）。');break;}
    const y=Number((fy?.start||'').slice(0,4)),ok=y===2027||y===2028;
    add(r,ok?'possible':'excluded',ok?`${y}年分は、個人のインボイス発行事業者で要件を満たせば適用し得ます。`:`${y||'対象'}年分は対象外です（2027年分・2028年分のみ）。`);break;}
   case 'CORP-BOEI':{
    if(!corp){add(r,'excluded','法人のみの制度です。');break;}
    if(!fy){add(r,'pending','決算月が未設定のため、事業年度の開始日を決められません。');break;}
    add(r,fy.start>='2026-04'?'possible':'excluded',fy.start>='2026-04'?`事業年度の開始（${fy.start}）が2026/4/1以後のため対象です（税額が0でも申告が必要）。`:`事業年度の開始（${fy.start}）が2026/4/1より前のため対象外です。`);break;}
   case 'CORP-SETTAI-SME':{
    if(!corp){add(r,'excluded','法人のみの制度です。');break;}
    if(!fy){add(r,'pending','決算月が未設定のため、事業年度の開始日を決められません。');break;}
    if(fy.start>'2027-03')add(r,'pending',`事業年度の開始（${fy.start}）が2027/4/1以後のため、延長の法律を確認するまで判定しません。`);
    else add(r,'possible',`事業年度の開始（${fy.start}）が2027/3/31以前のため、中小法人なら適用し得ます。`);break;}
   case 'CORP-SETTAI':{
    if(!corp){add(r,'excluded','法人のみの制度です。');break;}
    add(r,'possible','支出した日で基準が変わります（2024/4/1以後は1人1万円以下）。');break;}
   case 'CT-INV-RATIO':case 'IT-SHOKYAKU-40':{
    if(!monthOk(start)||!monthOk(end)){add(r,'pending','対象期間が未設定です。');break;}
    const hits=r.periods.filter(([a,b])=>(!b||ym(b)>=start)&&(!a||ym(a)<=end)).map(p=>p[2]);
    const past=r.after&&r.id==='IT-SHOKYAKU-40'&&end>='2029-04';
    const cross=hits.length>1;
    add(r,past?'pending':'possible',(hits.length?`対象期間の${r.id==='IT-SHOKYAKU-40'?'取得':'課税仕入れ'}に使う基準：${hits.join('→')}。`:'')+(cross?'対象期間の途中で基準が切り替わるため、取引ごとの日付で判定します。':'')+(past?r.after+'。':''));break;}
   case 'CT-SHOGAKU':{
    if(!monthOk(end)){add(r,'pending','対象期間が未設定です。');break;}
    add(r,'pending',(end>='2029-10'?'2029/10/1以後の課税仕入れは対象外です。':'2029/9/30までの課税仕入れが対象です。')+'規模の要件（基準期間の課税売上高1億円以下など）はCSVから分からないため、判定しません。');break;}
   default:add(r,'info',r.note||'');
  }
 }
 return {verified:VERIFIED,days,stale:days>STALE_DAYS,fiscalYear:fy,items:out};
}
root.ReviewRules=Object.freeze({RULES,VERIFIED,STALE_DAYS,assess,fiscalYear});
if(typeof module!=='undefined')module.exports=root.ReviewRules;
})(typeof window!=='undefined'?window:globalThis);
