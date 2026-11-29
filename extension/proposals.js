/* v4.6：登録案を見て修正し、確認済みを freee に登録する画面（拡張機能のページ）。
   - 取得と案づくりは本体（background の api/proposals）が行い、結果を chrome.storage の proposalSet に置く。この画面はそれを読むだけ
   - 人の修正と状態は proposalEdits（事業所ごと）に保存する。明細の中身は保存し直さない
   - 摘要など freee から来た文字列は textContent でだけ出す（HTML として解釈しない） */
'use strict';
const PM=globalThis.ProposalsModel,UI=globalThis.UIKit;
const $=s=>document.querySelector(s);
const E=(tag,props={},...kids)=>{const e=Object.assign(document.createElement(tag),props);e.append(...kids.filter(k=>k!==null&&k!==undefined&&k!==false));return e;};
const get=async(k,d)=>(await chrome.storage.local.get(k))[k]??d;
const yen=v=>Number(v).toLocaleString('ja-JP')+'円';
const accOpen={};
/* ---------- ボタン1回で、人の確認待ちまで続けて進める（freee への登録は送らない） ----------
   1 事業所を確かめる（モーダル）→ 2 freee から読む（読み取りだけ・終わるまで待つ）→ 3 ドライブの証憑を読む（設定があれば）→ 止まる。
   「高」のまとめて確認も、人の確認なので自動ではしない（次のボタンで、モーダルで確かめてから） */
const auto={i:null,log:[],last:null};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitForSet(t0,companyId,limitMs=10*60e3){
 for(;;){
  const s=await get('proposalSet',null),j=await get('proposalJob',null);
  if(s&&Date.parse(s.at)>=t0&&s.company?.id===companyId){await load();return;}   // 今回たのんだあとにできた、同じ事業所の結果だけ
  if(j?.state==='error')throw Error(j.reason||'freee から読めませんでした');
  if(j?.state==='running'){heroBusy='freee から明細を読んでいます';ev.busy=`${j.step}（API ${j.calls}回）`;render();}
  if(Date.now()-t0>limitMs)throw Error('freee からの読み取りが時間内に終わりませんでした');
  await sleep(1000);
 }
}
let autoRunning=false;
async function autoRun(){
 if(autoRunning)return;
 const c=set?.company||company;if(!c)throw Error('先に freee につないでください');
 const dp=set?drivePath:(await get('drivePaths',{}))[c.id]??null;
 const plan=[...(!set?[['freee から明細を読む（読み取りだけ）','未処理の明細・過去24か月の取引・マスタ']]:[]),
  ['証憑を読む',dp!==null?`Google ドライブ「${dp||'（いちばん上）'}」`:'設定なし（とばします）'],['止まる所','人の確認（まとめて確認・1件ずつ・登録）。freee への登録は送りません']];
 if(!await UI.modal({title:'記帳を進めますか？',body:'人の確認が要る所まで、続けて進めます。',ok:'記帳を進める',details:[['事業所',`${c.name}（ID ${c.id}）`],...plan]}))return;
 const step=(i,text,state='run')=>{auto.i=i;const k=auto.log.findIndex(x=>x.key===text.split('（')[0]);const it={key:text.split('（')[0],text,state};if(k>=0)auto.log[k]=it;else auto.log.push(it);render();};
 auto.log=[];auto.last=null;autoRunning=true;
 try{
  if(!set){
   step(1,'freee から明細を読む');heroBusy='freee から明細を読んでいます';
   const t0=Date.now();
   const r=await chrome.runtime.sendMessage({type:'api/proposals',confirmId:String(c.id)});
   if(!r?.ok)throw Error(r?.reason||'読み始められませんでした');
   await waitForSet(t0,c.id);step(1,`freee から明細を読む（${rows.length}件）`,'done');
  }else step(1,`freee の明細（${rows.length}件・読み込み済み）`,'done');
  if(drivePath!==null&&!ev.files.size){
   step(2,'証憑を読む');heroBusy='証憑を読んでいます';
   await driveOpen(drivePath);if(ev.drive)await readDriveFolder();
   if(ev.err){step(2,`証憑を読む（止まりました：${ev.err}）`,'err');}
   else step(2,`証憑を読む（${ev.files.size}件・明細に付けた ${rows.filter(r=>r.evidence&&r.kind!=='B').length}件・立替 ${rows.filter(r=>r.kind==='B').length}件）`,'done');
  }else step(2,drivePath===null?'証憑を読む（フォルダの設定なし）':'証憑を読む（読み込み済み）','skip');
  const need=rows.filter(r=>r.status==='open').length,evErr=auto.log.some(x=>x.state==='err');
  step(3,evErr?`人の確認待ち（${need}件。証憑は読めていません。証憑なしで確認するか、中継役を確かめてもう一度）`:`人の確認待ち（${need}件）`,evErr?'skip':'done');
  UI.toast(evErr?`確認待ちまで進めました（${need}件）。証憑は読めませんでした`:`確認待ちまで進めました（${need}件）`,evErr?'err':'info');
 }catch(e){step(auto.i??1,'止まりました：'+e.message,'err');throw e;}
 finally{autoRunning=false;heroBusy='';ev.busy='';auto.last=auto.log.slice();auto.i=null;await loadWrite().catch(()=>{});render();}
}   // アコーディオンの開け閉め（この画面の間だけ覚える）
let heroRunning=false,lastStep='',listAnimated=false,animateNow=true;
let set=null,rows=[],M=null,filter={level:'all',status:'all'},flash='',reviewer='',skipped=0,wst=null,wflash='',settle=null,company=null,drivePath=null,heroBusy='',heroMsg=null;
// 証憑（v4.6 段階3・試作）：読み込んだファイルはこの画面のメモリにだけ置く（保存しない）。印（SHA-256）→ {name,mime,bytes,url,facts}
const EC=globalThis.ReviewEvidenceCore,PC=globalThis.ReviewProposalCore,ev={files:new Map(),unmatched:[],busy:'',err:'',drive:null,skippedNames:[]};
const BRIDGE='http://127.0.0.1:47615';

async function load(){
 // 読み終えるまで set・M・rows を書き換えない（読み込みの途中で描き直しが走っても、ちぐはぐな組み合わせを見せない）
 let s=await get('proposalSet',null);const who=await get('reviewer','');company=await get('apiCompany',null);
 if(s&&!(Date.parse(s.at)>=Date.now()-7*864e5)){await chrome.storage.local.remove(['proposalSet','proposalJob']);s=null;}   // 7日たった取得結果は使わない（本体も消す）
 if(!s){set=null;rows=[];M=null;reviewer=who;return;}
 const m=PM.masterLists(s.masters),r=PM.build(s.proposals,s.masters,s.masters.walletables),st=(await get('settleSettings',{}))[s.company.id]||null;
 const all=await get('proposalEdits',{}),sk=PM.restore(r,all[s.company.id],m);
 set=s;M=m;rows=r;settle=st;skipped=sk;reviewer=who;drivePath=(await get('drivePaths',{}))[s.company.id]??null;
}
async function persist(){
 const all=await get('proposalEdits',{});all[set.company.id]=PM.saved(rows);await chrome.storage.local.set({proposalEdits:all});
}
const errBox=t=>t?E('div',{className:'err',id:'err',role:'alert'},t):null;

function viewStart(v,job){
 const id=E('input',{id:'confirmId',placeholder:'事業所ID',size:10});
 v.append(E('div',{className:'card'},E('h1',{},'登録案を作る'),
  E('p',{},'拡張機能でつないでいる freee の事業所から、未処理の明細と過去24か月の取引・マスタを読み（読み取りだけ）、明細ごとに科目・税区分・取引先の案を作ります。freee には何も書きません。'),
  E('p',{},'取り違え防止のため、ポップアップで確かめた事業所のIDを入れてください。'),
  E('div',{className:'row'},id,E('button',{className:'btn',id:'make',textContent:'読み取って案を作る',onclick:async e=>{e.target.disabled=true;const r=await chrome.runtime.sendMessage({type:'api/proposals',confirmId:id.value});flash=r?.ok?'':r?.reason||'始められませんでした';render();}})),
  job?.state==='running'?E('p',{id:'progress'},`読み取り中：${job.step}（API ${job.calls}回）`):null,
  job?.state==='error'?errBox(job.reason):null,errBox(flash)));
}
// 開発用テスト事業所で試す（段階2）：開発者ページのトークンを貼ってつなぐ。ポップアップでのログイン（読み取り用のアプリ）は要らない
function viewTestConnect(v){
 const tok=E('input',{id:'tToken',type:'password',placeholder:'アクセストークンを貼り付け',size:30,autocomplete:'off'}),cid=E('input',{id:'tCompany',placeholder:'事業所ID',size:10});
 v.append(E('div',{className:'card test',id:'testConnect'},E('h1',{},'開発用テスト事業所で試す'),
  E('p',{},'freee の開発者ページ「開発用テスト事業所ID・アクセストークン」で「クリップボードにコピー」を押し、下に貼ってください（Ctrl＋V）。トークンはブラウザを閉じると消え、ほかには保存しません。開発用テスト事業所にだけつながります。'),
  E('div',{className:'row'},tok,cid,E('button',{className:'btn',id:'tConnect',textContent:'テスト事業所につなぐ',onclick:async e=>{
   e.target.disabled=true;const r=await chrome.runtime.sendMessage({type:'write/testConnect',token:tok.value,confirmId:cid.value});tok.value='';
   wflash=r?.ok?`「${r.company.name}」（事業所ID ${r.company.id}）につなぎました。上の欄に同じ事業所IDを入れて「読み取って案を作る」を押してください`:r?.reason||'つなげませんでした';
   await loadWrite();render();}})),
  wflash?E('p',{className:/^「/.test(wflash)?'st checked':'err',id:'tMsg',textContent:wflash}):null));
}

function selectFor(r,f){
 const s=E('select',{'aria-label':PM.LABEL[f]});
 s.append(E('option',{value:'',textContent:'（なし）'}),...M[f].map(x=>E('option',{value:String(x.id),textContent:x.name})));
 s.value=r.fields[f]==null?'':String(r.fields[f]);
 if((r.fields[f]??null)!==(r.suggested[f]??null))s.className='edited';
 s.onchange=async()=>{try{PM.setField(r,f,s.value,M);flash='';}catch(e){flash=e.message;}await persist();render();};
 return s;
}
/* ---------- 証憑を読み込む（この PC の Claude で読み、明細に付ける） ---------- */
const hex=async b=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',b))].map(x=>x.toString(16).padStart(2,'0')).join('');
const b64=bytes=>new Promise((ok,ng)=>{const r=new FileReader();r.onload=()=>ok(String(r.result).split(',')[1]);r.onerror=()=>ng(r.error);r.readAsDataURL(new Blob([bytes]));});
async function bridge(path,body){
 const code=(await chrome.storage.session.get('bridgeCode')).bridgeCode||'';if(!code)throw Error('ペアリングコードを入れてください（「Claude照合を起動」に表示されます）');
 let r;try{r=await fetch(BRIDGE+path,{method:body?'POST':'GET',headers:{'X-Bridge-Code':code,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,cache:'no-store'});}
 catch{throw Error('この PC の Claude（中継役）につながりません。「Claude照合を起動」を開いているか確かめてください');}
 const j=await r.json().catch(()=>({ok:false,reason:'中継役の答えが読めません'}));
 if(r.status===403&&/このページからは使えません/.test(j.reason||''))throw Error(`中継役に、この拡張機能を登録してください（1回だけ）：python tools/claude_bridge/bridge.py --extension-id ${chrome.runtime.id}`);
 if(!r.ok||!j.ok)throw Error(j.reason||`中継役のエラー（${r.status}）`);return j;
}
async function readEvidence(list){
 ev.err='';ev.skippedNames=[];ev.busy='ファイルを開いています';render();
 try{
  const found=[];
  for(const f of list){
   const ext=(f.name.toLowerCase().match(/\.([a-z0-9]+)$/)||[])[1]||'';
   if(ext==='zip'){const z=await EC.readZip(await f.arrayBuffer(),{files:200-found.length,totalBytes:150*1024*1024-found.reduce((s,x)=>s+x.bytes.length,0)});found.push(...z.files.map(x=>({name:x.base,mime:x.mime,bytes:x.bytes})));}
   if(found.length>200||found.reduce((s,x)=>s+x.bytes.length,0)>150*1024*1024)throw Error('一度に読めるのは200件・合計150MBまでです。分けて読み込んでください');
   else if(!EC.DOC_EXT[ext])ev.skippedNames.push(`${f.name}（読めない形式）`);
   else if(f.size>10*1024*1024)ev.skippedNames.push(`${f.name}（10MBを超える）`);
   else found.push({name:f.name,mime:EC.DOC_EXT[ext],bytes:new Uint8Array(await f.arrayBuffer())});
  }
  await extractFound(found);
 }catch(e){ev.err=e.message;}
 ev.busy='';await persist();render();
}
/* ---------- Google ドライブ（パソコン版で同期したフォルダ）から読む。中継役が、登録した1フォルダの中だけを読む ---------- */
async function driveOpen(path){
 ev.err='';try{const j=await bridge('/v1/folder?path='+encodeURIComponent(path||''));ev.drive={path:j.path,dirs:j.dirs,files:j.files};}catch(e){ev.err=e.message;}render();
}
async function readDriveFolder(){
 const d=ev.drive;if(!d?.files.length)return;
 if(set){const all=await get('drivePaths',{});
  // はじめてのフォルダ（または前と違うフォルダ）は、どの事業所の証憑か人が確かめる（関与先の取り違えを防ぐ）
  if(all[set.company.id]!==d.path&&!await UI.modal({title:'このフォルダの証憑を読みますか？',body:'違う関与先の証憑を読まないよう、フォルダと事業所を確かめてください。次からはこのフォルダを覚えます。',ok:'この事業所の証憑として読む',details:[['事業所',`${set.company.name}（ID ${set.company.id}）`],['フォルダ',d.path||'（いちばん上）'],['証憑',`${d.files.length}件`]]}))return;
  all[set.company.id]=d.path;await chrome.storage.local.set({drivePaths:all});drivePath=d.path;}
 ev.err='';ev.skippedNames=[];ev.busy='ドライブから取り出しています';render();
 try{
  const list=d.files.slice(0,200);if(d.files.length>200)ev.skippedNames.push(`このフォルダは${d.files.length}件あるため、はじめの200件だけ読みました`);
  for(let i=0;i<list.length;i+=8){
   ev.busy=`ドライブから取り出して読んでいます（${Math.min(i+8,list.length)}/${list.length}）`;render();
   const j=await bridge('/v1/folder/files',{path:d.path,names:list.slice(i,i+8).map(f=>f.name)});
   await extractFound(j.files.map(f=>({name:f.name,mime:EC.DOC_EXT[f.ext],bytes:Uint8Array.from(atob(f.data),c=>c.charCodeAt(0)),from:d.path})));
  }
 }catch(e){ev.err=e.message;}
 ev.busy='';await persist();render();
}
async function extractFound(found){
  const todo=[];
  for(const f of found){const h=await hex(f.bytes);if(ev.files.has(h))continue;f.hash=h;f.url=URL.createObjectURL(new Blob([f.bytes],{type:f.mime}));ev.files.set(h,f);todo.push(f);}
  for(let i=0;i<todo.length;i+=4){
   const batch=todo.slice(i,i+4);ev.busy=`Claude が読んでいます（${Math.min(i+4,todo.length)}/${todo.length}）`;render();
   const r=await bridge('/v1/extract',{documents:await Promise.all(batch.map(async f=>({id:'e'+f.hash.slice(0,16),ext:(f.name.toLowerCase().match(/\.([a-z0-9]+)$/)||[])[1].replace('jpeg','jpg'),data:await b64(f.bytes)})))});
   const by=new Map(r.documents.map(d=>[d.id,d]));for(const f of batch)f.facts=by.get('e'+f.hash.slice(0,16))||{kind:'unreadable'};
  }
  attach();
}
// まだ証憑の付いていない明細に、金額が同じ・日付が近い・取引先が近い証憑を1対1で付ける（Claude の値は照合にだけ使い、案の値は変えない）
function attach(){
 const used=new Set(rows.map(r=>r.evidence?.hash).filter(Boolean)),docs=[...ev.files.values()].filter(f=>!used.has(f.hash)&&f.facts).map(f=>({id:f.hash,name:f.name,facts:f.facts}));
 const open=rows.filter(r=>!r.evidence),ps=open.map(r=>({txn:{id:r.id,amount:r.amount,date:r.date,description:r.description},level:r.level,names:{account:PM.nameOf(M,'account_item_id',r.fields.account_item_id)},notes:[]}));
 PC.attachEvidence(ps,docs,{similar:EC.similar});
 ps.forEach((p,i)=>{if(!p.evidence)return;const f=ev.files.get(p.evidence.id),r=open[i];PM.setEvidence(r,{hash:f.hash,name:f.name,mime:f.mime});r.notes=[...new Set([...r.notes,...p.notes])];if(p.level==='human'&&r.level!=='human')r.notes.push('証憑に8%と10%が混在しています。1行の案では分けられないので、科目・税区分を見直してください');});
 const now=new Set(rows.map(r=>r.evidence?.hash).filter(Boolean));
 // 明細に合わなかった証憑：証憑らしいもの（領収書・請求書）は「立替経費」の行にする。読めないもの・証憑でないものは一覧に残す
 for(const f of ev.files.values())if(!now.has(f.hash)&&f.facts&&['receipt','invoice'].includes(f.facts.kind)){rows.push(PM.buildB({hash:f.hash,name:f.name,mime:f.mime,facts:f.facts},M,set.masters));now.add(f.hash);}
 ev.unmatched=[...ev.files.values()].filter(f=>!now.has(f.hash));
}
function viewEvidence(v){
 const code=E('input',{id:'bridgeCode',type:'password',placeholder:'ペアリングコード',size:18,autocomplete:'off'});
 const pick=E('input',{type:'file',id:'evFiles',multiple:true,accept:'.pdf,.png,.jpg,.jpeg,.webp,.gif,.zip',onchange:e=>readEvidence([...e.target.files])});
 const yenF=f=>Number.isFinite(f?.total)?yen(f.total):'金額不明';
 v.append(UI.accordion({title:'証憑（Google ドライブ・ファイル）',sub:ev.files.size?`${ev.files.size}件を読み込み済み`:'まだ読み込んでいません',open:accOpen.evidence??(!!ev.files.size||!!ev.drive),id:'evidence',onToggle:o=>{accOpen.evidence=o;}},E('div',{},
  E('p',{},'領収書・請求書（PDF・画像・ZIP）を選ぶと、この PC の Claude が日付・金額・取引先を読み、合う明細に付けます。金額・日付は明細のものを使い、Claude の読み取りは照合と表示にだけ使います。ファイルはこの画面の中だけに置きます（保存しません）。'),
  E('div',{className:'row'},code,E('button',{id:'saveCode',textContent:'コードを保存',onclick:async()=>{await chrome.storage.session.set({bridgeCode:code.value.trim()});code.value='';ev.err='';render();}}),pick),
  E('div',{className:'row'},E('button',{id:'driveOpen',textContent:'Google ドライブのフォルダから読む',onclick:()=>driveOpen(ev.drive?.path||'')}),E('span',{className:'muted',textContent:'（中継役に登録した証憑のフォルダの中だけ）'})),
  ev.drive?E('div',{className:'card',id:'drive'},
   E('div',{className:'row'},E('b',{textContent:'📁 '+(ev.drive.path||'（いちばん上）')}),ev.drive.path?E('button',{textContent:'↑ 上へ',onclick:()=>driveOpen(ev.drive.path.split('/').slice(0,-1).join('/'))}):null,
    E('button',{className:'btn',id:'driveRead',disabled:!ev.drive.files.length||!!ev.busy,textContent:`このフォルダの証憑 ${ev.drive.files.length}件を Claude で読む`,onclick:readDriveFolder})),
   E('div',{className:'row'},...ev.drive.dirs.map(n=>E('button',{textContent:'📁 '+n,onclick:()=>driveOpen((ev.drive.path?ev.drive.path+'/':'')+n)}))),
   ev.drive.files.length?E('p',{className:'muted',textContent:ev.drive.files.map(f=>f.name).join('・')}):E('p',{className:'muted',textContent:'このフォルダに証憑（PDF・画像）はありません'})):null,
  ev.files.size?UI.carousel([...ev.files.values()].map(f=>{const r=rows.find(x=>x.evidence?.hash===f.hash);
   return {node:/^image\//.test(f.mime)?E('img',{src:f.url,alt:f.name}):E('a',{href:f.url,target:'_blank',className:'ui-doc',textContent:'PDF'}),
    caption:`${f.name}　${f.facts?.date||'日付不明'}・${Number.isFinite(f.facts?.total)?yen(f.facts.total):'金額不明'}　→ ${r?(r.kind==='B'?'立替経費の行':'明細 '+r.date+' '+r.description):'明細に付いていません'}`};}),{label:'読み込んだ証憑'}):null,
  ev.busy?E('p',{id:'evBusy',textContent:ev.busy}):null,errBox(ev.err),
  ev.skippedNames.length?E('p',{className:'muted',textContent:'読み込まなかったファイル：'+ev.skippedNames.join('・')}):null,
  ev.unmatched.length?E('div',{},E('p',{className:'muted',textContent:`読めなかった・証憑ではなさそうなファイル ${ev.unmatched.length}件（一覧に入れていません）`}),
   E('ul',{className:'why'},...ev.unmatched.map(f=>E('li',{textContent:`${f.name}：${f.facts?.date||'日付不明'}・${yenF(f.facts)}・${f.facts?.counterparty||'取引先不明'}`})))):null)));
}
function evidenceCell(r){
 if(!r.evidence)return null;
 const f=ev.files.get(r.evidence.hash);
 const box=E('div',{className:'evbox'});
 if(f&&/^image\//.test(f.mime))box.append(E('a',{href:f.url,target:'_blank'},E('img',{src:f.url,alt:'証憑',className:'thumb'})));
 else if(f)box.append(E('a',{href:f.url,target:'_blank',textContent:'PDF を開く'}));
 box.append(E('div',{className:'muted',textContent:'証憑：'+r.evidence.name+(f?'':'（ファイルをもう一度読み込むと送れます）')}),
  f?.facts?E('div',{className:'muted',textContent:`Claude の読み取り（未検証・画像で確かめてください）：${f.facts.date||'日付不明'}・${Number.isFinite(f.facts.total)?yen(f.facts.total):'金額不明'}・${f.facts.counterparty||''}${f.facts.registration_no?`・登録番号 ${f.facts.registration_no}（形だけ確認。実在は国税庁の公表サイトで）`:''}`}):null,
  E('button',{textContent:'証憑を外す',onclick:async()=>{PM.setEvidence(r,null);attach();await persist();render();}}));
 return box;
}

function rowEl(r){
 const fields=PM.FIELDS.filter(f=>f==='account_item_id'||f==='tax_code'||f==='partner_id'||M[f].length);
 const why=E('ul',{className:'why'},...[...r.reasons,...r.notes].map(t=>E('li',{textContent:t})),
  r.spread.length>1?E('li',{textContent:'過去の分かれ方：'+r.spread.map(s=>`${s.names?.account||'?'}（${s.count}回）`).join('・')}):null,
  r.rule?E('li',{textContent:`自動登録ルール：${r.rule.description||'（条件なし）'}${r.rule.account?' → '+r.rule.account:''}`}):null);
 const act=(label,st)=>E('button',{textContent:label,onclick:async()=>{try{PM.setStatus(r,st,M,reviewer||null);flash='';}catch(e){flash=e.message;}await persist();render();}});
 return E('tr',{className:r.status},
  r.kind==='B'?E('td',{},E('input',{type:'date',value:r.date||'',onchange:async e=>{try{PM.setBValue(r,'date',e.target.value);flash='';}catch(x){flash=x.message;}await persist();render();}}),E('div',{className:'muted',textContent:r.wallet}))
   :E('td',{},r.date,E('div',{className:'muted',textContent:r.wallet})),
  E('td',{className:'desc',textContent:r.description}),
  r.kind==='B'?E('td',{className:'num'},'出 ',E('input',{value:r.amount??'',size:9,inputMode:'numeric',placeholder:'金額',onchange:async e=>{try{PM.setBValue(r,'amount',e.target.value);flash='';}catch(x){flash=x.message;}await persist();render();}}),' 円')
   :E('td',{className:'num'},(r.side==='income'?'入 ':'出 ')+yen(r.amount)),
  E('td',{},E('span',{className:'lv '+r.level,textContent:PM.LEVEL[r.level]})),
  r.kind==='R'?E('td',{},E('div',{className:'ds-badge ds-badge--primary',textContent:r.side==='income'?'入金の消込':'支払の消込'}),E('div',{className:'muted',textContent:`未決済の取引：${r.target.issue_date}・${(r.target.partner||'取引先なし')}・残り ${yen(r.target.due_amount)}${r.target.ref_number?'・'+r.target.ref_number:''}`}),E('div',{className:'muted',textContent:'科目は前に登録した取引のまま。新しい取引は作りません'}))
  :  E('td',{},((w)=>{w.dataset.acRow=String(r.id);return w;})(UI.autocomplete({placeholder:'科目・取引先を入力して探す',label:'勘定科目・取引先を探す',
    options:[...M.account_item_id.map(x=>({...x,f:'account_item_id',hint:'勘定科目'})),...M.partner_id.map(x=>({...x,f:'partner_id',hint:'取引先'}))],
    onPick:async o=>{try{PM.setField(r,o.f,o.id,M);flash='';UI.toast(`${PM.LABEL[o.f]}を「${o.name}」にしました`,'info');}catch(x){flash=x.message;}await persist();await render();
     document.querySelector(`[data-ac-row="${CSS.escape(String(r.id))}"] input`)?.focus();}})),   // 描き直しても、同じ行の検索欄にカーソルを戻す
   ...fields.map(f=>E('div',{className:'fld'},E('span',{className:'muted',textContent:PM.LABEL[f]}),selectFor(r,f)))),
  E('td',{},why,evidenceCell(r),r.kind==='B'?E('label',{className:'verify'},E('input',{type:'checkbox',checked:!!r.verified,onchange:async e=>{PM.setBVerified(r,e.target.checked);await persist();render();}}),' 証憑の画像を見て、日付・金額・取引先を確かめた'):null),
  E('td',{},E('div',{className:'st '+r.status,textContent:PM.STATUS[r.status]+(r.by?`（${r.by}）`:'')+(wst&&registered().has(r.id)?'・freee に登録済み':'')}),
   E('div',{className:'row'},r.status!=='checked'?act('確認','checked'):null,r.status!=='hold'?act('保留','hold'):null,r.status!=='open'?act('戻す','open'):null)));
}

function viewList(v,job){
 const s=PM.summary(rows),bulk=PM.bulkCheckable(rows,M).length;
 const who=E('input',{id:'reviewer',value:reviewer,placeholder:'確認する人の名前',size:14,onchange:async e=>{reviewer=e.target.value.trim().slice(0,40);await chrome.storage.local.set({reviewer});}});
 const sel=(key,opts)=>{const e=E('select',{},...opts.map(([v,t])=>E('option',{value:v,textContent:t})));e.value=filter[key];e.onchange=()=>{filter[key]=e.value;render();};return e;};
 const list=rows.filter(r=>(filter.level==='all'||r.level===filter.level)&&(filter.status==='all'||r.status===filter.status));
 v.append(E('div',{className:'ds-section-title',textContent:'明細と登録案'}));
 v.append(E('div',{className:'ds-row'},
  UI.radios('status',[['all','すべて',rows.length],['open','未確認',rows.filter(r=>r.status==='open').length],['checked','確認済み',rows.filter(r=>r.status==='checked').length],['hold','保留',rows.filter(r=>r.status==='hold').length]],filter.status,v=>{filter.status=v;render();},{label:'状態で絞り込む'}),
  sel('level',[['all','確度：すべて'],['high','高'],['mid','中'],['low','低'],['human','人が決める'],['tatekae','立替']]),
  UI.pulldown('道具',[{label:'CSV で保存',run:()=>saveCSV()},{label:'freee からもう一度読む',run:()=>refreshFromFreee()},{label:'この PC の明細の写しを消す',danger:true,run:()=>dropCopy()}]),
  E('span',{className:'ds-muted',textContent:`${list.length}件を表示（全 ${rows.length}件）`}),
  E('span',{style:'flex:1'}),who,
  E('button',{className:'btn',id:'bulk',textContent:`「高」で修正していない ${bulk}件をまとめて確認`,disabled:!bulk,onclick:async()=>{PM.bulkCheck(rows,M,reviewer||null);await persist();render();}})));
 if(flash)v.append(errBox(flash));
 v.append(E('div',{className:'tablewrap'},E('table',{id:'list',className:listAnimated?'':'anim'},E('thead',{},E('tr',{},...['日付・口座','摘要','金額','確度','案（修正できます）','理由・証憑','状態'].map(t=>E('th',{textContent:t})))),E('tbody',{},...list.map(rowEl)))));
 listAnimated=true;
 if(!list.length)v.append(E('p',{className:'muted',textContent:'条件に合う明細はありません'}));
 v.append(E('div',{className:'ds-section-title',textContent:'内訳と道具'}));
 v.append(UI.accordion({id:'tools',open:accOpen.tools??false,onToggle:o=>{accOpen.tools=o;},title:'内訳と道具',sub:`未処理 ${s.total}件・確認済み ${s.byStatus.checked}件・合計 ${yen(s.checkedAmount)}`},E('div',{},
  E('p',{},`明細 ${set.from} 〜 ${set.to}・作成 ${new Date(set.at).toLocaleString('ja-JP')}・API ${set.calls}回・過去の明細と取引の突き合わせ ${set.link.linked}/${set.link.txns}件（一意でない ${set.link.ambiguous}件は学習に使っていません）`),
  E('div',{className:'stats'},...[['未処理の明細',s.total],['高',s.byLevel.high],['中',s.byLevel.mid],['低',s.byLevel.low],['人が決める',s.byLevel.human],['立替',s.byLevel.tatekae||0],['修正した',s.edited],['確認済み',s.byStatus.checked]].map(([k,n])=>E('div',{},E('b',{textContent:String(n)}),E('span',{textContent:k})))),
  skipped?E('p',{className:'err',textContent:`前に保存した修正のうち ${skipped}件は、明細が変わったかマスタにないため当てませんでした`}):null,
  E('div',{className:'row'},
   E('button',{id:'csv',textContent:'CSVで保存',onclick:()=>saveCSV()}),
   E('button',{id:'remake',textContent:'freee からもう一度読む',onclick:async()=>{await chrome.storage.local.remove(['proposalSet','proposalJob']);await load();render();}}),
   E('button',{id:'drop',textContent:'取得結果を消す',title:'この PC に置いた明細の写しを消します（修正と確認の記録は残ります）',onclick:()=>dropCopy()}),
  ),
  E('p',{className:'muted',textContent:'「低」「人が決める」「立替」はまとめて確認できません。1件ずつ見てください。'}),
  job?.state==='running'?E('p',{},`読み取り中：${job.step}`):null)));
 viewEvidence(v);
 viewWrite(v);
}

/* ---------- 段階2（試作）：確認済みを freee に登録する（テスト事業所で試す）。送るのは本体（background）。ここは頼むだけ ---------- */
const registered=()=>new Set((wst?.log||[]).filter(e=>e.company.id===set.company.id).flatMap(e=>e.results.filter(r=>['done','sending','unknown'].includes(r.state)&&!(e.undone||[]).some(u=>u.txnId===r.txnId&&u.state==='undone')).map(r=>r.txnId)));
function settleCard(){
 const st=settle,acc=M.account_item_id,first=acc.filter(x=>/事業主借|役員借入金|役員|未払金|立替/.test(x.name)),rest=acc.filter(x=>!first.includes(x));
 const sel=E('select',{id:'settleAcct'},E('option',{value:'',textContent:'（相手科目を選ぶ）'}),...first.map(x=>E('option',{value:String(x.id),textContent:x.name})),E('option',{disabled:true,textContent:'──────'}),...rest.map(x=>E('option',{value:String(x.id),textContent:x.name})));
 if(st?.type==='private')sel.value=String(st.account_item_id);
 const type=E('select',{id:'settleType'},E('option',{value:'private',textContent:'その科目で決済する（事業主借・役員借入金など）'}),E('option',{value:'unsettled',textContent:'未決済で登録する（あとで精算：未払金など）'}));type.value=st?.type||'private';
 const name=st?.type==='private'?PM.nameOf(M,'account_item_id',st.account_item_id):st?.type==='unsettled'?'未決済':'未設定';
 return E('div',{className:'card'},E('b',{textContent:`立替経費の相手科目：${name}`}),
  E('div',{className:'row'},type,sel,E('button',{id:'settleSave',textContent:'この事業所の設定にする',onclick:async()=>{const r=await chrome.runtime.sendMessage({type:'write/settle',confirmId:String(set.company.id),settle:{type:type.value,account_item_id:sel.value}});wflash=r?.ok?'':r?.reason;settle=(await get('settleSettings',{}))[set.company.id]||null;render();}})),
  E('p',{className:'muted',textContent:'立替経費（明細のない証憑）を登録するときの、もう一方の科目です。個人なら事業主借、法人なら役員借入金・未払金などを選びます。'}));
}
function viewWrite(v){
 if(!wst)return;
 const reg=registered(),checked=rows.filter(r=>r.status==='checked'&&!reg.has(r.id)&&!PM.cannotCheck(r,M));
 const ready=checked.filter(r=>!r.evidence||ev.files.has(r.evidence.hash)),needFile=checked.filter(r=>r.evidence&&!ev.files.has(r.evidence.hash)),total=ready.reduce((s,r)=>s+r.amount,0);
 const cid=E('input',{id:'wConfirm',placeholder:'事業所ID',size:10}),tok=E('input',{id:'wToken',type:'password',placeholder:'書き込み用のアクセストークン',size:28,autocomplete:'off'});
 const S={done:'登録した',skipped:'送らなかった',failed:'失敗',unknown:'要確認',sending:'途中で止まった（要確認：freee の画面で確かめてください）',undone:'取り消した'};
 v.append(E('div',{className:'card',id:'write'},
  E('h1',{},'freee に登録する（試作・開発用テスト事業所で試してください）'),
  E('p',{},'「確認済み」の明細を1件ずつ登録します。証憑のない明細は「明細から取引を登録」、証憑の付いた明細は、証憑をファイルボックスに上げて証憑付きの取引を作り、明細と消し込みます（明細は消込済みになります）。送る直前に明細を読み直し、未処理でなかったり日付・金額が変わっていれば送りません。取り消しは「消込を外す」で、freee が取引を消します。'),
  wst.hasToken?E('div',{className:'row'},E('span',{className:'st checked',textContent:`書き込み用のトークン：入っています（事業所ID ${wst.tokenCompany}。ブラウザを閉じると消えます）`}),E('button',{id:'wForget',textContent:'トークンを消す',onclick:async()=>{await chrome.runtime.sendMessage({type:'write/forget'});await loadWrite();render();}}))
   :E('div',{className:'row'},tok,E('button',{id:'wSetToken',textContent:'トークンを入れる',onclick:async()=>{const r=await chrome.runtime.sendMessage({type:'write/setToken',token:tok.value,confirmId:cid.value});tok.value='';wflash=r?.ok?'':r?.reason;await loadWrite();render();}})),
  E('div',{className:'row'},cid,
   E('button',{className:'btn',id:'wRegister',disabled:!ready.length||!wst.hasToken||wst.busy,textContent:`確認済みの ${ready.length}件（${yen(total)}）を登録する`,onclick:async e=>{e.target.disabled=true;await registerReady(cid.value);}})),
  needFile.length?E('p',{className:'err',textContent:`証憑のファイルをもう一度読み込むと送れる明細が ${needFile.length}件あります（ファイルはこの画面を閉じると消えるため）`}):null,
  settleCard(),
  E('div',{className:'row'},E('b',{textContent:'作業台帳'}),E('span',{className:'muted',textContent:'登録の記録（事業所・明細・取引・証憑の印・結果・確認した人）。トークンは入りません。保存しておくと、ブラウザの記録が消えても二重登録を防げます'}),
   E('button',{id:'ledgerSave',textContent:'作業台帳を保存',onclick:async()=>{const r=await chrome.runtime.sendMessage({type:'write/exportLog',confirmId:String(set.company.id)});if(!r?.ok)return UI.toast(r?.reason||'保存できませんでした','err');
    const url=URL.createObjectURL(new Blob([JSON.stringify(r.ledger,null,1)],{type:'application/json'}));try{await chrome.downloads.download({url,filename:`作業台帳_${set.company.id}_${new Date().toISOString().slice(0,10)}.json`,saveAs:true});}finally{setTimeout(()=>URL.revokeObjectURL(url),60000);}}}),
   E('label',{className:'ds-btn ds-btn--sm',textContent:'作業台帳を読み込む'},E('input',{type:'file',accept:'.json,application/json',style:'display:none',onchange:async e=>{try{const L=JSON.parse(await e.target.files[0].text());const r=await chrome.runtime.sendMessage({type:'write/importLog',confirmId:String(set.company.id),ledger:L});
    UI.toast(r?.ok?`作業台帳を読み込みました（${r.added}件。重なり・形の違う ${r.ignored}件は入れていません）`:r?.reason||'読み込めませんでした',r?.ok?'ok':'err');await loadWrite();render();}catch{UI.toast('作業台帳を読めませんでした','err');}}}))),
  errBox(wflash),
  ...(wst.log||[]).filter(e=>e.company.id===set.company.id).map(e=>{
   const c=k=>e.results.filter(r=>r.state===k).length,u=(e.undone||[]).filter(x=>x.state==='undone').length;
   return E('div',{className:'card'},E('div',{className:'row'},E('b',{textContent:`${new Date(e.at).toLocaleString('ja-JP')}　${e.count}件`}),
     E('span',{className:'muted',textContent:`登録 ${c('done')}・送らなかった ${c('skipped')}・失敗 ${c('failed')}・要確認 ${c('unknown')}${u?`・取り消し ${u}`:''}${e.by?`・確認：${e.by}`:''}`}),
     c('done')>u?E('button',{textContent:'この登録を取り消す',onclick:async()=>{if(!await UI.modal({title:'この登録を取り消しますか？',body:'この登録で作った取引の消込を外し、取引を消します。人が修正した取引は消しません。証憑はファイルボックスに残ります。',ok:'取り消す',tone:'danger',details:[['事業所',`${set.company.name}（ID ${set.company.id}）`],['登録した日時',new Date(e.at).toLocaleString('ja-JP')],['件数',`${c('done')-u}件`]]}))return;const r=await chrome.runtime.sendMessage({type:'write/undo',runId:e.runId,confirmId:String(set.company.id)});wflash=r?.ok?'':r?.reason;await loadWrite();render();}}):null),
    E('ul',{className:'why'},...e.results.filter(r=>r.state!=='done').map(r=>E('li',{textContent:`明細 ${r.txnId}：${S[r.state]||r.state} ${r.reason||''}`})),...(e.undone||[]).filter(x=>x.state!=='undone').map(x=>E('li',{textContent:`取り消し 明細 ${x.txnId}：${S[x.state]||x.state} ${x.reason||''}`}))));
  })));
}
function readyRows(){
 const reg=registered();return rows.filter(r=>r.status==='checked'&&!reg.has(r.id)&&!PM.cannotCheck(r,M)&&(!r.evidence||ev.files.has(r.evidence.hash)));
}
/** 確認済みを登録する（「登録する」ボタンとヒーローの共通）。confirmId は人が確かめた事業所ID */
async function registerReady(confirmId){
 const ready=readyRows(),total=ready.reduce((s,r)=>s+r.amount,0);if(!ready.length)return;
 if(!await UI.modal({title:'freee に登録しますか？',body:'送る直前に明細を読み直し、変わっていれば送りません。登録したものは、あとで取り消せます。',ok:`${ready.length}件を登録する`,
  details:[['事業所',`${set.company.name}（ID ${set.company.id}）`],['件数',`${ready.length}件（証憑付き ${ready.filter(r=>r.evidence).length}件・立替 ${ready.filter(r=>r.kind==='B').length}件）`],['合計',yen(total)]]})){render();return;}
 wflash='登録しています…';heroBusy='freee に登録しています';render();
 try{
 // 証憑のファイルは大きくなりうるので、証憑付きは5件ずつに分けて送る（1回の受け渡しを小さくする）
 const plain=ready.filter(x=>!x.evidence),withFile=ready.filter(x=>x.evidence),groups=[...(plain.length?[plain]:[])];
 for(let i=0;i<withFile.length;i+=5)groups.push(withFile.slice(i,i+5));
 const msgs=[];
 for(const g of groups){
  const files={};for(const x of g)if(x.evidence){const f=ev.files.get(x.evidence.hash);files[x.id]={name:f.name,mime:f.mime,b64:await b64(f.bytes)};}
  const digest=await hex(new TextEncoder().encode(PM.planText(set.company.id,g)));   // 確かめの画面で見せた内容の印。本体が保存から組み立てた内容と違えば送らない
  const r=await chrome.runtime.sendMessage({type:'write/register',confirmId,txnIds:g.map(x=>x.id),files,digest});if(!r?.ok)msgs.push(r?.reason);
 }
 wflash=msgs.filter(Boolean).join('／');UI.toast(msgs.length?'登録で止まったものがあります。記録を見てください':'freee に登録しました',msgs.length?'err':'ok');
 }catch(e){wflash='登録の途中で止まりました：'+e.message+'（登録の記録を見て、freee の画面で確かめてください）';}
 finally{heroBusy='';await loadWrite().catch(()=>{});render();}
}

/* ---------- ヒーロー：「次にやること」を1つだけ出し、ボタン1つで進める（最終のねらいは、ボタン一つで記帳が終わること） ----------
   つなぐ → freee から読む → 証憑を読む → 確認する → 登録する。人が決めるところ（事業所の確かめ・「低」「人が決める」「立替」の確認・登録の最後の確認）は、人に返す */
const STEPS=['つなぐ','明細を読む','証憑を読む','確認する','登録する'];
function nextStep(job){
 const reg=wst&&set?registered():new Set();
 if(!set){
  if(job?.state==='running')return {i:1,title:'freee から明細を読んでいます',lead:`${job.step}（API ${job.calls}回）`,busy:true,log:auto.log};
  if(!company)return {i:0,title:'まず freee につなぎます',lead:'下の「開発用テスト事業所で試す」にトークンを貼ってつなぐか、ポップアップで freee にログインしてください。',label:'つなぐ欄へ',run:()=>document.getElementById('testConnect')?.scrollIntoView({behavior:'smooth'})};
  return {i:1,title:`「${company.name}」の記帳を始めます`,lead:'ボタン1回で、freee から明細を読み（読み取りだけ）、案を作り、Google ドライブの証憑を読んで、人の確認が要る所で止まります。freee への登録は、最後に人が押すまで送りません。',
   label:'記帳を進める（確認待ちまで）',run:()=>autoRun()};
 }
 if(heroBusy)return {i:/登録|取り消/.test(heroBusy)?4:auto.i??2,title:heroBusy,lead:ev.busy||'',busy:true,log:auto.log};
 if(drivePath!==null&&!ev.files.size&&!ev.skipDrive)return {i:2,title:'証憑を読みます',lead:`Google ドライブのフォルダ「${drivePath||'（いちばん上）'}」の領収書・請求書を、この PC の Claude が読み、合う明細に付けます。明細に合わないものは立替経費の行になります。`,
  label:'記帳を進める（確認待ちまで）',run:()=>autoRun(),alt:{label:'今回は証憑なしで進める',run:()=>{ev.skipDrive=true;render();}}};
 const bulk=PM.bulkCheckable(rows,M).filter(r=>!reg.has(r.id));
 if(bulk.length)return {i:3,title:`確度「高」の ${bulk.length}件をまとめて確認できます`,lead:'過去に同じ摘要で毎回同じ登録をしている明細です。まとめて確認済みにします（あとで1件ずつ戻せます）。',label:`「高」${bulk.length}件をまとめて確認`,
  run:async()=>{if(!await UI.modal({title:`「高」の ${bulk.length}件を確認済みにしますか？`,body:'過去に同じ摘要で毎回同じ登録をしている明細です。freee にはまだ送りません（登録は最後にもう一度確かめます）。あとで1件ずつ「戻す」で戻せます。',ok:'確認済みにする',details:[['件数',`${bulk.length}件`],['合計',yen(bulk.reduce((s,r)=>s+r.amount,0))],['確認した人',reviewer||'（名前なし）']]}))return;
  for(const r of bulk)PM.setStatus(r,'checked',M,reviewer||null);await persist();UI.toast(`「高」${bulk.length}件を確認済みにしました`);}};
 const open=rows.filter(r=>r.status==='open'&&!reg.has(r.id));
 if(open.length)return {i:3,title:`人が決める明細が ${open.length}件あります`,lead:'「中」「低」「人が決める」「立替」は1件ずつ見て、科目・税区分を選んで「確認」を押してください。',label:`${open.length}件を確認する`,
  run:()=>{filter={level:'all',status:'open'};render();setTimeout(()=>document.getElementById('list')?.scrollIntoView({behavior:'smooth'}),0);}};
 const ready=readyRows();
 if(ready.length&&wst&&!wst.hasToken)return {i:4,title:`確認済みの ${ready.length}件を登録できます`,lead:'freee に書き込むためのトークンを入れてください（開発用テスト事業所のみ）。',label:'トークンを入れる欄へ',run:()=>document.getElementById('write')?.scrollIntoView({behavior:'smooth'})};
 if(ready.length&&wst)return {i:4,title:`確認済みの ${ready.length}件（${yen(ready.reduce((s,r)=>s+r.amount,0))}）を freee に登録します`,lead:'送る直前に明細を読み直し、変わっていれば送りません。登録したものは、あとで取り消せます。',label:`${ready.length}件を freee に登録`,run:()=>registerReady(String(set.company.id))};
 const need=rows.filter(r=>r.status==='checked'&&r.evidence&&!ev.files.has(r.evidence.hash)&&!reg.has(r.id));
 if(need.length)return {i:4,title:`証憑をもう一度読むと登録できる明細が ${need.length}件あります`,lead:'証憑のファイルは画面を閉じると消えるため、もう一度読み込んでください。',label:'証憑を読み込む欄へ',run:()=>document.getElementById('evidence')?.scrollIntoView({behavior:'smooth'})};
 const unsure=(wst?.log||[]).filter(e=>e.company.id===set.company.id).flatMap(e=>e.results.filter(r=>['unknown','sending'].includes(r.state)&&!(e.undone||[]).some(u=>u.txnId===r.txnId&&u.state==='undone')));
 if(unsure.length)return {i:4,title:`結果を確かめる必要がある登録が ${unsure.length}件あります`,lead:'通信が切れるなどして、freee に登録できたか分からないものです。もう一度は送りません。freee の画面で管理番号（v46-…）の取引を確かめてください。',label:'登録の記録を見る',run:()=>document.getElementById('write')?.scrollIntoView({behavior:'smooth'})};
 if(!wst&&rows.some(r=>r.status==='checked'))return {i:4,title:'登録の状態を読めませんでした',lead:'画面を開き直してください。',label:'もう一度読む',run:async()=>{await loadWrite();}};
 const hold=rows.filter(r=>r.status==='hold').length;
 return {i:5,done:true,title:'この事業所の記帳は終わりました',lead:hold?`保留にした明細が ${hold}件あります。`:'未処理の明細はすべて確認・登録しました。'};
}
function viewHero(v,job){
 const n=nextStep(job),key=n.title;animateNow=key!==lastStep;lastStep=key;
 const noDrive=set&&drivePath===null&&!ev.files.size;
 v.append(E('ol',{className:'ds-steps'},...STEPS.map((t,i)=>E('li',{className:i===2&&noDrive&&n.i>2?'is-skip':i<n.i||n.done?'is-done':i===n.i?'is-now':'','data-n':String(i+1),textContent:i===2&&noDrive&&n.i>2?t+'（設定なし）':t}))));
 v.append(E('section',{className:'ds-hero'+(n.done?' ds-hero--done':'')+(animateNow?' is-new':''),id:'hero',role:'status','aria-live':'polite'},
  (set||company)?E('div',{className:'ds-hero__company',textContent:`${(set?.company||company).name}（事業所ID ${(set?.company||company).id}）`}):null,
  E('div',{className:'ds-hero__title',textContent:n.title}),
  n.lead?E('p',{className:'ds-hero__lead',textContent:n.lead}):null,
  n.busy?E('div',{className:'ds-progress'},E('i')):null,
  (n.log||auto.last)?.length?E('ol',{className:'ui-runlog','aria-label':'自動で進めた記録'},...(n.log||auto.last).map(x=>E('li',{className:'is-'+x.state},E('span',{className:'ui-runlog__mark','aria-hidden':'true',textContent:x.state==='done'?'✓':x.state==='run'?'…':x.state==='skip'?'–':'!'}),E('span',{textContent:x.text})))):null,
  n.label?E('button',{className:'ds-btn ds-btn--primary ds-btn--lg',id:'heroGo',textContent:n.label,onclick:async e=>{if(heroRunning)return;heroRunning=true;e.target.disabled=true;heroMsg=null;try{await n.run();}catch(x){heroMsg={t:'err',m:x.message};}finally{heroRunning=false;heroBusy='';render();}}}):null,
  n.alt?E('div',{className:'ds-hero__sub'},E('button',{className:'ds-btn ds-btn--ghost',textContent:n.alt.label,disabled:heroRunning,onclick:n.alt.run})):null,
  heroMsg?E('div',{className:'ds-alert ds-alert--'+heroMsg.t,textContent:heroMsg.m}):null,
  set&&rows.length?dashboard():null));
}
/* インフォグラフィック：確度の内訳（ドーナツ図）と、記帳の進み具合（帯グラフ）、数字はカウントアップ */
function dashboard(){
 const reg=wst?registered():new Set(),lv=PM.summary(rows).byLevel,C={high:'#0f8a5f',mid:'#1463d6',low:'#c27a12',human:'#c2323f',tatekae:'#5b3fb0'};
 const done=rows.filter(r=>reg.has(r.id)).length,checked=rows.filter(r=>r.status==='checked'&&!reg.has(r.id)).length,hold=rows.filter(r=>r.status==='hold').length,open=rows.length-done-checked-hold;
 const inst=!animateNow,kpi=(label,val,fmt)=>{const b=E('b',{textContent:'0'});UI.countUp(b,val,{format:fmt||(v=>v.toLocaleString('ja-JP')),instant:inst});return E('div',{className:'ui-kpi'},b,E('span',{textContent:label}));};
 const center=E('div',{},E('b',{}),E('span',{textContent:'明細'}));UI.countUp(center.firstChild,rows.length,{instant:inst});
 return E('div',{className:'ui-dash'},
  UI.donut([{label:'高',value:lv.high,color:C.high},{label:'中',value:lv.mid,color:C.mid},{label:'低',value:lv.low,color:C.low},{label:'人が決める',value:lv.human,color:C.human},{label:'立替',value:lv.tatekae||0,color:C.tatekae}],{center,label:'確度の内訳',instant:inst}),
  E('div',{},E('div',{className:'ui-kpis'},kpi('未処理の明細',rows.length),kpi('確認済みの合計',rows.filter(r=>r.status==='checked').reduce((s,r)=>s+(r.amount||0),0),v=>v.toLocaleString('ja-JP')+'円'),kpi('証憑の付いた明細',rows.filter(r=>r.evidence).length)),
   UI.meter([{label:'登録済み',value:done,color:'#0f8a5f'},{label:'確認済み',value:checked,color:'#1463d6'},{label:'保留',value:hold,color:'#c27a12'},{label:'未確認',value:Math.max(0,open),color:'#c3cfdf'}],{label:'記帳の進み具合',instant:inst})));
}
/** CSV で保存（ボタンとプルダウンの共通） */
async function saveCSV(){
 const url=URL.createObjectURL(new Blob([PM.toCSV(rows,M)],{type:'text/csv'}));
 try{await chrome.downloads.download({url,filename:`登録案_${set.company.id}_${set.to}.csv`,saveAs:true});}finally{setTimeout(()=>URL.revokeObjectURL(url),60000);}
}
/** この PC に置いた明細の写しを消す（修正と確認の記録は残る） */
async function dropCopy(){await chrome.storage.local.remove(['proposalSet','proposalJob']);await load();render();}
/* プルトゥリフレッシュ・ドロワーの「もう一度読む」：freee から読み直す（人が確かめてから） */
async function refreshFromFreee(){
 const c=set?.company||company;if(!c)return UI.toast('先に freee につないでください','err');
 if(!await UI.modal({title:'freee からもう一度読みますか？',body:'今の明細の写しを捨てて、freee から読み直します。修正と確認の記録は残ります。',ok:'読み直す',details:[['事業所',`${c.name}（ID ${c.id}）`]]}))return;
 await chrome.storage.local.remove(['proposalSet','proposalJob']);await load();
 const r=await chrome.runtime.sendMessage({type:'api/proposals',confirmId:String(c.id)});
 if(!r?.ok)UI.toast(r?.reason||'読み直せませんでした','err');else UI.toast('freee から読み直しています','info');
 render();
}
async function loadWrite(){wst=await chrome.runtime.sendMessage({type:'write/status'});if(!wst?.ok)wst=null;}

async function render(){
 const v=$('#view'),job=await get('proposalJob',null),y=window.scrollY;v.replaceChildren();
 const n0=nextStep(job),co=set?.company||company;
 v.append(UI.breadcrumbs([{label:'Review Link'},...(co?[{label:co.name}]:[]),{label:'記帳',run:()=>window.scrollTo({top:0,behavior:'smooth'})},{label:STEPS[Math.min(n0.i,4)]+(n0.done?'（完了）':'')}]));
 viewHero(v,job);
 if(!set){viewStart(v,job);viewTestConnect(v);}else viewList(v,job);
 window.scrollTo(0,y);
}
chrome.storage.onChanged.addListener(async(ch,area)=>{if(area!=='local'||autoRunning)return;if(ch.proposalSet||ch.apiCompany){await load();render();}else if(ch.proposalJob)render();});
async function moveBridgeCode(){const c=await get('bridgeCode','');if(c){await chrome.storage.session.set({bridgeCode:c});await chrome.storage.local.remove('bridgeCode');}}
function initChrome(){
 const go=sel=>()=>{const el=document.querySelector(sel);if(el){if(el.tagName==='DETAILS')el.open=true;el.scrollIntoView({behavior:'smooth'});}};
 const menu=UI.hamburger([{icon:'⌂',label:'記帳の流れ（いちばん上）',run:()=>window.scrollTo({top:0,behavior:'smooth'})},{icon:'≡',label:'明細と登録案',run:go('#list')},{icon:'🧾',label:'証憑',run:go('#evidence')},
  {icon:'⇪',label:'freee に登録・記録',run:go('#write')},{icon:'↻',label:'freee からもう一度読む',run:()=>refreshFromFreee()},{icon:'⚙',label:'開発用テスト事業所につなぐ',run:go('#testConnect')}]);
 document.querySelector('header')?.prepend(menu);
 UI.pullToRefresh(()=>refreshFromFreee());
}
initChrome();
moveBridgeCode().then(load).then(loadWrite).then(render);
