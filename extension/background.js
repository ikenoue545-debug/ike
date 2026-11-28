/* 拡張機能の本体（service worker）。
   - 利用者が freee で自分でCSVを出力したとき（ダウンロードが終わったとき）だけ動く。定期的な取得・画面の自動操作はしない。
   - 取り込むのは、freee のドメインからの、仕訳帳・月次推移のCSVだけ。了承の記録がなければ何もしない。
   - 通信は、そのCSVをもう一度読む1回だけ（freee のドメインのみ）。外部への送信はしない。 */
import './classify.js';
import * as FA from './api.js';
const C=globalThis.JikeikaClassify;
const MAX_BYTES=12*1024*1024,KEEP=30,KEEP_DAYS=7;
const hostPatterns=()=>(chrome.runtime.getManifest().host_permissions||[]).map(p=>{const m=p.match(/^(https?):\/\/(\*\.)?([^/*]+)\/\*$/);return m&&{scheme:m[1],any:!!m[2],host:m[3]};}).filter(Boolean);
function allowedUrl(u){
 let url;try{url=new URL(u);}catch{return false;}
 return hostPatterns().some(p=>url.protocol===p.scheme+':'&&(url.hostname===p.host||p.any&&url.hostname.endsWith('.'+p.host)));
}
async function get(k,d){const o=await chrome.storage.local.get(k);return o[k]??d;}
async function setItems(items){
 const cut=Date.now()-KEEP_DAYS*864e5;
 items=items.filter(it=>Date.parse(it.at)>=cut).slice(0,KEEP);
 await chrome.storage.local.set({items});
 const n=items.filter(it=>it.status==='new').length;
 await chrome.action.setBadgeText({text:n?String(n):''});
 return items;
}
async function record(entry){const items=await get('items',[]);items.unshift(entry);return setItems(items);}
const base=p=>String(p||'').split(/[\\/]/).pop();

export async function ingest(it){
 if(!it||it.state!=='complete'||it.error)return {ok:false,reason:'not-complete'};
 const url=it.finalUrl||it.url;
 let urlName='';try{urlName=decodeURIComponent(new URL(url).pathname.split('/').pop()||'');}catch{}
 // 保存したファイル名を優先し、なければ（名前が付け替えられたときなど）URL のファイル名・種類で判断する
 const name=[base(it.filename),urlName].find(n=>/\.csv$/i.test(n))||(/^text\/csv\b/i.test(it.mime||'')?(urlName||'freee.csv').replace(/(\.csv)?$/i,'.csv'):'');
 if(!name)return {ok:false,reason:'not-csv'};
 const fromFreee=allowedUrl(url)||allowedUrl(it.referrer||'');
 if(!fromFreee)return {ok:false,reason:'not-freee'};   // freee 以外のダウンロードは見ない（記録もしない）
 if(!await get('consent',null)){await record({id:crypto.randomUUID(),name,at:new Date().toISOString(),status:'skipped',note:'了承が記録されていないため取り込みませんでした'});return {ok:false,reason:'no-consent'};}
 if((it.fileSize||it.totalBytes||0)>MAX_BYTES){await record({id:crypto.randomUUID(),name,at:new Date().toISOString(),status:'skipped',note:'12MBを超えるため取り込みませんでした'});return {ok:false,reason:'too-big'};}
 if(!allowedUrl(url)){await record({id:crypto.randomUUID(),name,at:new Date().toISOString(),status:'skipped',note:'中身を読めませんでした（freee 以外の場所からのダウンロード）。受信トレイに手で入れてください'});return {ok:false,reason:'unreadable'};}
 let text;
 try{const r=await fetch(url,{credentials:'include',redirect:'error',cache:'no-store'});if(!r.ok)throw Error(String(r.status));const b=new Uint8Array(await r.arrayBuffer());if(b.length>MAX_BYTES)throw Error('size');text=C.decode(b);}
 catch{await record({id:crypto.randomUUID(),name,at:new Date().toISOString(),status:'skipped',note:'中身を読めませんでした。受信トレイに手で入れてください'});return {ok:false,reason:'fetch'};}
 const c=C.classify(text);
 if(!c)return {ok:false,reason:'not-target'};   // 仕訳帳・月次推移以外は扱わない
 const sha=await C.sha256(text);
 const items=await get('items',[]);
 if(items.some(x=>x.sha256===sha&&x.status==='new'))return {ok:false,reason:'duplicate'};
 await record({id:crypto.randomUUID(),name,at:new Date().toISOString(),status:'new',sha256:sha,bytes:text.length,text,...c});
 return {ok:true,kind:c.kind};
}
globalThis.jikeikaIngest=ingest;   // テストから呼ぶための入口（同じ処理）

chrome.downloads.onChanged.addListener(async d=>{
 if(d.state?.current!=='complete')return;
 const [it]=await chrome.downloads.search({id:d.id});
 try{await ingest(it);}catch{}
});

chrome.runtime.onMessage.addListener((msg,sender,send)=>{
 (async()=>{
  if(sender.id!==chrome.runtime.id)return send({ok:false});
  if(msg?.type==='outbox/take'){   // ページの受け口へ渡す中身。送る直前に組み立てる
   const ob=await get('outbox',null);if(!ob)return send({ok:false});
   const items=await get('items',[]);const files=ob.items.map(id=>items.find(x=>x.id===id)).filter(x=>x&&x.text);
   if(files.length!==ob.items.length)return send({ok:false,reason:'送る予定のファイルの一部が見つかりません。拡張機能で選び直してください'});
   return send({ok:true,delivery:{type:'jikeika-ext/delivery',version:1,id:ob.id,
    envelope:{company:ob.company,source:'拡張機能（ダウンロード検知）',extVersion:chrome.runtime.getManifest().version,format:1,at:ob.at,files:files.map(f=>({name:f.name,sha256:f.sha256,kind:f.kind,period:f.period,rows:f.rows}))},
    files:files.map(f=>({name:f.name,text:f.text}))}});
  }
  if(msg?.type==='outbox/done'){   // 受け取られたら、中身を消して記録だけ残す
   const ob=await get('outbox',null);if(!ob||ob.id!==msg.id)return send({ok:false});
   const items=(await get('items',[])).map(x=>ob.items.includes(x.id)?{...x,text:undefined,status:'sent',sentAt:new Date().toISOString()}:x);
   await setItems(items);await chrome.storage.local.remove('outbox');return send({ok:true});
  }
  if(typeof msg?.type==='string'&&msg.type.startsWith('api/'))return send(await apiMessage(msg));
  if(msg?.type==='items/refresh'){await setItems(await get('items',[]));return send({ok:true});}
  send({ok:false});
 })();
 return true;
});

/* ---------- freee の公式 API から直接読む ---------- */
const DIMS=['partner','item','section'];
let job=null;
async function setJob(j){job=j;await chrome.storage.local.set({apiJob:j});}
async function apiMessage(msg){
 try{
  if(msg.type==='api/status'){const c=await get('apiClient',null),t=await get('apiToken',null);return {ok:true,client:!!c,clientId:c?.client_id||'',loggedIn:!!t?.refresh,redirect:FA.redirectUri(),job:await get('apiJob',null)};}
  if(msg.type==='api/saveClient'){
   const id=String(msg.client_id||'').trim(),sec=String(msg.client_secret||'').trim();
   if(!/^[\x21-\x7e]{4,200}$/.test(id)||!/^[\x21-\x7e]{4,400}$/.test(sec))return {ok:false,reason:'Client ID と Client Secret を確かめてください'};
   await chrome.storage.local.set({apiClient:{client_id:id,client_secret:sec}});return {ok:true};
  }
  if(msg.type==='api/forget'){await chrome.storage.local.remove(['apiClient','apiToken','apiJob','apiCompany']);return {ok:true};}
  if(!await get('consent',null))return {ok:false,reason:'先に顧問先の了承を記録してください'};
  if(msg.type==='api/login'){await FA.login();return {ok:true};}
  if(msg.type==='api/logout'){await chrome.storage.local.remove(['apiToken','apiCompany']);return {ok:true};}
  if(msg.type==='api/companies'){
   // このログインで見られる事業所（＝このアプリが今つながっている事業所）。名前とIDだけ
   const list=await FA.companies();
   if(list.length!==1)return {ok:true,companies:list};
   const d=await FA.companyDetail(list[0].id);let fy=null;try{fy=FA.fiscalRange(d,msg.year||null);}catch(e){if(!(e instanceof FA.Stop))throw e;}
   await chrome.storage.local.set({apiCompany:d});
   return {ok:true,companies:list,company:{id:d.id,name:d.name},fiscal:fy?{start:fy.target.start_date,end:fy.target.end_date,months:fy.months.length,prior:!!fy.prior}:null,years:[...new Set(d.fiscal_years.map(f=>+f.start_date.slice(0,4)))].sort()};
  }
  if(msg.type==='api/start'){
   if(job?.state==='running')return {ok:false,reason:'取得の途中です'};
   const d=await get('apiCompany',null);
   if(!d)return {ok:false,reason:'先に事業所を確かめてください'};
   if(String(msg.confirmId).trim()!==String(d.id))return {ok:false,reason:'事業所IDが一致しないため、取得しませんでした'};
   const tags=(msg.tags||DIMS).filter(t=>DIMS.includes(t));if(!tags.length)return {ok:false,reason:'タグを1つ以上選んでください'};
   runJob(d,msg.year?+msg.year:null,tags,msg.prior!==false);
   return {ok:true};
  }
  return {ok:false,reason:'不明な操作です'};
 }catch(e){return {ok:false,reason:e instanceof FA.Stop||e instanceof globalThis.JikeikaConvert.ConvertError?e.message:'想定外のエラー（'+(e?.name||'Error')+'）'};}
}
async function runJob(company,year,tags,prior){
 const started=new Date().toISOString();
 let total=0;try{const f=FA.fiscalRange(company,year);total=((prior&&f.prior)?2:1)*3+tags.length*(2*f.months.length+1);}catch{}
 await setJob({state:'running',company:company.name,companyId:company.id,step:'準備',calls:0,total,at:started});
 const progress=async step=>{await setJob({...job,step,calls:FA.calls});};
 try{
  const r=await FA.fetchAll({company,year,tags,prior},progress);
  const at=new Date().toISOString(),ids=[];
  const items=(await get('items',[])).filter(x=>!(x.status==='new'&&x.source==='api'&&x.company===company.name));   // 同じ事業所の前回の取得（未送信）は置き換える
  for(const f of r.files){const id=crypto.randomUUID();ids.push(id);items.unshift({id,name:f.name,at,status:'new',source:'api',sha256:await C.sha256(f.text),bytes:f.text.length,text:f.text,kind:f.kind,label:f.label,company:company.name,period:f.period,rows:f.rows});}
  await setItems(items);
  await chrome.storage.local.set({outbox:{id:crypto.randomUUID().replace(/-/g,''),company:company.name,items:ids,at}});
  await setJob({state:'done',company:company.name,companyId:company.id,step:'完了',calls:r.calls,total:r.calls,summary:r.summary,files:r.files.length,list:r.files.map(f=>({name:f.label,rows:f.rows})),at});
 }catch(e){
  const reason=e instanceof FA.Stop||e instanceof globalThis.JikeikaConvert.ConvertError?e.message:'想定外のエラー（'+(e?.name||'Error')+'）';
  await setJob({state:'error',company:company.name,companyId:company.id,step:job?.step||'',calls:FA.calls,reason,at:new Date().toISOString()});
 }
}
