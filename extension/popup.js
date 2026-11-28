/* 一覧・了承の記録・送る。表示するのはファイル名・種類・事業所名・期間・件数・時刻だけ（金額などの中身は出さない）。 */
'use strict';
const $=s=>document.querySelector(s);
const el=(tag,props={},...kids)=>{const e=Object.assign(document.createElement(tag),props);e.append(...kids);return e;};
const fmt=iso=>new Date(iso).toLocaleString('ja-JP',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
async function get(k,d){const o=await chrome.storage.local.get(k);return o[k]??d;}
async function render(){
 const consent=await get('consent',null),items=await get('items',[]),outbox=await get('outbox',null);
 $('#state').textContent=consent?'動作中':'停止中（了承が未記録）';
 const cb=$('#consentBox');cb.replaceChildren();
 if(consent){
  cb.append(el('div',{},`顧問先の了承：${consent.date}　範囲：${consent.scope}`),el('button',{textContent:'了承の記録を取り消す',onclick:async()=>{await chrome.storage.local.remove('consent');render();}}));
 }else{
  const date=el('input',{type:'date',id:'cDate',value:new Date().toISOString().slice(0,10)}),scope=el('input',{type:'text',id:'cScope',value:'読み取りのみ。仕訳帳・月次BS・月次PL'});
  cb.append(el('h2',{},'使う前に：顧問先の了承を記録してください'),el('div',{className:'hint'},'了承を記録するまで、CSVを出力しても取り込みません。'),el('label',{},'了承した日 ',date),el('div',{},el('label',{},'範囲 ',scope)),
   el('button',{id:'cSave',textContent:'了承を記録する',onclick:async()=>{if(!date.value||!scope.value.trim())return;await chrome.storage.local.set({consent:{date:date.value,scope:scope.value.trim(),at:new Date().toISOString()}});render();}}));
 }
 const fresh=items.filter(x=>x.status==='new'),list=$('#list');list.replaceChildren();
 if(!fresh.length)list.append(el('div',{className:'small'},'まだありません。'));
 else{
  const t=el('table');t.append(el('tr',{},el('th'),el('th',{},'ファイル・種類'),el('th',{},'事業所'),el('th',{},'期間・件数'),el('th')));
  for(const x of fresh){
   const ck=el('input',{type:'checkbox',checked:!outbox||outbox.items.includes(x.id)});ck.dataset.id=x.id;
   t.append(el('tr',{},el('td',{},ck),el('td',{},x.name,el('div',{className:'small'},x.label)),el('td',{},x.company||el('span',{className:'small'},'（本文に名前なし）')),el('td',{},x.period||'',el('div',{className:'small'},`${x.rows}行・${fmt(x.at)}`)),
    el('td',{},el('button',{textContent:'外す',onclick:async()=>{const all=(await get('items',[])).filter(y=>y.id!==x.id);await chrome.storage.local.set({items:all});await chrome.runtime.sendMessage({type:'items/refresh'});render();}}))));
  }
  list.append(t);
 }
 $('#sendBtn').disabled=!fresh.length||!consent;
 const sm=$('#sendMsg');sm.className=outbox?'ok':'';sm.textContent=outbox?`送る準備ができています（${outbox.company}、${outbox.items.length}ファイル）。自計化レビューを開くと、受け取りの案内が出ます。`:'';
 const log=$('#log');log.replaceChildren();
 for(const x of items.filter(x=>x.status!=='new').slice(0,10))log.append(el('div',{className:'small'},`${fmt(x.at)}　${x.name}　${x.status==='sent'?'レビューへ送りました（'+fmt(x.sentAt)+'）':x.note||''}`));
 if(!log.children.length)log.append(el('div',{className:'small'},'まだありません。'));
}
$('#sendBtn').onclick=async()=>{
 const sm=$('#sendMsg');sm.className='err';
 const ids=[...document.querySelectorAll('#list input[type=checkbox]:checked')].map(c=>c.dataset.id);
 const items=(await get('items',[])).filter(x=>ids.includes(x.id));
 if(!items.length){sm.textContent='送る資料を選んでください';return;}
 if(items.length>10){sm.textContent='一度に送れるのは10ファイルまでです';return;}
 const names=[...new Set(items.map(x=>x.company).filter(Boolean))];
 if(names.length!==1){sm.textContent=names.length?`違う事業所の資料が混ざっています（${names.join('、')}）。1つの事業所の分だけを選んでください`:'事業所名の分かる資料（月次BS・PL）を1つ以上含めてください';return;}
 if(items.some(x=>x.kind==='journal'&&x.companies>1)){sm.textContent='複数の事業所が入った仕訳帳は送れません';return;}
 await chrome.storage.local.set({outbox:{id:crypto.randomUUID().replace(/-/g,''),company:names[0],items:ids,at:new Date().toISOString()}});
 render();
};
render();
