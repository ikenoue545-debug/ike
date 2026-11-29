// ボタン1回で「freee から明細を読む → ドライブの証憑を読む → 人の確認待ちで止まる」を拡張機能の中で通しで動かす。
// 自動の流れでは freee に何も書かず、確認済みにもしないことを確かめる。そのあと人が確認して登録を押すと登録される。
//   node tests/ui-extension-oneclick.js              確かめる
//   node tests/ui-extension-oneclick.js --record DIR 確かめながら録画（DIR/ボタン一つで記帳_デモ.webm）
// 架空の freee（ext-harness）・偽の claude（tools/claude_bridge/tests/fake_claude.py）・架空の証憑だけを使う。本物には接続しない
'use strict';
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),{spawn}=require('child_process');
const H=require('./ext-harness'),FB=require('./fixtures/fake-bookkeeping');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'/opt/node22/lib/node_modules/playwright');
const ROOT=path.join(__dirname,'..'),PORT=47615;
const ri=process.argv.indexOf('--record'),OUT=ri>0?path.resolve(process.argv[ri+1]||'demo'):null;
const wait=ms=>new Promise(r=>setTimeout(r,OUT?ms:0));
const results=[];const check=async(label,fn)=>{try{await fn();results.push(['OK',label]);}catch(e){results.push(['NG',label+'：'+e.message]);}};

// 架空の証憑（PNG。tEXt「fake-evidence」に、Claude が読むはずの値）。2件は未処理の明細に合い（C）、1件は合わない（立替経費 B）
const DOCS=[
 {file:'2026-11-05_架空通信_請求書.png',title:'ご請求書（領収済）',store:'架空通信株式会社',date:'2026-11-05',lines:[['インターネット回線 11月分',5500]],kind:'invoice',reg:'T9000000000011',acct:'通信費'},
 {file:'2026-11-15_架空商店.png',title:'領 収 書',store:'架空商店',date:'2026-11-15',lines:[['事務用品',1290]],kind:'receipt',reg:'T9000000000012',acct:'消耗品費'},
 {file:'2026-11-22_架空文具店_立替.png',title:'領 収 書',store:'架空文具店',date:'2026-11-22',lines:[['ファイル・付箋',2750]],kind:'receipt',reg:'T9000000000013',acct:'消耗品費'},
];
function pngWithText(buf,key,text){
 const crc=b=>{let c,t=[];for(let n=0;n<256;n++){c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c>>>0;}let x=0xffffffff;for(const v of b)x=t[(x^v)&255]^(x>>>8);return (x^0xffffffff)>>>0;};
 const data=Buffer.concat([Buffer.from(key,'latin1'),Buffer.from([0]),Buffer.from(text,'utf8')]),type=Buffer.from('tEXt');
 const len=Buffer.alloc(4);len.writeUInt32BE(data.length);const c=Buffer.alloc(4);c.writeUInt32BE(crc(Buffer.concat([type,data])));
 return Buffer.concat([buf.subarray(0,33),len,type,data,c,buf.subarray(33)]);
}
async function makeDocs(dir){
 const b=await chromium.launch({executablePath:require('./chrome-path').chromePath()}),p=await b.newPage({deviceScaleFactor:1});
 for(const d of DOCS){
  const t=d.lines.reduce((s,l)=>s+l[1],0),y=n=>'¥'+n.toLocaleString('ja-JP');
  await p.setContent(`<html lang="ja"><body style="margin:0;background:#fff"><div id="r" style="width:300px;padding:22px;font:14px 'Noto Sans JP','IPAPGothic',sans-serif;color:#222;background:#fffdf7;border:1px solid #ddd">
   <div style="text-align:center;font-size:17px;font-weight:700">${d.store}</div><div style="text-align:center;letter-spacing:.3em;margin:6px 0">${d.title}</div>
   <div style="text-align:center;font-size:12px">${d.date.slice(0,4)}年${+d.date.slice(5,7)}月${+d.date.slice(8)}日</div><hr style="border:0;border-top:1px dashed #999">
   ${d.lines.map(([n,a])=>`<div style="display:flex;justify-content:space-between"><span>${n}</span><span>${y(a)}</span></div>`).join('')}<hr style="border:0;border-top:1px dashed #999">
   <div style="display:flex;justify-content:space-between;font-size:18px;font-weight:700"><span>合計</span><span>${y(t)}</span></div><div style="font-size:11px">（10%対象 ${y(t)}）</div>
   <div style="font-size:11px;margin-top:6px">登録番号 ${d.reg}</div><div style="text-align:center;font-size:11px;color:#888;margin-top:8px">架空の証憑（テスト用）</div></div></body></html>`);
  const png=await p.locator('#r').screenshot();
  const facts={kind:d.kind,date:d.date,total:t,counterparty:d.store,registration_no:d.reg,tax_lines:[{rate:10,amount:t}],items_summary:d.lines.map(l=>l[0]).join('・'),payment_method:null,suggested_account:d.acct,confidence:'high',notes:''};
  fs.writeFileSync(path.join(dir,d.file),pngWithText(png,'fake-evidence',JSON.stringify(facts)));
 }
 await b.close();
}
async function startBridge(root,extId){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'evb-'));
 // Windows では sh が使えないので、架空の claude の起動役は .cmd にする。設定フォルダは APPDATA
 const win=process.platform==='win32',py=win?'python':'python3',fake=path.join(ROOT,'tools/claude_bridge/tests/fake_claude.py');
 const launcher=path.join(tmp,win?'claude.cmd':'claude');
 if(win)fs.writeFileSync(launcher,`@${py} "${fake}" %*\r\n`);else{fs.writeFileSync(launcher,`#!/bin/sh\nexec python3 ${fake} "$@"\n`);fs.chmodSync(launcher,0o755);}
 const env={...process.env,XDG_CONFIG_HOME:tmp,APPDATA:tmp,CLAUDE_BIN:launcher,PYTHONUNBUFFERED:'1',PYTHONIOENCODING:'utf-8'};
 const proc=spawn(py,[path.join(ROOT,'tools/claude_bridge/bridge.py'),'--port',String(PORT),'--evidence-root',root,'--extension-id',extId],{env,stdio:['ignore','pipe','pipe']});
 let out='';proc.stdout.on('data',d=>out+=d);proc.stderr.on('data',d=>{if(process.env.EV_DEBUG)process.stderr.write(d);});
 for(let i=0;i<100&&!/Ctrl\+C/.test(out);i++)await new Promise(r=>setTimeout(r,100));
 return {proc,code:fs.readFileSync(path.join(tmp,'jikeika-claude-bridge','pairing-code'),'utf8').trim()};
}

(async()=>{
 const drive=fs.mkdtempSync(path.join(os.tmpdir(),'drive-')),month=path.join(drive,'証憑','K001_架空商事','2026-11');fs.mkdirSync(month,{recursive:true});
 await makeDocs(month);
 const vdir=OUT&&fs.mkdtempSync(path.join(os.tmpdir(),'jikeika-video-'));
 const {ctx,sw,extId,close}=await H.open({fastApi:true,...(OUT?{recordVideo:{dir:vdir,size:{width:1280,height:720}}}:{})});
 const br=await startBridge(drive,extId);   // 中継役には、この拡張機能の ID を登録して起動する
 await sw.evaluate(()=>chrome.storage.local.set({consent:{at:new Date().toISOString(),by:'デモ'}}));
 const p=await ctx.newPage(),errors=[];p.on('pageerror',e=>{errors.push(e.message);if(process.env.STACK)console.error(e.stack);});
 let dialogs=0;p.on('dialog',d=>{dialogs++;d.accept();});
 const caption=async t=>{if(!OUT)return;await p.evaluate(t=>{let c=document.getElementById('demo-cap');if(!c){c=document.createElement('div');c.id='demo-cap';c.style.cssText='position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:99999;background:rgba(5,12,24,.94);color:#fff;border:1px solid #ffcf8a;border-radius:12px;padding:10px 18px;font:600 16px "Noto Sans JP","Yu Gothic",sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.5);max-width:90%;text-align:center';document.body.appendChild(c);}c.textContent=t;},t);await wait(3300);};
 const D=FB.state(),txn=d=>D.txns.find(t=>t.description===d&&t.date>='2026-11-01');
 const row=t=>p.locator('#list tr',{hasText:t});
 // 上に固定した見出しの下に隠れないよう、画面の真ん中に出してから押す
 const press=async loc=>{await loc.evaluate(e=>e.scrollIntoView({block:'center'}));await wait(300);await loc.click();};
 try{
  await p.goto(`chrome-extension://${extId}/proposals.html`);await p.waitForSelector('#tConnect');
  await caption('ボタン1回で、明細と証憑を読んで人の確認待ちまで進めます（架空の freee・架空の証憑です）');
  await p.fill('#tToken','dev-test-token-'+'x'.repeat(24));await p.fill('#tCompany','1');await p.click('#tConnect');
  await p.waitForFunction(()=>/につなぎました/.test(document.querySelector('#tMsg')?.textContent||''));
  // 前の月に設定した中継役のペアリングコードと証憑のフォルダ（事業所ごとに覚えている）
  await sw.evaluate(c=>chrome.storage.local.set({bridgeCode:c,drivePaths:{1:'証憑/K001_架空商事/2026-11'}}),br.code);
  await p.reload();await p.waitForSelector('#heroGo');
  const before=H.apiLog.length;
  await check('主ボタンは「記帳を進める（確認待ちまで）」',async()=>assert.match(await p.textContent('#heroGo'),/記帳を進める（確認待ちまで）/));
  await p.click('#heroGo');
  await p.waitForSelector('dialog.ui-modal');
  const modalText=await p.textContent('dialog.ui-modal');
  await check('始める前の確かめに、事業所・証憑のフォルダ・「登録は送りません」が出る',async()=>{assert.match(modalText,/開発用テスト事業所/);assert.match(modalText,/K001_架空商事\/2026-11/);assert.match(modalText,/登録は送りません/);});
  await caption('事業所・読む範囲・証憑のフォルダ・止まる所を確かめて、進めます');
  await p.click('#modalOk');
  await p.waitForFunction(()=>/人の確認待ち/.test(document.body.textContent)&&!/証憑を読んでいます|明細を読んでいます/.test(document.body.textContent),null,{timeout:120000});
  await wait(1500);
  await caption('明細を読み、ドライブの証憑を明細に付け、合わない領収書は立替の行にして、人の確認待ちで止まりました');
  await check('ボタン1回で、明細を読み、証憑2件が明細に付き、画像が出る',async()=>assert.ok(await p.locator('#list img.thumb').count()>=2));
  await check('合わない領収書は立替の行になる',async()=>assert.ok(await p.locator('#list tr',{hasText:'架空文具店'}).count()>=1));
  await check('人の確認待ちで止まり、どれも確認済みにしていない',async()=>{const t=await p.textContent('#list');assert.ok(!/確認済み\s*取り消す/.test(t));assert.equal(await p.locator('#list tr',{hasText:'確認済み'}).count(),0);});
  await check('自動の流れでは freee に何も書いていない（読み取りの GET だけ）',async()=>{const w=H.apiLog.slice(before).filter(x=>!x.startsWith('GET'));assert.deepEqual(w,[]);const D=FB.state();assert.equal((D.receipts||[]).length,0);assert.equal(D.deals.filter(d=>/^v46-/.test(d.ref_number||'')).length,0);});
  await check('2回押しても二重に走らない（走り終えた後は次の段へ進むボタン）',async()=>assert.doesNotMatch(await p.textContent('#heroGo'),/記帳を進める（確認待ちまで）/));
  await check('ページのエラーなし',async()=>assert.deepEqual(errors,[]));
 }finally{
  if(OUT){const video=p.video();await p.close();const src=await video.path();await close();fs.mkdirSync(OUT,{recursive:true});const dest=path.join(OUT,'ボタン一つで記帳_デモ.webm');fs.copyFileSync(src,dest);fs.rmSync(vdir,{recursive:true,force:true});console.log('録画：'+dest);}
  else await close();
  br.proc.kill();fs.rmSync(drive,{recursive:true,force:true});
 }
 for(const [x,l] of results)console.log(x,l);
 const ng=results.filter(x=>x[0]==='NG').length;console.log(ng?`NG ${ng}件`:`すべてOK（${results.length}件）`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
