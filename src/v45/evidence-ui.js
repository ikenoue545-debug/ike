/* v4.5（試作）証憑照合の画面。中身は evidence-core.js（ReviewEvidenceCore）。
 *
 * 流れ：Claude とつなぐ（ペアリングコードを1回だけ）→ ZIP（または PDF・画像）を入れる → 了承を確認 → Claude で読み取り → 結果。
 * - Claude は、この PC で動く中継役（tools/claude_bridge/bridge.py）経由で、利用者本人がログインした Claude Code を使う。
 * - Claude に渡すのは証憑だけ。仕訳帳は渡さず、突き合わせはこの画面の中で行う。
 * - 証憑と読み取り結果はメモリの中だけに置き、保存しない（ページを閉じれば消える）。同じファイルは同じ画面の間は読み直さない。
 */
(function(root){
'use strict';
const C=root.ReviewEvidenceCore,A=()=>root.ReviewAppBridge;if(!C||root.ReviewEvidence)return;
const doc=root.document,KEY='jikeika-claude-bridge-v1',BATCH=4,BATCH_BYTES=24*1024*1024;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const yen=v=>Number.isFinite(v)?Math.round(v).toLocaleString('ja-JP')+'円':'—';
const md=d=>d?`${+d.slice(5,7)}/${+d.slice(8,10)}`:'日付不明';
const LABEL={ok:'一致',check:'要確認',amount:'金額違い',missing:'帳簿になし',unreadable:'読めない'};
const ICON={ok:'✓',check:'!',amount:'≠',missing:'?',unreadable:'…'};

const S={stage:'pair',conn:{state:'idle'},files:[],skipped:[],cache:new Map(),progress:null,result:null,filter:'all',consent:false,error:'',abort:null,urls:[]};
const cfg=()=>{try{return JSON.parse(localStorage.getItem(KEY))||{};}catch(e){return {};}};
const setCfg=v=>localStorage.setItem(KEY,JSON.stringify({...cfg(),...v}));
// 通信先はアプリの CSP（connect-src）で、この1か所だけに絞っている
const base=()=>'http://127.0.0.1:47615';

async function bridge(path,body,signal){
 const c=cfg();if(!c.code)throw Error('ペアリングコードが入っていません');
 let r;
 try{r=await fetch(base()+path,{method:body?'POST':'GET',headers:{'X-Bridge-Code':c.code,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal,cache:'no-store'});}
 catch(e){if(e.name==='AbortError')throw e;throw Error('中継役につながりません。事務所の PC で「Claude照合を起動」を開いているか確かめてください');}
 const j=await r.json().catch(()=>({ok:false,reason:'中継役の答えが読めません'}));
 if(!r.ok||!j.ok)throw Error(j.reason||('中継役のエラー（'+r.status+'）'));
 return j;
}
async function connect(){
 S.conn={state:'checking'};paint();
 try{const s=await bridge('/v1/status');S.conn=s.claude?{state:'on',version:s.version}:{state:'error',reason:'この PC に Claude Code（claude コマンド）が見つかりません'};}
 catch(e){S.conn={state:'error',reason:e.message};}
 if(S.conn.state==='on'&&S.stage==='pair')S.stage='drop';
 paint();
}

// ---------- ファイル ----------
const hex=async bytes=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
async function addFiles(list){
 S.error='';const found=[],skipped=[];
 try{
  for(const f of list){
   const ext=(f.name.toLowerCase().match(/\.([a-z0-9]+)$/)||[])[1]||'';
   if(ext==='zip'){const z=await C.readZip(await f.arrayBuffer());found.push(...z.files.map(x=>({...x,from:f.name})));skipped.push(...z.skipped);}
   else if(C.DOC_EXT[ext]){if(f.size>C.LIMIT.fileBytes){skipped.push({name:f.name,reason:'30MBを超える'});continue;}found.push({name:f.name,base:f.name,ext,mime:C.DOC_EXT[ext],bytes:new Uint8Array(await f.arrayBuffer())});}
   else skipped.push({name:f.name,reason:'証憑として読めない形式'});
  }
 }catch(e){S.error=e.message;}
 const have=new Set(S.files.map(f=>f.hash));
 for(const f of found){f.hash=await hex(f.bytes);if(have.has(f.hash)){skipped.push({name:f.name,reason:'同じ内容のファイルがすでにあります'});continue;}have.add(f.hash);
  f.id='e'+f.hash.slice(0,16);f.url=URL.createObjectURL(new Blob([f.bytes],{type:f.mime}));S.urls.push(f.url);S.files.push(f);}
 S.skipped.push(...skipped);S.result=null;paint();
}
function clearFiles(){for(const u of S.urls)URL.revokeObjectURL(u);S.urls=[];S.files=[];S.skipped=[];S.result=null;S.consent=false;S.stage=S.conn.state==='on'?'drop':'pair';}
const b64=bytes=>new Promise((ok,ng)=>{const r=new FileReader();r.onload=()=>ok(String(r.result).split(',')[1]);r.onerror=()=>ng(r.error);r.readAsDataURL(new Blob([bytes]));});

// ---------- 読み取り ----------
async function run(){
 const todo=S.files.filter(f=>!S.cache.has(f.hash));
 S.stage='reading';S.error='';S.progress={done:S.files.length-todo.length,total:S.files.length,now:[]};S.abort=new AbortController();paint();
 try{
  while(todo.length){
   const batch=[];let size=0;
   while(todo.length&&batch.length<BATCH&&(batch.length===0||size+todo[0].bytes.length<=BATCH_BYTES)){const f=todo.shift();batch.push(f);size+=f.bytes.length;}
   S.progress.now=batch.map(f=>f.base);paint();
   const docs=await Promise.all(batch.map(async f=>({id:f.id,ext:f.ext==='jpeg'?'jpg':f.ext,data:await b64(f.bytes)})));
   // 1回の読み取りの間も止まって見えないよう、目安の速さ（1件15秒）で、その回の9割まで少しずつ進める
   const t0=Date.now(),tick=setInterval(()=>{S.progress.soft=Math.min(batch.length*.9,(Date.now()-t0)/15000);paint();},400);
   let r;try{r=await bridge('/v1/extract',{documents:docs},S.abort.signal);}finally{clearInterval(tick);S.progress.soft=0;}
   const by=new Map(r.documents.map(d=>[d.id,d]));
   for(const f of batch)S.cache.set(f.hash,by.get(f.id)||{kind:'unreadable',notes:'答えがありませんでした'});
   S.progress.done+=batch.length;paint();
  }
  finish();
 }catch(e){S.stage='drop';S.error=e.name==='AbortError'?'読み取りを止めました。読み取り済みの分は、もう一度始めると使います':e.message;paint();}
 finally{S.abort=null;}
}
function finish(){
 const rows=A()?.session()?.datasets?.current||[];
 S.result=C.match(S.files.map(f=>({id:f.id,name:f.name,file:f,facts:S.cache.get(f.hash)})),rows,{threshold:cfg().threshold||30000});
 S.stage='result';S.filter='all';paint();
}

// ---------- 画面 ----------
function journalInfo(){
 const s=A()?.session(),rows=s?.datasets?.current||[];
 return {company:s?.project?.name||'',rows:rows.length,entries:rows.length?new Set(rows.map(r=>r.journalId??r.id)).size:0};
}
function connPill(){
 const c=S.conn,map={on:['on','Claude と接続中'],checking:['busy','確認中…'],error:['off','未接続'],idle:['off','未接続']};const [cls,t]=map[c.state];
 return `<button type="button" class="ev-conn ev-${cls}" data-ev="conn" title="${esc(c.reason||'')}"><i></i>${t}</button>`;
}
function steps(){
 const at={pair:0,drop:1,reading:2,result:3}[S.stage];
 return `<ol class="ev-steps">${['つなぐ','資料を入れる','読み取り','結果'].map((t,i)=>`<li class="${i<at?'done':i===at?'now':''}"><span>${i<at?'✓':i+1}</span>${t}</li>`).join('')}</ol>`;
}
function viewPair(){
 const c=S.conn;
 return `<section class="ev-card ev-pair ev-in">
  <div class="ev-eyebrow">はじめに 1 回だけ</div><h3>この PC の Claude とつなぐ</h3>
  <ol class="ev-how"><li><b>Claude Code</b> をこの PC に入れ、自分の Claude のプランでログイン（<code>claude</code> → <code>/login</code>）</li>
   <li>フォルダ <code>tools/claude_bridge</code> の <b>「Claude照合を起動」</b>を開く</li><li>表示された<b>ペアリングコード</b>を下に貼る</li></ol>
  <div class="ev-row"><input id="evCode" class="ev-input" placeholder="ペアリングコード" autocomplete="off" spellcheck="false" value="${esc(cfg().code||'')}"><button class="ev-btn primary" id="evPair" data-ev="pair">つなぐ</button></div>
  ${c.state==='error'?`<p class="ev-err" role="alert">${esc(c.reason)}</p>`:''}
  <p class="ev-fine">API キーは使いません（追加の料金なし。プランの利用枠を使います）。コードはこのブラウザだけに保存します。</p>
 </section>`;
}
function viewDrop(){
 const j=journalInfo(),n=S.files.length,todo=S.files.filter(f=>!S.cache.has(f.hash)).length;
 const kinds={};for(const f of S.files){const k=f.ext==='pdf'?'PDF':'画像';kinds[k]=(kinds[k]||0)+1;}
 return `<section class="ev-ledger ev-in"><div><span class="ev-k">照合する帳簿</span><b>${j.company?esc(j.company):'会社が選ばれていません'}</b></div>
  <div class="${j.rows?'':'ev-warnline'}"><span class="ev-k">当期の仕訳帳</span><b>${j.rows?`${j.entries.toLocaleString()} 取引`:'まだ読み込まれていません'}</b></div></section>
 <label class="ev-drop ${n?'has':''} ev-in" id="evDrop" style="--i:1"><input type="file" id="evInput" accept=".zip,.pdf,.png,.jpg,.jpeg,.webp,.gif" multiple hidden>
  <div class="ev-drop-ic" aria-hidden="true"><svg viewBox="0 0 48 48"><path d="M10 30v8h28v-8M24 8v22M15 19l9-9 9 9"/></svg></div>
  <b>${n?'ほかの資料も足す':'ZIP をここにドロップ'}</b><span>または クリックして選ぶ（PDF・写真もそのまま入れられます）</span></label>
 ${n?`<section class="ev-files ev-in" style="--i:2"><header><b>${n} 件</b>${Object.entries(kinds).map(([k,v])=>`<span class="ev-chip">${k} ${v}</span>`).join('')}${S.skipped.length?`<details class="ev-skip"><summary>読まないファイル ${S.skipped.length} 件</summary><ul>${S.skipped.map(s=>`<li>${esc(s.name)}：${esc(s.reason)}</li>`).join('')}</ul></details>`:''}<button class="ev-link" data-ev="clear">全部外す</button></header>
  <div class="ev-thumbs">${S.files.slice(0,40).map((f,i)=>thumb(f,i)).join('')}${n>40?`<div class="ev-more">＋${n-40}</div>`:''}</div></section>
 <section class="ev-go ev-in" style="--i:3">
  <label class="ev-consent"><input type="checkbox" id="evConsent" ${S.consent?'checked':''}><span>この顧問先の資料を、Claude（この PC の Claude Code・自分のプラン）で読むことを確認しました</span></label>
  <p class="ev-fine">Claude に渡すのは証憑だけです。仕訳帳は渡さず、突き合わせはこの画面の中で行います。読み取った内容は保存しません。</p>
  <button class="ev-btn primary big" id="evStart" data-ev="start" ${S.consent&&S.conn.state==='on'?'':'disabled'}>Claude で読み取って照合する<small>${todo?`${todo} 件を読み取り`:'読み取り済み・すぐ照合'}</small></button>
 </section>`:''}
 ${S.error?`<p class="ev-err" role="alert">${esc(S.error)}</p>`:''}`;
}
function thumb(f,i){
 return `<figure class="ev-thumb" style="--i:${Math.min(i,20)}">${f.ext==='pdf'?`<div class="ev-pdf">PDF</div>`:`<img src="${f.url}" alt="" loading="lazy">`}<figcaption title="${esc(f.name)}">${esc(f.base)}</figcaption></figure>`;
}
const pctOf=p=>p.total?Math.min(99,Math.floor((p.done+(p.soft||0))/p.total*100)):0;
function viewReading(){
 const p=S.progress,pct=pctOf(p);
 return `<section class="ev-card ev-reading ev-in"><div class="ev-scan" aria-hidden="true"><div class="ev-scan-doc"><i></i><i></i><i></i><i></i></div><div class="ev-scan-beam"></div></div>
  <div class="ev-eyebrow">Claude が読み取り中</div><div class="ev-big"><b id="evPct">${pct}</b>%</div>
  <div class="ev-bar"><i style="width:${pct}%"></i></div><p class="ev-now">${p.done} / ${p.total} 件　${p.now.map(esc).join('・')}</p>
  <p class="ev-fine">1 件あたり十数秒が目安です。この画面を閉じても、ページを開いている間は続きます。</p>
  <button class="ev-btn ghost" data-ev="cancel">止める</button></section>`;
}
function viewResult(){
 const r=S.result,count={ok:0,check:0,amount:0,missing:0,unreadable:0};for(const it of r.items)count[it.status]++;
 const rows=A()?.session()?.datasets?.current||[];
 const tiles=[['all','すべて',r.items.length],['ok',LABEL.ok,count.ok],['check',LABEL.check,count.check],['amount',LABEL.amount,count.amount],['missing',LABEL.missing,count.missing],['unreadable',LABEL.unreadable,count.unreadable],['nodoc','証憑なし',r.unmatched.length]];
 const show=S.filter==='all'?r.items:r.items.filter(it=>it.status===S.filter);
 const order={amount:0,missing:1,check:2,unreadable:3,ok:4};
 return `<section class="ev-summary ev-in">${headline(count,r)}</section>
 ${rows.length?'':`<p class="ev-err">当期の仕訳帳が読み込まれていないため、すべて「帳簿になし」になっています。資料ページで仕訳帳を読み込んでから「もう一度照合」を押してください。</p>`}
 <nav class="ev-tiles ev-in" style="--i:1">${tiles.map(([k,t,v])=>`<button class="ev-tile ev-t-${k} ${S.filter===k?'on':''}" data-ev-filter="${k}" ${v||k==='all'?'':'disabled'}><b>${v}</b><span>${t}</span></button>`).join('')}</nav>
 ${S.filter==='nodoc'?nodoc(r):`<div class="ev-list">${show.slice().sort((a,b)=>order[a.status]-order[b.status]).map((it,i)=>card(it,i)).join('')||'<p class="ev-fine">該当なし</p>'}</div>`}
 <footer class="ev-actions ev-in" style="--i:3"><button class="ev-btn" data-ev="csv">結果を CSV で保存</button><button class="ev-btn" data-ev="rematch">もう一度照合</button><button class="ev-btn ghost" data-ev="again">別の資料で始める</button></footer>`;
}
function headline(c,r){
 const bad=c.amount+c.missing,warn=c.check+c.unreadable;
 const tone=bad?'bad':warn||r.unmatched.length?'warn':'ok';
 const t=bad?`${bad} 件は帳簿と合っていません`:warn?`${warn} 件に確認が必要です`:r.unmatched.length?'証憑はすべて帳簿と合っています':'すべての証憑が帳簿と合っています';
 const sub=`証憑 ${r.items.length} 件のうち ${c.ok} 件が一致${r.range?`（${r.range.from} 〜 ${r.range.to}）`:''}${r.unmatched.length?`。この期間で証憑のない ${r.threshold.toLocaleString()} 円以上の仕訳が ${r.unmatched.length} 件`:''}`;
 const pct=r.items.length?Math.round(c.ok/r.items.length*100):0;
 return `<div class="ev-ring ev-${tone}" style="--p:${pct}"><b>${pct}<small>%</small></b><span>一致</span></div><div><div class="ev-eyebrow">照合の結果</div><h3 class="ev-${tone}t">${t}</h3><p>${esc(sub)}</p></div>`;
}
function card(it,i){
 const f=it.doc.facts||{},e=it.entry,file=it.doc.file;
 return `<article class="ev-item ev-s-${it.status} ev-in" style="--i:${Math.min(i,12)}">
  <a class="ev-item-thumb" href="${file.url}" target="_blank" rel="noopener" title="原本を開く">${file.ext==='pdf'?'<div class="ev-pdf">PDF</div>':`<img src="${file.url}" alt="">`}</a>
  <div class="ev-item-main"><div class="ev-item-top"><span class="ev-badge ev-b-${it.status}"><i>${ICON[it.status]}</i>${LABEL[it.status]}</span><span class="ev-file" title="${esc(it.doc.name)}">${esc(file.base)}</span></div>
   <div class="ev-pair-grid"><div class="ev-side"><span class="ev-k">証憑（Claude の読み取り）</span><b>${md(f.date)}　${yen(f.total)}</b><span>${esc(f.counterparty||'取引先不明')}${f.registration_no?`<em class="ev-reg">${esc(f.registration_no)}</em>`:''}</span></div>
    <div class="ev-arrow" aria-hidden="true">${it.status==='ok'?'＝':it.status==='missing'?'×':'→'}</div>
    <div class="ev-side">${e?`<span class="ev-k">帳簿（仕訳 ${esc(e.id)}）</span><b>${md(e.date)}　${yen(e.total)}</b><span>${esc(e.accounts.join('・')||'—')}　${esc(e.party||e.description||'')}</span>`:'<span class="ev-k">帳簿</span><b class="ev-none">見当たりません</b>'}</div></div>
   ${it.findings.length?`<ul class="ev-find">${it.findings.map(x=>`<li class="ev-f-${x.level}">${esc(x.text)}</li>`).join('')}</ul>`:''}</div></article>`;
}
function nodoc(r){
 return `<div class="ev-list"><p class="ev-fine">証憑の日付の範囲（${r.range?`${r.range.from} 〜 ${r.range.to}`:'—'}）で、${r.threshold.toLocaleString()} 円以上の費用・資産の仕訳のうち、今回の資料に見当たらないものです。別の資料にあるか確認してください。</p>
 ${r.unmatched.map((e,i)=>`<article class="ev-item ev-s-nodoc ev-in" style="--i:${Math.min(i,12)}"><div class="ev-item-main"><div class="ev-item-top"><span class="ev-badge ev-b-missing"><i>?</i>証憑なし</span><span class="ev-file">仕訳 ${esc(e.id)}</span></div>
  <div class="ev-side"><b>${md(e.date)}　${yen(e.total)}</b><span>${esc(e.accounts.join('・'))}　${esc(e.party||'')}　${esc(e.description||'')}</span></div></div></article>`).join('')}</div>`;
}

let dlg;
function paint(){
 if(!dlg)return;
 const body=S.stage==='pair'?viewPair():S.stage==='reading'?viewReading():S.stage==='result'?viewResult():viewDrop();
 const head=dlg.querySelector('.ev-head-r');head.innerHTML=connPill();
 dlg.querySelector('.ev-stepbar').innerHTML=steps();
 const main=dlg.querySelector('.ev-body'),key=S.stage+'|'+S.filter;
 // 同じ段階の中の更新（進み具合など）は、動きを付け直さない
 if(main.dataset.key===key&&S.stage==='reading'){const p=S.progress,pct=pctOf(p);main.querySelector('#evPct').textContent=pct;main.querySelector('.ev-bar i').style.width=pct+'%';main.querySelector('.ev-now').textContent=`${p.done} / ${p.total} 件　${p.now.join('・')}`;return;}
 main.classList.toggle('ev-still',main.dataset.key===key);main.dataset.key=key;main.innerHTML=body;
}
function onClick(e){
 const f=e.target.closest('[data-ev-filter]');if(f){S.filter=f.dataset.evFilter;return paint();}
 const b=e.target.closest('[data-ev]');if(!b)return;const a=b.dataset.ev;
 if(a==='close')return dlg.close();
 if(a==='conn'){S.stage=S.stage==='reading'?S.stage:'pair';return paint();}
 if(a==='pair'){const v=dlg.querySelector('#evCode').value.trim();setCfg({code:v});return connect();}
 if(a==='clear'){clearFiles();return paint();}
 if(a==='start')return run();
 if(a==='cancel'){S.abort?.abort();return;}
 if(a==='rematch')return finish();
 if(a==='again'){clearFiles();return paint();}
 if(a==='csv'){const url=URL.createObjectURL(new Blob([C.toCSV(S.result)],{type:'text/csv'}));const x=doc.createElement('a');x.href=url;x.download=`証憑照合_${(journalInfo().company||'').replace(/[\\/:*?"<>|]/g,'')}_${new Date().toISOString().slice(0,10)}.csv`;x.click();setTimeout(()=>URL.revokeObjectURL(url),5000);}
}
function ensure(){
 if(dlg)return dlg;
 doc.body.insertAdjacentHTML('beforeend',`<dialog id="evidenceDialog" class="ev" aria-labelledby="evTitle"><div class="ev-shell">
  <header class="ev-head"><div class="ev-mark" aria-hidden="true"><svg viewBox="0 0 32 32"><rect x="7" y="4" width="18" height="24" rx="3"/><path d="M11 11h10M11 16h10M11 21h6"/><circle cx="23" cy="23" r="5.5"/><path d="m27 27 3 3"/></svg></div>
   <div class="ev-title"><div class="ev-eyebrow">証憑照合 · CLAUDE</div><h2 id="evTitle">現物資料と帳簿を突き合わせる</h2></div><div class="ev-head-r"></div><button class="ev-x" data-ev="close" aria-label="閉じる">×</button></header>
  <div class="ev-stepbar"></div><main class="ev-body"></main></div></dialog>`);
 dlg=doc.getElementById('evidenceDialog');
 dlg.addEventListener('click',e=>{if(e.target===dlg)return dlg.close();onClick(e);});
 dlg.addEventListener('change',e=>{if(e.target.id==='evInput'){const l=[...e.target.files];e.target.value='';if(l.length)addFiles(l);return;}if(e.target.id==='evConsent'){S.consent=e.target.checked;const s=dlg.querySelector('#evStart');if(s)s.disabled=!(S.consent&&S.conn.state==='on');}});
 dlg.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.id==='evCode'){e.preventDefault();dlg.querySelector('#evPair').click();}});
 const over=e=>{if(!e.target.closest?.('#evDrop'))return;e.preventDefault();e.target.closest('#evDrop').classList.add('over');};
 dlg.addEventListener('dragover',over);dlg.addEventListener('dragenter',over);
 dlg.addEventListener('dragleave',e=>{e.target.closest?.('#evDrop')?.classList.remove('over');});
 dlg.addEventListener('drop',e=>{const z=e.target.closest?.('#evDrop');if(!z)return;e.preventDefault();z.classList.remove('over');const l=[...e.dataTransfer.files];if(l.length)addFiles(l);});
 return dlg;
}
function open(){
 ensure();if(!dlg.open)dlg.showModal();
 if(S.stage!=='reading'&&S.stage!=='result')S.stage=S.conn.state==='on'?'drop':'pair';
 paint();if(cfg().code&&S.conn.state!=='on')connect();
}
function launcher(){
 if(doc.getElementById('evLaunch'))return;
 doc.body.insertAdjacentHTML('beforeend','<button type="button" id="evLaunch" class="ev-launch" title="現物資料（ZIP）と帳簿を Claude で突き合わせる"><i aria-hidden="true"></i><span>証憑照合</span></button>');
 doc.getElementById('evLaunch').addEventListener('click',open);
}
if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',launcher);else launcher();
root.ReviewEvidence={open,state:()=>S,connect,addFiles};
})(window);
