/* v4.5（試作）拡張機能からの受け口：freee で利用者が出力したCSVを、拡張機能がこのページへ渡す。
   - 受け取るのは、同じページの中の拡張機能（コンテンツスクリプト）からの window.postMessage だけ（e.source===window）。
   - 中身は受信トレイ（ReviewInbox.receive）に「ファイルとして渡すだけ」。種類・期間・前回との違いの判定と反映は、すべて受信トレイが行う。
   - 渡す前に確かめること：形式の版、ファイルの数・大きさ・名前、指紋（SHA-256）が中身と一致すること、
     freee の事業所名と、開いている会社の対応（初回は利用者が確認して登録。登録と違えば渡さない）。
   - 外部への送信はしない。保存するのは「事業所名 → 会社」の対応だけ（このブラウザの localStorage）。 */
(function(root){
'use strict';
const doc=root.document;if(!doc||!root.crypto?.subtle)return;
const TYPE='jikeika-ext/delivery',VERSION=1,MAX_FILES=10,MAX_BYTES=12*1024*1024,MAP_KEY='jikeika-ext-company-map-v1';
const A=()=>root.ReviewAppBridge,W=()=>root.ReviewWorkspace;
const keyText=v=>String(v??'').normalize('NFKC').replace(/[\s　]/g,'');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const loadMap=()=>{try{const m=JSON.parse(root.localStorage.getItem(MAP_KEY)||'{}');return m&&typeof m==='object'?m:{};}catch{return {};}};
const saveMap=m=>{try{root.localStorage.setItem(MAP_KEY,JSON.stringify(m));}catch{}};
const reply=(id,ok,reason,extra)=>root.postMessage({type:'jikeika-ext/result',version:VERSION,id,ok,reason:reason||'',...(extra||{})},'*');
async function sha256(text){const b=await root.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');}

/* 形の検査。理由は利用者に見せるので、中身（金額・取引先）は入れない */
function shape(d){
 if(!d||d.type!==TYPE)return null;
 if(d.version!==VERSION)return '拡張機能とアプリの版が合いません。どちらかを更新してください';
 if(typeof d.id!=='string'||!/^[A-Za-z0-9_-]{8,64}$/.test(d.id))return '送られてきた内容の形が想定と違います';
 const env=d.envelope,files=d.files;
 if(!env||typeof env!=='object'||typeof env.company!=='string'||!env.company.trim()||env.company.length>200)return '事業所名がありません';
 if(!Array.isArray(files)||!files.length)return 'ファイルがありません';
 if(files.length>MAX_FILES)return `一度に送れるのは${MAX_FILES}ファイルまでです`;
 if(!Array.isArray(env.files)||env.files.length!==files.length)return '送られてきた内容の形が想定と違います';
 for(const [i,f] of files.entries()){
  if(!f||typeof f.name!=='string'||typeof f.text!=='string')return '送られてきた内容の形が想定と違います';
  if(!/^[^\\/:*?"<>|\u0000-\u001f]{1,200}\.csv$/i.test(f.name))return 'CSV以外のファイル名が含まれています';
  if(f.text.length>MAX_BYTES)return '大きすぎるファイルが含まれています（12MBまで）';
  const m=env.files[i];if(!m||m.name!==f.name||typeof m.sha256!=='string'||!/^[0-9a-f]{64}$/.test(m.sha256))return '送られてきた内容の形が想定と違います';
 }
 return '';
}

/* 開いている会社と、freee の事業所名の対応。初回は確認して登録する */
function confirmCompany(company,current){
 return new Promise(resolve=>{
  let d=doc.getElementById('extCompanyDialog');
  if(!d){doc.body.insertAdjacentHTML('beforeend','<dialog id="extCompanyDialog" class="ext-dialog"><form method="dialog"><h3>拡張機能から届いた資料の会社を確認</h3><div data-ext-body></div><menu><button class="btn" value="no">違う（受け取らない）</button><button class="btn primary" value="yes">この会社で受け取る</button></menu></form></dialog>');d=doc.getElementById('extCompanyDialog');}
  d.querySelector('[data-ext-body]').innerHTML=`<p>freee の事業所「<strong>${esc(company)}</strong>」の資料を、開いている会社「<strong>${esc(current.name)}</strong>」に受け取ります。</p><p class="small">一度確認すると、この組み合わせを覚えます。違う会社の資料は、受信トレイに入れずに止めます。</p>`;
  d.returnValue='';d.addEventListener('close',()=>resolve(d.returnValue==='yes'),{once:true});d.showModal();
 });
}

let busy=false;
async function onMessage(e){
 if(e.source!==root||!e.data||e.data.type!==TYPE)return;   // 同じページの中からのものだけ。ほかの種類は無視する
 const d=e.data,bad=shape(d);
 if(bad===null)return;
 if(bad)return reply(d.id,false,bad);
 if(busy)return reply(d.id,false,'前の受け取りの処理中です');
 busy=true;
 try{
  const bridge=A(),inbox=root.ReviewInbox;
  if(!bridge||!inbox||bridge.loading())return reply(d.id,false,'アプリの準備ができていません。少し待ってからやり直してください');
  const ws=bridge.workspace(),current=W()?.current(ws);
  if(!current)return reply(d.id,false,'アプリで会社を開いてから、もう一度送ってください');
  for(const [i,f] of d.files.entries()){if(await sha256(f.text)!==d.envelope.files[i].sha256)return reply(d.id,false,'ファイルの中身が、拡張機能で記録したときと違います（受け取りませんでした）');}
  const map=loadMap(),key=keyText(d.envelope.company),known=map[key];
  if(known&&known!==current.id){
   const other=ws.companies?.find(c=>c.id===known);
   return reply(d.id,false,`この事業所は、別の会社（${other?other.name:'登録済みの会社'}）として登録されています。その会社を開いてから送ってください`);
  }
  if(!known){
   if(Object.entries(map).some(([k,v])=>v===current.id&&k!==key))return reply(d.id,false,'開いている会社には、別の事業所が登録されています。会社を確かめてください');
   if(!await confirmCompany(d.envelope.company,current))return reply(d.id,false,'会社が違うため、受け取りませんでした');
   map[key]=current.id;saveMap(map);
  }
  const files=d.files.map(f=>new File([f.text],f.name,{type:'text/csv'}));
  await inbox.receive(files);
  bridge.toast?.(`拡張機能から${files.length}ファイルを受信トレイに入れました。内容を確かめてから反映してください`);
  reply(d.id,true,'',{count:files.length});
 }catch(err){reply(d.id,false,'受け取りに失敗しました（'+String(err?.name||'Error')+'）');}
 finally{busy=false;}
}
root.addEventListener('message',e=>{if(e.source===root&&e.data?.type==='jikeika-ext/hello')return ready();onMessage(e);});
// 拡張機能に、このページが受け取れることを知らせる（拡張機能がない環境では何も起きない）
function ready(){root.postMessage({type:'jikeika-ext/ready',version:VERSION},'*');}
if(doc.readyState==='complete')ready();else root.addEventListener('load',ready,{once:true});
root.ReviewExtReceiver=Object.freeze({version:VERSION,ready,forget:()=>{try{root.localStorage.removeItem(MAP_KEY);}catch{}}});
})(window);
