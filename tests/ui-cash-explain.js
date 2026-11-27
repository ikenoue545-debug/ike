// v4.4b F04（第一段）：月次PL・BSの画面の「利益と現預金の差（説明）」の確認（架空データだけを使う）。
//   node tests/ui-cash-explain.js [スクリーンショットの出力先]
'use strict';
const path=require('path'),fs=require('fs'),assert=require('assert');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'/opt/node22/lib/node_modules/playwright');
const {chromePath}=require('./chrome-path');
const ROOT=path.join(__dirname,'..'),FX=path.join(__dirname,'fixtures');
const DIST=process.env.DIST||path.join(ROOT,'dist','自計化レビュー_v4.4b.html');
const read=f=>fs.readFileSync(path.join(FX,f),'utf8');
const results=[];
const check=(label,fn,info)=>{try{fn();results.push(['OK',label]);}catch(e){results.push(['NG',label+'：'+String(e.message).split('\n')[0]+(info!==undefined?' ／ '+JSON.stringify(info).slice(0,700):'')]);}};
(async()=>{
 const out=process.argv[2];if(out)fs.mkdirSync(out,{recursive:true});
 const b=await chromium.launch({executablePath:chromePath()});
 const p=await (await b.newContext({viewport:{width:1360,height:940}})).newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.goto('file://'+DIST);
 await p.waitForFunction(()=>window.LedgerApp&&window.ReviewAppBridge&&!window.ReviewAppBridge.loading()&&window.ReviewInbox&&window.ReviewCashExplain,{timeout:30000});
 await p.evaluate(()=>{const E=window.ReviewEngine,W=window.ReviewWorkspace,s=E.newSession();Object.assign(s.project,{name:'資金（架空）',type:'individual',start:'2026-01',end:'2026-09'});const ws=window.LedgerApp.getWorkspace();const c=W.add(ws,{name:'資金（架空）',entityType:'individual',closingMonth:12},s);window.LedgerApp.openCompany(c.id,'data');});
 await p.evaluate(fs=>window.ReviewInbox.receive(fs.map(f=>new File([f.text],f.name,{type:'text/csv'}))),['journal-2026.csv','journal-2025.csv','freee/bs-party-2026.csv','freee/pl-party-2026.csv'].map(f=>({name:path.basename(f),text:read(f)})));
 await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return s&&!s.reading&&s.items.length>=4&&document.querySelector('#inboxDialog[open]');},null,{timeout:30000});
 await p.check('#inboxConfirm');await p.click('#inboxDialog [data-inbox="apply"]');
 await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return !s||!s.busy&&(s.view==='result'||s.error);},null,{timeout:60000});
 if(await p.$('#inboxDialog[open]'))await p.click('#inboxDialog .dialogfoot [data-inbox="close"]');
 await p.waitForFunction(()=>!window.LedgerApp.isAnalyzing(),null,{timeout:60000});
 await p.click('[data-view="monthly"]');await p.waitForSelector('[data-monthly-tab="cash"]',{timeout:30000});
 await p.click('[data-monthly-tab="cash"]');   // 月次画面の「資金繰り」のタブの中にある
 await p.waitForSelector('#cashExplain',{timeout:30000});
 const info=await p.evaluate(()=>{const e=document.querySelector('#cashExplain'),t=document.querySelector('#treasuryReview');const ms=[...e.querySelectorAll('details.v44-cash-month')];
  ms.forEach(d=>d.open=true);const jan=ms.find(d=>d.querySelector('summary').textContent.startsWith('2026-01'));
  const tr=window.LedgerApp.getResult().financial.treasury.monthly[0];
  return {inCashTab:!!e.closest('[data-monthly-panel="cash"]'),title:e.querySelector('h2').textContent,note:e.querySelector('.panelhead .small').textContent,count:ms.length,first:ms[0].querySelector('summary').textContent,beforeTreasury:!!t&&!!(e.compareDocumentPosition(t)&Node.DOCUMENT_POSITION_FOLLOWING),jan:jan?.querySelector('.v44-cash-body').textContent||'',tr:{profit:tr.profit,open:tr.openingCash,close:tr.closingCash}};});
 check('月次画面の「資金繰り」のタブに「利益と現預金の差（説明）」がある（資金の動きの欄の上、正式なCFではないと明記）',()=>{assert.strictEqual(info.title,'利益と現預金の差（説明）');assert.match(info.note,/正式なキャッシュ・フロー計算書ではありません/);assert.ok(info.beforeTreasury);assert.ok(info.inCashTab,'資金繰りのタブの中にない');},info);
 check('対象期間の9か月分、新しい月から並ぶ',()=>{assert.strictEqual(info.count,9);assert.match(info.first,/^2026-09/);},info);
 const yen=v=>Math.abs(v).toLocaleString('ja-JP')+'円';
 check('1月の見出しは、v4.3 の計算結果の利益・現預金と一致する',()=>assert.ok(info.jan.includes(`2026年1月は利益が${yen(info.tr.profit)}出ていますが、現預金は${yen(info.tr.closingCash??info.tr.close-info.tr.open)}`)||info.jan.includes(`現預金は${yen(info.tr.close-info.tr.open)}減りました（${yen(info.tr.open)}→${yen(info.tr.close)}）`)),info);
 check('1月：個人の事業主との資金移動（純額）と、事業主貸は経費ではないことを説明する',()=>{assert.match(info.jan,/事業主貸（事業のお金を事業主が使った・引き出した分）は経費ではなく/);assert.match(info.jan,/事業主との資金移動（純額/);},info.jan);
 check('1月：確認が済んでいないため「参考（条件未確定）」で、区分の数字は作らない',()=>{assert.match(info.jan,/参考（条件未確定）/);assert.doesNotMatch(info.jan,/説明できない差が/);},info.jan);
 if(out){await p.$eval('#cashExplain',e=>e.scrollIntoView());await p.screenshot({path:path.join(out,'cash-explain.png')});}
 check('ページのエラーなし',()=>assert.deepStrictEqual(errors,[]),errors);
 await b.close();
 for(const [x,l]of results)console.log(x,l);
 const ng=results.filter(x=>x[0]==='NG').length;console.log(ng?`NG ${ng}件`:`すべてOK（${results.length}件）`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
