/* 自計化レビューのページ（file://）で動く。ページが「受け取れる」と知らせてきたときだけ、届いている資料の案内を出す。
   利用者が「受信トレイで確認」を押したときだけ、ページへ渡す。ほかの file:// のページでは何もしない。 */
(()=>{
let ready=false;
function banner(ob){
 let b=document.getElementById('jikeika-ext-banner');
 if(!b){b=document.createElement('div');b.id='jikeika-ext-banner';b.style.cssText='position:fixed;right:16px;top:16px;z-index:2147483646;max-width:420px;background:#fff;border:2px solid #2d6cdf;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.18);padding:14px 16px;font:14px sans-serif;color:#222';document.documentElement.appendChild(b);}
 b.replaceChildren();
 const t=document.createElement('div');t.style.cssText='font-weight:700;margin-bottom:6px';t.textContent=`拡張機能から資料が届いています（${ob.items.length}ファイル）`;
 const p=document.createElement('div');p.style.cssText='margin-bottom:10px';p.textContent=`freee の事業所：${ob.company}`;
 const msg=document.createElement('div');msg.id='jikeika-ext-msg';msg.style.cssText='color:#b00020;margin-bottom:8px;white-space:pre-wrap';
 const go=document.createElement('button');go.textContent='受信トレイで確認';go.style.cssText='background:#2d6cdf;color:#fff;border:0;border-radius:6px;padding:7px 14px;font-weight:700;cursor:pointer;margin-right:8px';
 const later=document.createElement('button');later.textContent='あとで';later.style.cssText='background:#eee;border:0;border-radius:6px;padding:7px 14px;cursor:pointer';
 later.onclick=()=>b.remove();
 go.onclick=async()=>{
  go.disabled=true;msg.textContent='';
  const r=await chrome.runtime.sendMessage({type:'outbox/take'});
  if(!r?.ok){msg.textContent=r?.reason||'送る資料が見つかりません';go.disabled=false;return;}
  const id=r.delivery.id;
  const onResult=async e=>{
   if(e.source!==window||e.data?.type!=='jikeika-ext/result'||e.data.id!==id)return;
   window.removeEventListener('message',onResult);
   if(e.data.ok){await chrome.runtime.sendMessage({type:'outbox/done',id});b.remove();}
   else{msg.textContent='受け取られませんでした：'+e.data.reason;go.disabled=false;}
  };
  window.addEventListener('message',onResult);
  window.postMessage(r.delivery,'*');
 };
 b.append(t,p,msg,go,later);
}
async function check(){const {outbox}=await chrome.storage.local.get('outbox');if(outbox)banner(outbox);}
window.addEventListener('message',e=>{if(e.source===window&&e.data?.type==='jikeika-ext/ready'&&e.data.version===1&&!ready){ready=true;check();}});
// ページが先に「受け取れる」と知らせ終えていることがあるので、こちらからも聞く（自計化レビュー以外のページは答えない）
window.postMessage({type:'jikeika-ext/hello',version:1},'*');
chrome.storage.onChanged.addListener((ch,area)=>{if(area==='local'&&ch.outbox){if(!ready)return;if(ch.outbox.newValue)banner(ch.outbox.newValue);else document.getElementById('jikeika-ext-banner')?.remove();}});
})();
