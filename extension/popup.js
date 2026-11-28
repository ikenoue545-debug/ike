/* Review Link（拡張機能の画面）。今やることを1つだけ出す。
   表示するのは事業所名・ファイルの種類・期間・件数・時刻だけ（金額などの中身は出さない）。通信・取得は本体（background）が行う。 */
'use strict';
const $=s=>document.querySelector(s);
const E=(tag,props={},...kids)=>{const e=Object.assign(document.createElement(tag),props);e.append(...kids.filter(k=>k!==null&&k!==undefined&&k!==false));return e;};
const call=m=>chrome.runtime.sendMessage(m);
const get=async(k,d)=>(await chrome.storage.local.get(k))[k]??d;
const fmt=iso=>new Date(iso).toLocaleString('ja-JP',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
const KIND={journal:'仕',monthlyBS:'BS',monthlyPL:'PL'};
let route='home',company=null,flash='',seq=0;

function steps(n){ // 1 了承 → 2 つなぐ → 3 事業所 → 4 取得 → 5 レビューへ
 $('#steps').replaceChildren(...[1,2,3,4,5].map(i=>E('span',{className:i<n?'done':i===n?'now':'',title:['了承','つなぐ','事業所','取得','レビューへ'][i-1]})));
}
const errBox=t=>t?E('div',{className:'err',id:'err'},t):null;
const back=(to='home')=>E('button',{className:'back',textContent:'← もどる',onclick:()=>go(to)});
function go(r){route=r;flash='';render();}

let lastKey='';
async function render(){
 const my=++seq;
 const consent=await get('consent',null),st=await call({type:'api/status'}),items=await get('items',[]),outbox=await get('outbox',null);
 if(my!==seq)return;   // 新しい描画が始まっていれば、古い方はやめる
 const fresh=items.filter(x=>x.status==='new'&&x.source!=='api');
 $('#state').className='pill'+(consent?' on':'');$('#stateText').textContent=consent?'動作中':'停止中';
 const v=$('#view');v.replaceChildren();
 // 画面が切り替わるときだけ、中身を下からふわっと出す（進み具合の更新では動かさない）
 const job0=st.job,key=!consent?'consent':job0?.state==='running'?'running':['settings','direct','csv'].includes(route)?route:outbox?'ready':'home';
 if(key!==lastKey){v.classList.remove('enter');void v.offsetWidth;v.classList.add('enter');lastKey=key;}
 $('#foot').replaceChildren(E('span',{},'読み取りのみ・外部送信なし'),E('span',{},'v'+chrome.runtime.getManifest().version));
 if(!consent)return viewConsent(v);
 const job=st.job;
 if(job?.state==='running')return viewRunning(v,job);
 if(route==='settings')return viewSettings(v,consent,st,items);
 if(route==='direct')return viewDirect(v,st,my);
 if(route==='csv')return viewCsv(v,fresh);
 if(outbox)return viewReady(v,outbox,job);
 if(job?.state==='error'&&route==='home'){flash=job.reason;}
 return viewHome(v,st,fresh);
}

function viewConsent(v){
 steps(1);
 const date=E('input',{type:'date',id:'cDate',value:new Date().toISOString().slice(0,10)}),scope=E('input',{type:'text',id:'cScope',value:'読み取りのみ。仕訳帳・月次BS・月次PL'});
 v.append(E('div',{className:'card'},E('div',{className:'eyebrow'},'Step 1'),E('h1',{},'はじめに、顧問先の了承を記録'),
  E('p',{},'記録するまで、この拡張機能は何も読み取りません。いつ・何の範囲で了承を得たかを残します。'),
  E('label',{className:'f'},'了承した日'),date,E('label',{className:'f'},'了承の範囲'),scope,E('div',{style:'height:12px'}),
  E('button',{className:'btn',id:'cSave',textContent:'記録してはじめる',onclick:async()=>{if(!date.value||!scope.value.trim())return;await chrome.storage.local.set({consent:{date:date.value,scope:scope.value.trim(),at:new Date().toISOString()}});go('home');}})));
}

function viewHome(v,st,fresh){
 steps(st.loggedIn?3:2);
 v.append(E('div',{className:'card'},E('div',{className:'eyebrow'},'Ready'),E('h1',{},'どの方法で資料を集めますか？'),E('p',{},'集めた資料は、自計化レビューの受信トレイにそのまま届きます。')),
  E('div',{className:'tiles'},
   E('button',{className:'tile',id:'goDirect',onclick:()=>go('direct')},E('span',{className:'ic'},'⚡'),E('span',{},E('b',{},'freee から直接読む'),E('small',{},'CSVの出力なし。ボタン1つで仕訳帳・月次BS・PL')),E('span',{className:'tag'},'おすすめ')),
   E('button',{className:'tile',id:'goCsv',onclick:()=>go('csv')},E('span',{className:'ic'},'⇩'),E('span',{},E('b',{},'出力したCSVを送る'),E('small',{},'freee で出力したCSVを自動で拾っています')),E('span',{className:fresh.length?'tag':'tag warn'},fresh.length?`${fresh.length}件`:'0件')),
   E('button',{className:'tile',id:'goProposals',onclick:()=>chrome.tabs.create({url:chrome.runtime.getURL('proposals.html')})},E('span',{className:'ic'},'✎'),E('span',{},E('b',{},'登録案を見て修正・登録（試作）'),E('small',{},'未処理の明細の科目・税区分の案。確認したものだけ freee へ')),E('span',{className:'tag'},'v4.6'))),
  ...(flash?[errBox(flash)]:[]));
 $('#state').onclick=()=>go('settings');
}

async function viewDirect(v,st,my){
 $('#state').onclick=()=>go('settings');
 v.append(back());
 if(!st.client){
  steps(2);
  const id=E('input',{type:'text',id:'apiId',placeholder:'Client ID',autocomplete:'off'}),sec=E('input',{type:'password',id:'apiSecret',placeholder:'Client Secret',autocomplete:'off'});
  v.append(E('div',{className:'card'},E('div',{className:'eyebrow'},'Step 2 · 初回だけ'),E('h1',{},'freee のアプリとつなぐ'),
   E('p',{},'freee の開発者ページで「プライベートアプリ」を作り、権限は会計の「参照」だけにします。コールバックURLに、下のアドレスを登録してください。'),
   E('div',{className:'code',id:'apiRedirect'},st.redirect),E('label',{className:'f'},'Client ID'),id,E('label',{className:'f'},'Client Secret'),sec,E('div',{style:'height:12px'}),
   E('button',{className:'btn',id:'apiSave',textContent:'保存する',onclick:async()=>{const r=await call({type:'api/saveClient',client_id:id.value,client_secret:sec.value});if(!r.ok){flash=r.reason;}render();}}),errBox(flash)));
  return;
 }
 if(!st.loggedIn){
  steps(2);
  v.append(E('div',{className:'card'},E('div',{className:'eyebrow'},'Step 2'),E('h1',{},'freee にログイン'),
   E('p',{},'freee の画面が開きます。レビューする事業所を1つ選んで「許可」してください。読み取りの権限だけを求めます。'),
   E('button',{className:'btn',id:'apiLogin',textContent:'freee にログイン',onclick:async e=>{e.target.disabled=true;e.target.textContent='ログイン中…';const r=await call({type:'api/login'});flash=r.ok?'':r.reason;company=null;render();}}),errBox(flash)));
  return;
 }
 steps(3);
 if(!company){v.append(E('div',{className:'card center'},E('p',{},'事業所を確かめています…')));const r=await call({type:'api/companies'});if(my!==seq)return;if(!r.ok){v.lastChild.replaceWith(E('div',{className:'card'},errBox(r.reason)));return;}company=r;return render();}
 const c=company.company,f=company.fiscal;
 if(!c){v.append(E('div',{className:'card'},E('h1',{},'事業所を1つにしてください'),E('p',{},'ログインで複数の事業所が選ばれています。ログアウトして、1つだけ選び直してください。'),E('button',{className:'btn ghost',id:'apiLogout',textContent:'ログアウト',onclick:async()=>{await call({type:'api/logout'});company=null;render();}})));return;}
 const year=E('select',{id:'apiYear'},...company.years.map(y=>E('option',{value:y,textContent:`${y}年に始まる年度`,selected:f&&+f.start.slice(0,4)===y})));
 const chip=(id,label,checked=true)=>{const i=E('input',{type:'checkbox',checked});i.dataset.tag=id;return E('label',{className:'chip'},i,label);};
 const prior=E('input',{type:'checkbox',id:'apiPrior',checked:true});
 const confirm=E('input',{type:'text',id:'apiConfirm',placeholder:`確認のため「${c.id}」と入力`,inputMode:'numeric'});
 const start=E('button',{className:'btn',id:'apiStart',textContent:'読み取ってレビューへ送る',disabled:true,onclick:async()=>{
  const r=await call({type:'api/start',confirmId:confirm.value,year:+year.value,prior:prior.checked,tags:[...v.querySelectorAll('input[data-tag]:checked')].map(x=>x.dataset.tag)});
  flash=r.ok?'':r.reason;render();}});
 confirm.oninput=()=>{start.disabled=!confirm.value.trim();};
 v.append(E('div',{className:'card',id:'apiCompany'},E('div',{className:'eyebrow'},'Step 3 · 取り違え防止'),
  E('div',{className:'company'},E('div',{className:'avatar'},c.name.slice(0,1)),E('div',{},E('b',{},c.name),E('small',{},`事業所ID ${c.id}`))),
  E('dl',{className:'kv'},E('dt',{},'会計年度'),E('dd',{},f?`${f.start} 〜 ${f.end}（${f.months}か月）`:'選んでください'),E('dt',{},'つながっている事業所'),E('dd',{},`${company.companies.length}社 / 5社まで`)),
  E('label',{className:'f'},'年度'),year,
  E('label',{className:'f'},'月次BS・PL の内訳'),E('div',{className:'chips'},chip('partner','取引先'),chip('item','品目'),chip('section','部門'),E('label',{className:'chip'},prior,'前期の仕訳帳も')),
  E('label',{className:'f'},'この事業所で正しければ、事業所IDを入力'),confirm,E('div',{style:'height:12px'}),start,errBox(flash)),
  E('div',{className:'note'},'freee のプライベートアプリは、同時につながる事業所が5つまで。レビューが終わったら freee の「マイアプリ一覧」で連携解除すると、別の事業所に入れ替えられます。'),
  E('div',{className:'row'},E('button',{className:'btn ghost',textContent:'事業所をもう一度確かめる',onclick:()=>{company=null;render();}}),E('button',{className:'btn ghost',id:'apiLogout',textContent:'別の事業所にする',onclick:async()=>{await call({type:'api/logout'});company=null;render();}})));
}

let lastP=0; // 前の描画の進み具合。新しい値まで、リングをなめらかに伸ばす
function ring(p){
 const r=64,c=2*Math.PI*r,off=c*(1-p);
 return `<svg width="150" height="150" viewBox="0 0 150 150"><defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#72e4c0"/><stop offset="1" stop-color="#6be4ef"/></linearGradient></defs><circle cx="75" cy="75" r="${r}" fill="none" stroke="rgba(147,163,189,.18)" stroke-width="10"/><circle cx="75" cy="75" r="${r}" fill="none" stroke="url(#g)" stroke-width="10" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${off}" style="filter:drop-shadow(0 0 6px rgba(107,228,239,.7));transition:stroke-dashoffset .8s cubic-bezier(.22,1,.36,1)"/></svg>`;
}
function viewRunning(v,job){
 steps(4);
 const p=job.total?Math.min(.99,job.calls/job.total):0;
 const box=E('div',{className:'ring'});box.innerHTML=ring(lastP);const arc=box.querySelectorAll('circle')[1],C=2*Math.PI*64;requestAnimationFrame(()=>requestAnimationFrame(()=>{arc.style.strokeDashoffset=C*(1-p);}));lastP=p;box.append(E('div',{className:'t'},E('div',{},E('b',{},Math.round(p*100)+'%'),E('small',{},`読み取り ${job.calls}回`))));
 v.append(E('div',{className:'card',id:'apiJob'},E('div',{className:'eyebrow'},'Step 4 · 読み取り中'),E('h1',{},job.company),box,E('div',{className:'step-now'},job.step),
  E('p',{className:'center',style:'margin-top:10px'},'この画面を閉じても、読み取りは続きます。')));
}
function viewReady(v,ob,job){
 steps(5);$('#state').onclick=()=>go('settings');
 const list=job?.state==='done'&&job.company===ob.company?job.list:null;
 v.append(E('div',{className:'card center',id:'apiJob'},E('div',{className:'done-ic'},'✓'),E('div',{className:'eyebrow'},'Step 5'),E('h1',{},'レビューへ送る準備ができました'),
  E('p',{},`${ob.company}・${ob.items.length}ファイル。自計化レビューを開くと、右上に「受信トレイで確認」が出ます。`),
  list?E('div',{className:'files',style:'text-align:left'},...list.map(f=>E('div',{className:'file'},E('span',{className:'k'},'✓'),E('span',{},f.name),E('small',{},`${f.rows}行`)))):null),
  E('button',{className:'btn ghost',textContent:'送るのをやめる',onclick:async()=>{await chrome.storage.local.remove('outbox');go('home');}}));
}

function viewCsv(v,fresh){
 steps(3);$('#state').onclick=()=>go('settings');
 v.append(back());
 const card=E('div',{className:'card'},E('div',{className:'eyebrow'},'CSV'),E('h1',{},'出力したCSV'),E('p',{},'freee でCSVを出力すると、仕訳帳・月次BS・PL だけがここに並びます（請求書などは拾いません）。'));
 if(!fresh.length)card.append(E('div',{className:'center',style:'padding:14px;color:var(--muted)'},'まだありません'));
 else card.append(E('div',{className:'files',id:'list'},...fresh.map(x=>{const ck=E('input',{type:'checkbox',checked:true});ck.dataset.id=x.id;
  return E('div',{className:'file'},ck,E('span',{},x.label+'　',E('small',{},`${x.company||'事業所名なし'}・${x.period||''}・${x.rows}行・${fmt(x.at)}`)),E('button',{className:'x',title:'外す',textContent:'✕',onclick:async()=>{const all=(await get('items',[])).filter(y=>y.id!==x.id);await chrome.storage.local.set({items:all});await call({type:'items/refresh'});render();}}));})));
 card.append(E('button',{className:'btn',id:'sendBtn',textContent:'選んだ資料をレビューへ送る',disabled:!fresh.length,onclick:send}),...(flash?[errBox(flash)]:[]));
 v.append(card);
}
async function send(){
 const ids=[...document.querySelectorAll('#list input[type=checkbox]:checked')].map(c=>c.dataset.id);
 const items=(await get('items',[])).filter(x=>ids.includes(x.id));
 const fail=t=>{flash=t;render();};
 if(!items.length)return fail('送る資料を選んでください');
 if(items.length>10)return fail('一度に送れるのは10ファイルまでです');
 const names=[...new Set(items.map(x=>x.company).filter(Boolean))];
 if(names.length!==1)return fail(names.length?`違う事業所の資料が混ざっています（${names.join('、')}）。1つの事業所の分だけを選んでください`:'事業所名の分かる資料（月次BS・PL）を1つ以上含めてください');
 if(items.some(x=>x.kind==='journal'&&x.companies>1))return fail('複数の事業所が入った仕訳帳は送れません');
 await chrome.storage.local.set({outbox:{id:crypto.randomUUID().replace(/-/g,''),company:names[0],items:ids,at:new Date().toISOString()}});
 go('home');
}

function viewSettings(v,consent,st,items){
 steps(0);$('#state').onclick=()=>go('home');
 v.append(back(),E('div',{className:'card'},E('div',{className:'eyebrow'},'Settings'),E('h1',{},'設定と記録'),
  E('dl',{className:'kv'},E('dt',{},'顧問先の了承'),E('dd',{},`${consent.date}（${consent.scope}）`),E('dt',{},'freee のアプリ'),E('dd',{},st.client?(st.loggedIn?'つないでいます':'Client ID 保存済み'):'未設定')),
  E('div',{className:'row'},E('button',{className:'btn ghost',textContent:'了承の記録を取り消す',onclick:async()=>{await chrome.storage.local.remove('consent');go('home');}}),
   st.client?E('button',{className:'btn ghost',id:'apiForget',textContent:'Client ID・トークンを消す',onclick:async()=>{await call({type:'api/forget'});company=null;go('home');}}):null)),
  E('div',{className:'card'},E('div',{className:'eyebrow'},'History'),E('h1',{},'取得の記録'),
   E('div',{className:'log',id:'log'},...(items.filter(x=>x.status!=='new').slice(0,20).map(x=>E('div',{},`${fmt(x.at)}　${x.label||x.name}　${x.status==='sent'?'→ レビューへ送りました':x.note||''}`))),items.some(x=>x.status!=='new')?null:E('div',{},'まだありません'))));
}

chrome.storage.onChanged.addListener((ch,area)=>{if(area==='local'&&(ch.apiJob||ch.consent||ch.outbox||ch.items))render();});
render();
