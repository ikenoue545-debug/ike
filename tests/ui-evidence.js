// v4.5（試作）証憑照合の動作確認（架空データ・偽の claude コマンドだけを使う。本物の Claude は呼ばない）。
//   node tests/ui-evidence.js [スクリーンショットの出力先]
// 中継役（tools/claude_bridge/bridge.py）を偽の claude で起動し、アプリで仕訳帳を読み込んでから、
// 架空の証憑の ZIP を入れて、つなぐ → 了承 → 読み取り → 結果（一致・要確認・金額違い・帳簿になし・読めない・証憑なし）を確かめる。
'use strict';
const path=require('path'),fs=require('fs'),os=require('os'),assert=require('assert'),{spawn}=require('child_process');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'/opt/node22/lib/node_modules/playwright');
const ROOT=path.join(__dirname,'..'),FX=path.join(__dirname,'fixtures','evidence');
const DIST=process.env.DIST||path.join(ROOT,'dist','自計化レビュー_v4.4b.html');
const PORT=47615; // アプリの CSP が許すのはこのポートだけ
const results=[];const check=async(label,fn)=>{try{await fn();results.push(['OK',label]);}catch(e){results.push(['NG',label+'：'+String(e.message).split('\n')[0]]);}};

async function startBridge(){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'evb-'));
 const launcher=path.join(tmp,'claude');fs.writeFileSync(launcher,`#!/bin/sh\nexec python3 ${path.join(ROOT,'tools/claude_bridge/tests/fake_claude.py')} "$@"\n`);fs.chmodSync(launcher,0o755);
 const env={...process.env,XDG_CONFIG_HOME:tmp,CLAUDE_BIN:launcher,FAKE_CLAUDE_LOG:path.join(tmp,'log.json'),ANTHROPIC_API_KEY:'sk-should-not-pass',PYTHONUNBUFFERED:'1'};
 const proc=spawn('python3',[path.join(ROOT,'tools/claude_bridge/bridge.py'),'--port',String(PORT)],{env,stdio:['ignore','pipe','pipe']});
 let out='';proc.stdout.on('data',d=>out+=d);proc.stderr.on('data',d=>{if(process.env.EV_DEBUG)process.stderr.write(d);});
 for(let i=0;i<100&&!/Ctrl\+C/.test(out);i++)await new Promise(r=>setTimeout(r,100));
 const code=fs.readFileSync(path.join(tmp,'jikeika-claude-bridge','pairing-code'),'utf8').trim();
 assert.ok(out.includes(code),'ペアリングコードが表示されていません');
 return {proc,code,tmp,log:()=>JSON.parse(fs.readFileSync(path.join(tmp,'log.json'),'utf8'))};
}

// 日本語のパスを setFiles に直接渡すと、ヘッドレスの Chromium で change が起きないことがあるため、中身で渡す
const asBuffer=(f,mimeType)=>({name:path.basename(f),mimeType,buffer:fs.readFileSync(f)});
module.exports={startBridge,asBuffer};
if(require.main!==module)return;
(async()=>{
 const shots=process.argv[2];if(shots)fs.mkdirSync(shots,{recursive:true});
 const br=await startBridge();
 const b=await chromium.launch({executablePath:require('./chrome-path').chromePath()});
 const ctx=await b.newContext({viewport:{width:1360,height:900}});
 const p=await ctx.newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error'&&!/ERR_CONNECTION_REFUSED|Failed to load resource/.test(m.text()))errors.push(m.text());});
 const shot=async n=>{if(shots)await p.screenshot({path:path.join(shots,n+'.png')});};
 try{
  await p.goto('file://'+DIST);
  await p.waitForFunction(()=>window.LedgerApp&&window.ReviewAppBridge&&!window.ReviewAppBridge.loading()&&window.ReviewInbox&&window.ReviewEvidence,{timeout:30000});
  await check('右下に「証憑照合」のボタンがある',async()=>{assert.ok(await p.isVisible('#evLaunch'));});
  // 架空の会社を作り、仕訳帳を受信トレイから反映
  await p.evaluate(()=>{const E=window.ReviewEngine,W=window.ReviewWorkspace,s=E.newSession();Object.assign(s.project,{name:'みらい商店（架空）',type:'individual',start:'2026-01',end:'2026-12'});const ws=window.LedgerApp.getWorkspace();const c=W.add(ws,{name:'みらい商店（架空）',entityType:'individual'},s);window.LedgerApp.openCompany(c.id,'data');});
  const [chooser]=await Promise.all([p.waitForEvent('filechooser'),p.evaluate(()=>document.querySelector('#dropzone [data-action="import"]').click())]);
  await chooser.setFiles(path.join(FX,'journal-2026-04.csv'));
  await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return s&&!s.reading&&s.items.length&&document.querySelector('#inboxDialog[open]');},null,{timeout:30000});
  await p.check('#inboxConfirm');await p.click('#inboxDialog [data-inbox="apply"]');
  await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return s&&!s.busy&&(s.view==='result'||s.error);},null,{timeout:60000});
  await p.waitForFunction(()=>!window.LedgerApp.isAnalyzing(),null,{timeout:60000});
  await p.click('#inboxDialog .dialogfoot [data-inbox="close"]');
  await check('仕訳帳が入った（11取引）',async()=>{const x=await p.evaluate(()=>{const s=window.ReviewAppBridge.session();return {ids:[...new Set(s.datasets.current.map(r=>r.journalId))],name:s.project.name,proj:JSON.stringify(s.project).slice(0,300)};});assert.strictEqual(x.ids.length,11,JSON.stringify(x));});

  await p.click('#evLaunch');await p.waitForSelector('#evidenceDialog[open] #evCode');await p.waitForTimeout(500);await shot('ev1-pair');
  await check('未接続のとき「つなぐ」の画面になる',async()=>{assert.match(await p.textContent('#evidenceDialog .ev-conn'),/未接続/);});
  await p.fill('#evCode','wrong-code-xxxxxxxxxxxxxxxx');await p.click('#evPair');
  await p.waitForSelector('#evidenceDialog .ev-err');
  await check('違うコードは断られる',async()=>{assert.match(await p.textContent('#evidenceDialog .ev-err'),/ペアリングコードが違います/);});
  await p.fill('#evCode',br.code);await p.click('#evPair');
  await p.waitForSelector('#evidenceDialog #evDrop');
  await check('正しいコードでつながり、資料を入れる画面へ進む',async()=>{assert.match(await p.textContent('#evidenceDialog .ev-conn'),/接続中/);assert.match(await p.textContent('#evidenceDialog .ev-ledger'),/みらい商店\(架空\)[\s\S]*11 取引/);});
  await p.waitForTimeout(500);await shot('ev2-drop');
  const [ch2]=await Promise.all([p.waitForEvent('filechooser'),p.click('#evDrop')]);
  await ch2.setFiles(asBuffer(path.join(FX,'架空_証憑_2026-04.zip'),'application/zip'));
  await p.waitForFunction(()=>window.ReviewEvidence.state().files.length===10,null,{timeout:15000}).catch(async e=>{throw Error('ZIP：'+JSON.stringify(await p.evaluate(()=>{const s=window.ReviewEvidence.state();return {n:s.files.length,err:s.error,sk:s.skipped};})));});
  await check('ZIP から10件（PDF 3・画像 7）、メモ.txt は読まない',async()=>{const t=await p.textContent('#evidenceDialog .ev-files');assert.match(t,/10 件/);assert.match(t,/PDF 3/);assert.match(t,/画像 7/);assert.match(t,/読まないファイル 1 件/);});
  await check('了承にチェックするまで始められない',async()=>{assert.ok(await p.isDisabled('#evStart'));await p.check('#evConsent');assert.ok(!(await p.isDisabled('#evStart')));});
  await p.waitForTimeout(600);await shot('ev3-files');
  await p.click('#evStart');
  await p.waitForSelector('#evidenceDialog .ev-summary',{timeout:60000});await p.waitForTimeout(800);await shot('ev4-result');
  const st=await p.evaluate(()=>{const r=window.ReviewEvidence.state().result;return {by:Object.fromEntries(r.items.map(it=>[it.doc.file.base,[it.status,it.entry?.id||null]])),unmatched:r.unmatched.map(e=>e.id)};});
  await check('判定：一致・要確認・金額違い・帳簿になし・読めない',async()=>{assert.deepStrictEqual(st.by,{
   '2026-04-02_さくら交通.png':['check','103'],'2026-04-03_みどり文具.png':['ok','101'],'2026-04-10_喫茶ひかり.png':['ok','102'],'2026-04-12_書店つばさ.png':['ok','109'],
   '2026-04-18_ホームセンターもり.png':['check','110'],'2026-04-22_ネットショップ.png':['missing',null],'かすれたレシート.png':['unreadable',null],
   '請求書_ひかり通信_2026-04.pdf':['ok','108'],'請求書_デザイン室こだま.pdf':['ok','107'],'請求書_料亭あおい_0420.pdf':['amount','104']});});
  await check('証憑なし：家賃（120,000円）。減価償却費と売上は出さない',async()=>{assert.deepStrictEqual(st.unmatched,['105']);});
  await check('見出しに要点（合っていない件数）',async()=>{assert.match(await p.textContent('#evidenceDialog .ev-summary h3'),/2 件は帳簿と合っていません/);});
  await check('Claude に渡したのは証憑だけ（仕訳帳・元のファイル名なし）・道具は Read だけ・API キーなし',async()=>{const l=br.log();assert.ok(l.files.every(f=>/^doc\d+\.(png|pdf)$/.test(f)));assert.ok(!/みらい商店|料亭|仕訳/.test(l.prompt.replace(/仕訳帳/g,'')));
   assert.strictEqual(l.args[l.args.indexOf('--tools')+1],'Read');assert.strictEqual(l.api_key,false);});
  await p.click('[data-ev-filter="amount"]');await p.waitForTimeout(400);
  await check('「金額違い」で絞ると料亭あおいだけ・差額が出る',async()=>{const t=await p.$$eval('#evidenceDialog .ev-item',a=>a.map(x=>x.textContent));assert.strictEqual(t.length,1);assert.match(t[0],/証憑 55,000円・帳簿 55,500円（差 500円）/);});
  await shot('ev5-amount');
  await p.click('[data-ev-filter="nodoc"]');await p.waitForTimeout(400);
  await check('「証憑なし」に家賃',async()=>{assert.match(await p.textContent('#evidenceDialog .ev-list'),/仕訳 105[\s\S]*120,000円[\s\S]*地代家賃/);});
  await p.click('[data-ev-filter="all"]');
  const [dl]=await Promise.all([p.waitForEvent('download'),p.click('[data-ev="csv"]')]);
  await check('結果を CSV で保存',async()=>{const t=fs.readFileSync(await dl.path(),'utf8');assert.ok(t.startsWith('﻿"判定"'));assert.match(t,/"金額違い","みらい商店_2026年4月\/請求書_料亭あおい_0420.pdf"/);// file:// のヘッドレスでは名前が「download」になることがある（feedback-order.test.js と同じ扱い）
   assert.match(dl.suggestedFilename(),/^証憑照合_みらい商店\(架空\)_\d{4}-\d{2}-\d{2}\.csv$|^download$/);});
  // 同じ資料はもう一度読まない（キャッシュ）
  const before=fs.statSync(path.join(br.tmp,'log.json')).mtimeMs;
  await p.click('[data-ev="again"]');
  const [ch3]=await Promise.all([p.waitForEvent('filechooser'),p.click('#evDrop')]);await ch3.setFiles(asBuffer(path.join(FX,'docs','2026-04-03_みどり文具.png'),'image/png'));
  await p.check('#evConsent');
  await check('読み取り済みの資料は「すぐ照合」',async()=>{assert.match(await p.textContent('#evStart'),/読み取り済み/);});
  await p.click('#evStart');await p.waitForSelector('#evidenceDialog .ev-summary');
  await check('読み取り済みなら Claude を呼ばない',async()=>{assert.strictEqual(fs.statSync(path.join(br.tmp,'log.json')).mtimeMs,before);assert.match(await p.textContent('#evidenceDialog .ev-summary h3'),/すべての証憑が帳簿と合っています|証憑はすべて帳簿と合っています/);});
  // 中継役が止まっているとき
  br.proc.kill();await new Promise(r=>setTimeout(r,300));
  await p.click('[data-ev="again"]');await p.evaluate(()=>window.ReviewEvidence.connect());
  await p.waitForFunction(()=>window.ReviewEvidence.state().conn.state==='error');
  await check('中継役が止まっていれば「未接続」と案内',async()=>{assert.match(await p.textContent('#evidenceDialog .ev-conn'),/未接続/);assert.match(await p.evaluate(()=>window.ReviewEvidence.state().conn.reason),/中継役につながりません/);});
  await check('ページのエラーなし',async()=>{assert.deepStrictEqual(errors,[]);});
 }finally{br.proc.kill();await b.close();}
 for(const [s,l] of results)console.log(s,l);
 const ng=results.filter(r=>r[0]!=='OK').length;console.log(ng?`NG ${ng}件`:`すべてOK（${results.length}件）`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
