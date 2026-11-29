// v4.6 段階3：拡張機能の中で「ドライブの証憑を Claude で読む → 明細に付けて画像を並べる → 証憑付きで登録（C）・立替経費（B）→ 取り消す」を通しで動かす。
//   node tests/ui-extension-evidence.js              確かめる
//   node tests/ui-extension-evidence.js --record DIR 確かめながら録画（DIR/証憑から登録_デモ.webm）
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
  await caption('ドライブの証憑を画面に出して、そのまま freee に登録します（架空の freee・架空の証憑です）');
  await p.fill('#tToken','dev-test-token-'+'x'.repeat(24));await p.fill('#tCompany','1');await p.click('#tConnect');
  await p.waitForFunction(()=>/につなぎました/.test(document.querySelector('#tMsg')?.textContent||''));
  await p.fill('#confirmId','1');await p.click('#make');await p.waitForSelector('#list',{timeout:120000});
  await p.locator('#evidence').scrollIntoViewIfNeeded();
  await caption('この PC の Claude（中継役）のペアリングコードを入れ、Google ドライブの証憑フォルダを開きます');
  const openEv=()=>p.evaluate(()=>{const d=document.getElementById('evidence');if(d)d.open=true;});
  await openEv();await p.fill('#bridgeCode',br.code);await p.click('#saveCode');await wait(500);
  await openEv();await p.click('#driveOpen');
  for(const dir of ['証憑','K001_架空商事','2026-11']){await p.getByRole('button',{name:'📁 '+dir}).click();await wait(700);}
  await check('ドライブのフォルダの中の証憑が見える（中継役が登録したフォルダの中だけ）',async()=>{await p.waitForFunction(()=>/証憑 3件/.test(document.querySelector('#driveRead')?.textContent||''),null,{timeout:10000});});
  await caption('「このフォルダの証憑を Claude で読む」。日付・金額・取引先を読み、合う明細に付けます');
  await p.click('#driveRead');
  await p.waitForSelector('dialog.ui-modal');await check('はじめてのフォルダは、事業所とフォルダを見せて確かめる',async()=>assert.match(await p.textContent('dialog.ui-modal'),/K001_架空商事/));await p.click('#modalOk');
  await p.waitForFunction(()=>!document.querySelector('#evBusy')&&document.querySelectorAll('#list img.thumb').length>=2,null,{timeout:60000});
  await check('金額・日付・取引先が合う明細2件に証憑が付き、画像が出る',async()=>{
   assert.equal(await row('ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ').locator('img.thumb').count(),1);
   assert.equal(await row('ｶｸｳｼｮｳﾃﾝ').locator('img.thumb').count(),1);
  });
  await check('明細に合わない領収書は「立替経費」の行になる',async()=>{assert.equal(await p.locator('#list tr',{hasText:'架空文具店'}).count(),1);});
  await row('ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ').scrollIntoViewIfNeeded();
  await caption('証憑の画像を横に並べて見比べ、合っていれば確認します（金額・日付は明細の値を使います）');
  await p.fill('#reviewer','架空 確認者');await p.press('#reviewer','Tab');
  for(const t of ['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ','ｶｸｳｼｮｳﾃﾝ']){await press(row(t).getByRole('button',{name:'確認'}));await wait(800);}
  const b=p.locator('#list tr',{hasText:'架空文具店'});await b.scrollIntoViewIfNeeded();
  await caption('立替経費：金額・日付は Claude の読み取りなので、画像を見て確かめた印を付けてから確認します');
  await check('立替経費は「確かめた」の印がないと確認済みにできない',async()=>{await press(b.getByRole('button',{name:'確認'}));await p.waitForSelector('#err');assert.match(await p.textContent('#err'),/確かめた印/);});
  await b.locator('label.verify input').evaluate(e=>e.scrollIntoView({block:'center'}));await b.locator('label.verify input').check();await wait(600);
  await b.locator('select').first().selectOption({label:'消耗品費'}).catch(()=>{});
  await b.locator('select').nth(1).selectOption({label:'課対仕入10%'}).catch(()=>{});await wait(500);
  await press(b.getByRole('button',{name:'確認'}));await wait(800);
  await p.locator('#write').scrollIntoViewIfNeeded();
  await caption('立替の相手科目を事業所ごとに1回決めます（ここでは「未決済で登録（あとで精算）」）');
  await p.selectOption('#settleType','unsettled');await p.click('#settleSave');await wait(800);
  await p.fill('#wConfirm','1');await wait(500);
  await caption('事業所IDを入れて登録。証憑をファイルボックスに上げ、証憑付きの取引を作り、明細と消し込みます');
  await p.click('#wRegister');
  await p.waitForSelector('dialog.ui-modal');dialogs++;await p.click('#modalOk');   // 登録前の確認はモーダル
  await p.waitForFunction(()=>/登録 \d+/.test(document.querySelector('#write')?.textContent||''),null,{timeout:60000});
  await check('C：証憑付きの取引ができ、明細と消し込まれる（2件）',async()=>{
   for(const t of ['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ','ｶｸｳｼｮｳﾃﾝ']){const x=txn(t);assert.equal(x.status,2,t);const d=D.deals.find(d=>d.reconciledTxn===x.id);assert.ok(d,t);assert.equal(d.receipts.length,1);assert.match(d.ref_number,/^v46-/);}
  });
  await check('B：立替経費は証憑付きの未決済の取引になる（明細には触れない）',async()=>{
   const d=D.deals.find(d=>d.amount===2750&&d.issue_date==='2026-11-22');assert.ok(d);assert.equal(d.status,'unsettled');assert.equal(d.receipts.length,1);assert.equal(d.payments.length,0);
  });
  await check('証憑はファイルボックスに3件上がる',async()=>assert.equal((D.receipts||[]).length,3));
  await check('通信は receipts・deals・reconcile と確かめの GET だけ（PUT・create_deal なし）',async()=>{
   const w=H.apiLog.filter(x=>!x.startsWith('GET'));
   assert.ok(w.every(x=>/^POST \/fapi\/api\/1\/(receipts|deals|wallet_txns\/\d+\/reconcile)$/.test(x)),w.join('\n'));
  });
  await caption('登録しました。取り消すと、作った取引を消し、明細は未処理に戻ります（証憑はファイルボックスに残します）');
  await p.getByRole('button',{name:'この登録を取り消す'}).click();
  await p.waitForSelector('dialog.ui-modal');dialogs++;await p.click('#modalOk');   // 取り消しの前の確認もモーダル
  await p.waitForFunction(()=>/取り消し \d+/.test(document.querySelector('#write')?.textContent||''),null,{timeout:60000});
  await check('取り消すと取引は消え、明細は未処理に戻る。証憑は残る',async()=>{
   for(const t of ['ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ','ｶｸｳｼｮｳﾃﾝ'])assert.equal(txn(t).status,1,t);
   assert.equal(D.deals.filter(d=>/^v46-/.test(d.ref_number||'')).length,0);assert.equal((D.receipts||[]).length,3);
  });
  await caption('本物の関与先には、freee の確認が済むまで登録しません（いまは開発用テスト事業所だけ）');
  await check('ページのエラーなし',async()=>assert.deepEqual(errors,[]));
 }finally{
  if(OUT){const video=p.video();await p.close();const src=await video.path();await close();fs.mkdirSync(OUT,{recursive:true});const dest=path.join(OUT,'証憑から登録_デモ.webm');fs.copyFileSync(src,dest);fs.rmSync(vdir,{recursive:true,force:true});console.log('録画：'+dest);}
  else await close();
  br.proc.kill();fs.rmSync(drive,{recursive:true,force:true});
 }
 for(const [x,l] of results)console.log(x,l);
 const ng=results.filter(x=>x[0]==='NG').length;console.log(ng?`NG ${ng}件`:`すべてOK（${results.length}件）`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
