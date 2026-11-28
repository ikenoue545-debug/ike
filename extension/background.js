/* 拡張機能の本体（service worker）。
   - 利用者が freee で自分でCSVを出力したとき（ダウンロードが終わったとき）だけ動く。定期的な取得・画面の自動操作はしない。
   - 取り込むのは、freee のドメインからの、仕訳帳・月次推移のCSVだけ。了承の記録がなければ何もしない。
   - 通信は、そのCSVをもう一度読む1回だけ（freee のドメインのみ）。外部への送信はしない。 */
import './classify.js';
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
  if(msg?.type==='items/refresh'){await setItems(await get('items',[]));return send({ok:true});}
  send({ok:false});
 })();
 return true;
});
