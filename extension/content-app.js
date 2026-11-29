/* 自計化レビューのページ（file://、または統合のホームから開いた自計化レビュー（127.0.0.1 のポート8000の /apps/jikeika-review）だけ）で動く。ページが「受け取れる」と知らせてきたときだけ、届いている資料の案内を出す。
   利用者が「受信トレイで確認」を押したときだけ、ページへ渡す。ほかの file:// のページでは何もしない。 */
(()=>{
let ready=false;
// 渡し先は同じページだけ（file:// は origin が null のため '*' しか書けない。http で開いたときはそのオリジンに限る）
const TARGET=location.protocol==='file:'?'*':location.origin;
const same=e=>e.source===window&&(location.protocol==='file:'||e.origin===location.origin);
function banner(ob){
 let b=document.getElementById('jikeika-ext-banner');
 if(!b){b=document.createElement('div');b.id='jikeika-ext-banner';b.style.cssText='position:fixed;right:18px;top:18px;z-index:2147483646;width:360px;background:linear-gradient(160deg,rgba(17,31,56,.96),rgba(7,13,26,.96));border:1px solid rgba(107,228,239,.4);border-radius:18px;box-shadow:0 0 0 1px rgba(107,228,239,.15),0 18px 50px rgba(0,0,0,.45),0 0 30px rgba(107,228,239,.18);padding:16px 18px;font:13px/1.55 Inter,"Noto Sans JP",sans-serif;color:#eaf1fc;backdrop-filter:blur(10px)';document.documentElement.appendChild(b);}
 b.replaceChildren();
 const eb=document.createElement('div');eb.style.cssText='font-size:10px;letter-spacing:.16em;color:#6be4ef;margin-bottom:4px';eb.textContent='REVIEW LINK · 受信';
 const t=document.createElement('div');t.style.cssText='font-weight:700;font-size:16px;margin-bottom:4px';t.textContent=`資料が届いています（${ob.items.length}ファイル）`;
 const p=document.createElement('div');p.style.cssText='color:#93a3bd;margin-bottom:12px';p.textContent=`freee の事業所：${ob.company}`;
 const msg=document.createElement('div');msg.id='jikeika-ext-msg';msg.style.cssText='color:#ff9fab;margin-bottom:8px;white-space:pre-wrap';
 const row=document.createElement('div');row.style.cssText='display:flex;gap:8px';
 const go=document.createElement('button');go.textContent='受信トレイで確認';go.style.cssText='flex:1;background:linear-gradient(135deg,#6be4ef,#72e4c0);color:#05172a;border:0;border-radius:12px;padding:10px 14px;font-weight:800;cursor:pointer;box-shadow:0 6px 20px rgba(107,228,239,.3)';
 const later=document.createElement('button');later.textContent='あとで';later.style.cssText='background:transparent;color:#eaf1fc;border:1px solid rgba(107,228,239,.3);border-radius:12px;padding:10px 14px;cursor:pointer';
 later.onclick=()=>b.remove();
 go.onclick=async()=>{
  go.disabled=true;msg.textContent='';
  const r=await chrome.runtime.sendMessage({type:'outbox/take'});
  if(!r?.ok){msg.textContent=r?.reason||'送る資料が見つかりません';go.disabled=false;return;}
  const id=r.delivery.id;
  const onResult=async e=>{
   if(!same(e)||e.data?.type!=='jikeika-ext/result'||e.data.id!==id)return;
   window.removeEventListener('message',onResult);
   if(e.data.ok){await chrome.runtime.sendMessage({type:'outbox/done',id});b.remove();}
   else{msg.textContent='受け取られませんでした：'+e.data.reason;go.disabled=false;}
  };
  window.addEventListener('message',onResult);
  window.postMessage(r.delivery,TARGET);
 };
 row.append(go,later);b.append(eb,t,p,msg,row);
}
async function check(){const {outbox}=await chrome.storage.local.get('outbox');if(outbox)banner(outbox);}
window.addEventListener('message',e=>{if(same(e)&&e.data?.type==='jikeika-ext/ready'&&e.data.version===1&&!ready){ready=true;check();}});
// ページが先に「受け取れる」と知らせ終えていることがあるので、こちらからも聞く（自計化レビュー以外のページは答えない）
window.postMessage({type:'jikeika-ext/hello',version:1},TARGET);
chrome.storage.onChanged.addListener((ch,area)=>{if(area==='local'&&ch.outbox){if(!ready)return;if(ch.outbox.newValue)banner(ch.outbox.newValue);else document.getElementById('jikeika-ext-banner')?.remove();}});
})();
