/* 「freee から直接読む」の画面。通信・ログイン・取得はすべて拡張機能の本体（background）が行い、ここは表示と入力だけ。 */
'use strict';
(()=>{
const box=document.getElementById('api');
const E=(tag,props={},...kids)=>{const e=Object.assign(document.createElement(tag),props);e.append(...kids);return e;};
const call=m=>chrome.runtime.sendMessage(m);
let info=null;
const err=t=>E('div',{className:'err',id:'apiErr'},t);
async function draw(extra){
 const st=await call({type:'api/status'});box.replaceChildren();
 const consent=(await chrome.storage.local.get('consent')).consent;
 if(!consent){box.append(E('div',{className:'small'},'上で顧問先の了承を記録すると使えます。'));return;}
 if(!st.client){
  box.append(E('div',{className:'hint'},'freee のアプリ（プライベートアプリ・権限は「参照」だけ）の Client ID と Client Secret を入れます。アプリのコールバックURLには、次のアドレスを登録してください。'),
   E('div',{className:'box'},E('code',{id:'apiRedirect'},st.redirect)));
  const id=E('input',{type:'text',id:'apiId',placeholder:'Client ID'}),sec=E('input',{type:'password',id:'apiSecret',placeholder:'Client Secret'});
  box.append(E('label',{},'Client ID',id),E('label',{},'Client Secret',sec),E('button',{id:'apiSave',className:'primary',textContent:'保存する',onclick:async()=>{const r=await call({type:'api/saveClient',client_id:id.value,client_secret:sec.value});if(!r.ok)return box.append(err(r.reason));draw();}}));
  return;
 }
 const job=st.job;
 if(job?.state==='running'){box.append(E('div',{className:'box',id:'apiJob'},`取得中：${job.company}　${job.step}（呼び出し ${job.calls}回）`),E('div',{className:'small'},'この画面を閉じても、取得は続きます。'));return;}
 if(job?.state==='done')box.append(E('div',{className:'ok',id:'apiJob'},`取得しました：${job.company}（${job.files}ファイル・呼び出し ${job.calls}回）。自計化レビューを開くと、受け取りの案内が出ます。`));
 if(job?.state==='error')box.append(E('div',{className:'err',id:'apiJob'},`止めました：${job.reason}`));
 if(!st.loggedIn){
  box.append(E('div',{className:'hint'},'ログイン画面で、取得する事業所を1つ選んで許可してください。'),
   E('div',{className:'row'},E('button',{id:'apiLogin',className:'primary',textContent:'freee にログイン',onclick:async()=>{const r=await call({type:'api/login'});if(!r.ok)return box.append(err(r.reason));draw();}}),
    E('button',{textContent:'Client ID を消す',onclick:async()=>{await call({type:'api/forget'});draw();}})));
  return;
 }
 if(!info||extra==='reload'){const r=await call({type:'api/companies'});if(!r.ok){box.append(err(r.reason));info=null;}else info=r;}
 if(info){
  box.append(E('div',{className:'small'},`このアプリが今つながっている事業所：${info.companies.length}社（${info.companies.map(c=>c.name).join('、')}）`));
  if(!info.company){box.append(err('ログインで1つの事業所だけを選んでください（「ログアウト」してから、もう一度ログイン）'));}
  else{
   const c=info.company,f=info.fiscal;
   const year=E('select',{id:'apiYear'},...info.years.map(y=>E('option',{value:y,textContent:`${y}年に始まる年度`,selected:f&&+f.start.slice(0,4)===y})));
   const tags=['partner','item','section'].map(t=>{const cb=E('input',{type:'checkbox',checked:true});cb.dataset.tag=t;return E('label',{style:'display:inline'},cb,{partner:'取引先',item:'品目',section:'部門'}[t]+'　');});
   const pr=E('input',{type:'checkbox',id:'apiPrior',checked:true}),cid=E('input',{type:'text',id:'apiConfirm',placeholder:'事業所ID',style:'width:120px'});
   box.append(E('div',{className:'box',id:'apiCompany'},E('div',{},'事業所名：',E('strong',{},c.name)),E('div',{},`事業所ID：${c.id}`),E('div',{},f?`会計年度：${f.start} 〜 ${f.end}（${f.months}か月）`:'会計年度：選んでください')),
    E('div',{className:'row'},'年度 ',year),E('div',{className:'row'},'月次BS・PL のタグ：',...tags),E('label',{},pr,' 前期の仕訳帳も取る'),
    E('div',{className:'row'},'正しければ事業所IDを入力：',cid),
    E('button',{id:'apiStart',className:'primary',textContent:'取得してレビューへ送る',onclick:async()=>{const r=await call({type:'api/start',confirmId:cid.value,year:+year.value,prior:pr.checked,tags:[...box.querySelectorAll('input[data-tag]:checked')].map(x=>x.dataset.tag)});if(!r.ok)return box.append(err(r.reason));draw();}}));
  }
 }
 box.append(E('div',{className:'warn'},'freee のプライベートアプリは、同時につなげるのが5事業所までです。レビューが終わった事業所は、freee の「マイアプリ一覧」でこのアプリを「連携解除」すると、別の事業所に入れ替えられます。'),
  E('div',{className:'row'},E('button',{textContent:'事業所を読み直す',onclick:()=>draw('reload')}),E('button',{id:'apiLogout',textContent:'ログアウト（別の事業所にする）',onclick:async()=>{await call({type:'api/logout'});info=null;draw();}})));
}
chrome.storage.onChanged.addListener((ch,area)=>{if(area==='local'&&(ch.apiJob||ch.consent))draw();});
draw();
})();
