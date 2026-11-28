/* v4.6 段階1：登録案を見て直す画面（拡張機能のページ）。freee には書かない。
   - 取得と案づくりは本体（background の api/proposals）が行い、結果を chrome.storage の proposalSet に置く。この画面はそれを読むだけ
   - 人の直しと状態は proposalEdits（事業所ごと）に保存する。明細の中身は保存し直さない
   - 摘要など freee から来た文字列は textContent でだけ出す（HTML として解釈しない） */
'use strict';
const PM=globalThis.ProposalsModel;
const $=s=>document.querySelector(s);
const E=(tag,props={},...kids)=>{const e=Object.assign(document.createElement(tag),props);e.append(...kids.filter(k=>k!==null&&k!==undefined&&k!==false));return e;};
const get=async(k,d)=>(await chrome.storage.local.get(k))[k]??d;
const yen=v=>Number(v).toLocaleString('ja-JP')+'円';
let set=null,rows=[],M=null,filter={level:'all',status:'all'},flash='',reviewer='',skipped=0;

async function load(){
 set=await get('proposalSet',null);reviewer=await get('reviewer','');
 if(set&&!(Date.parse(set.at)>=Date.now()-7*864e5)){await chrome.storage.local.remove(['proposalSet','proposalJob']);set=null;}   // 7日たった取得結果は使わない（本体も消す）
 if(!set){rows=[];M=null;return;}
 M=PM.masterLists(set.masters);rows=PM.build(set.proposals,set.masters,set.masters.walletables);
 const all=await get('proposalEdits',{});skipped=PM.restore(rows,all[set.company.id],M);
}
async function persist(){
 const all=await get('proposalEdits',{});all[set.company.id]=PM.saved(rows);await chrome.storage.local.set({proposalEdits:all});
}
const errBox=t=>t?E('div',{className:'err',id:'err'},t):null;

function viewStart(v,job){
 const id=E('input',{id:'confirmId',placeholder:'事業所ID',size:10});
 v.append(E('div',{className:'card'},E('h1',{},'登録案を作る'),
  E('p',{},'拡張機能でつないでいる freee の事業所から、未処理の明細と過去24か月の取引・マスタを読み（読み取りだけ）、明細ごとに科目・税区分・取引先の案を作ります。freee には何も書きません。'),
  E('p',{},'取り違え防止のため、ポップアップで確かめた事業所のIDを入れてください。'),
  E('div',{className:'row'},id,E('button',{className:'btn',id:'make',textContent:'読み取って案を作る',onclick:async e=>{e.target.disabled=true;const r=await chrome.runtime.sendMessage({type:'api/proposals',confirmId:id.value});flash=r?.ok?'':r?.reason||'始められませんでした';render();}})),
  job?.state==='running'?E('p',{id:'progress'},`読み取り中：${job.step}（API ${job.calls}回）`):null,
  job?.state==='error'?errBox(job.reason):null,errBox(flash)));
}

function selectFor(r,f){
 const s=E('select',{'aria-label':PM.LABEL[f]});
 s.append(E('option',{value:'',textContent:'（なし）'}),...M[f].map(x=>E('option',{value:String(x.id),textContent:x.name})));
 s.value=r.fields[f]==null?'':String(r.fields[f]);
 if((r.fields[f]??null)!==(r.suggested[f]??null))s.className='edited';
 s.onchange=async()=>{try{PM.setField(r,f,s.value,M);flash='';}catch(e){flash=e.message;}await persist();render();};
 return s;
}
function rowEl(r){
 const fields=PM.FIELDS.filter(f=>f==='account_item_id'||f==='tax_code'||f==='partner_id'||M[f].length);
 const why=E('ul',{className:'why'},...[...r.reasons,...r.notes].map(t=>E('li',{textContent:t})),
  r.spread.length>1?E('li',{textContent:'過去の分かれ方：'+r.spread.map(s=>`${s.names?.account||'?'}（${s.count}回）`).join('・')}):null,
  r.rule?E('li',{textContent:`自動登録ルール：${r.rule.description||'（条件なし）'}${r.rule.account?' → '+r.rule.account:''}`}):null);
 const act=(label,st)=>E('button',{textContent:label,onclick:async()=>{try{PM.setStatus(r,st,M,reviewer||null);flash='';}catch(e){flash=e.message;}await persist();render();}});
 return E('tr',{className:r.status},
  E('td',{},r.date,E('div',{className:'muted',textContent:r.wallet})),
  E('td',{className:'desc',textContent:r.description}),
  E('td',{className:'num'},(r.side==='income'?'入 ':'出 ')+yen(r.amount)),
  E('td',{},E('span',{className:'lv '+r.level,textContent:PM.LEVEL[r.level]})),
  E('td',{},...fields.map(f=>E('div',{},E('span',{className:'muted',textContent:PM.LABEL[f]+' '}),selectFor(r,f)))),
  E('td',{},why),
  E('td',{},E('div',{className:'st '+r.status,textContent:PM.STATUS[r.status]+(r.by?`（${r.by}）`:'')}),
   E('div',{className:'row'},r.status!=='checked'?act('確認','checked'):null,r.status!=='hold'?act('保留','hold'):null,r.status!=='open'?act('戻す','open'):null)));
}

function viewList(v,job){
 const s=PM.summary(rows),bulk=PM.bulkCheckable(rows,M).length;
 const who=E('input',{id:'reviewer',value:reviewer,placeholder:'確認する人の名前',size:14,onchange:async e=>{reviewer=e.target.value.trim().slice(0,40);await chrome.storage.local.set({reviewer});}});
 const sel=(key,opts)=>{const e=E('select',{},...opts.map(([v,t])=>E('option',{value:v,textContent:t})));e.value=filter[key];e.onchange=()=>{filter[key]=e.value;render();};return e;};
 v.append(E('div',{className:'card'},
  E('h1',{},`${set.company.name}（事業所ID ${set.company.id}）`),
  E('p',{},`明細 ${set.from} 〜 ${set.to}・作成 ${new Date(set.at).toLocaleString('ja-JP')}・API ${set.calls}回・過去の明細と取引の突き合わせ ${set.link.linked}/${set.link.txns}件（一意でない ${set.link.ambiguous}件は学習に使っていません）`),
  E('div',{className:'stats'},...[['未処理の明細',s.total],['高',s.byLevel.high],['中',s.byLevel.mid],['低',s.byLevel.low],['人が決める',s.byLevel.human],['直した',s.edited],['確認済み',s.byStatus.checked],['確認済みの合計',yen(s.checkedAmount)]].map(([k,n])=>E('div',{},E('b',{textContent:String(n)}),E('span',{textContent:k})))),
  skipped?E('p',{className:'err',textContent:`前に保存した直しのうち ${skipped}件は、明細が変わったかマスタにないため当てませんでした`}):null,
  E('div',{className:'row'},who,
   E('button',{className:'btn',id:'bulk',textContent:`「高」で直していない ${bulk}件をまとめて確認`,disabled:!bulk,onclick:async()=>{PM.bulkCheck(rows,M,reviewer||null);await persist();render();}}),
   E('button',{id:'csv',textContent:'CSVで保存',onclick:async()=>{const url=URL.createObjectURL(new Blob([PM.toCSV(rows,M)],{type:'text/csv'}));try{await chrome.downloads.download({url,filename:`登録案_${set.company.id}_${set.to}.csv`,saveAs:true});}finally{setTimeout(()=>URL.revokeObjectURL(url),60000);}}}),
   E('button',{id:'remake',textContent:'読み取り直す',onclick:async()=>{await chrome.storage.local.remove(['proposalSet','proposalJob']);await load();render();}}),
   E('button',{id:'drop',textContent:'取得結果を消す',title:'この PC に置いた明細の写しを消します（直しは ID と状態だけなので残ります）',onclick:async()=>{await chrome.storage.local.remove(['proposalSet','proposalJob']);await load();render();}}),
   sel('level',[['all','確度：すべて'],['high','高'],['mid','中'],['low','低'],['human','人が決める']]),
   sel('status',[['all','状態：すべて'],['open','未確認'],['checked','確認済み'],['hold','保留']])),
  E('p',{className:'muted',textContent:'「低」と「人が決める」はまとめて確認できません。1件ずつ見てください。確認済みの案を freee に登録する機能（段階2）はまだありません。'}),
  job?.state==='running'?E('p',{},`読み取り中：${job.step}`):null,errBox(flash)));
 const list=rows.filter(r=>(filter.level==='all'||r.level===filter.level)&&(filter.status==='all'||r.status===filter.status));
 v.append(E('table',{id:'list'},E('thead',{},E('tr',{},...['日付・口座','摘要','金額','確度','案（直せます）','理由','状態'].map(t=>E('th',{textContent:t})))),E('tbody',{},...list.map(rowEl))));
 if(!list.length)v.append(E('p',{className:'muted',textContent:'条件に合う明細はありません'}));
}

async function render(){
 const v=$('#view'),job=await get('proposalJob',null),y=window.scrollY;v.replaceChildren();
 if(!set)viewStart(v,job);else viewList(v,job);
 window.scrollTo(0,y);
}
chrome.storage.onChanged.addListener(async(ch,area)=>{if(area!=='local')return;if(ch.proposalSet){await load();render();}else if(ch.proposalJob)render();});
load().then(render);
