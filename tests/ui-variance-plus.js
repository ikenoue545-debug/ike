// v4.4b F03（第一段）：月次変動の根拠の補足を、実際の候補で確かめる（架空データだけを使う）。
//   node tests/ui-variance-plus.js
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
 const b=await chromium.launch({executablePath:chromePath()});
 const p=await (await b.newContext({viewport:{width:1360,height:940}})).newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.goto('file://'+DIST);
 await p.waitForFunction(()=>window.LedgerApp&&window.ReviewAppBridge&&!window.ReviewAppBridge.loading()&&window.ReviewInbox&&window.ReviewVariancePlus,{timeout:30000});
 await p.evaluate(()=>{const E=window.ReviewEngine,W=window.ReviewWorkspace,s=E.newSession();Object.assign(s.project,{name:'変動（架空）',type:'individual',start:'2026-01',end:'2026-09'});const ws=window.LedgerApp.getWorkspace();const c=W.add(ws,{name:'変動（架空）',entityType:'individual',closingMonth:12},s);window.LedgerApp.openCompany(c.id,'data');});
 await p.evaluate(fs=>window.ReviewInbox.receive(fs.map(f=>new File([f.text],f.name,{type:'text/csv'}))),['journal-2026.csv','journal-2025.csv','freee/bs-party-2026.csv','freee/pl-party-2026.csv'].map(f=>({name:path.basename(f),text:read(f)})));
 await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return s&&!s.reading&&s.items.length>=4&&document.querySelector('#inboxDialog[open]');},null,{timeout:30000});
 await p.check('#inboxConfirm');await p.click('#inboxDialog [data-inbox="apply"]');
 await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return !s||!s.busy&&(s.view==='result'||s.error);},null,{timeout:60000});
 await p.waitForFunction(()=>!window.LedgerApp.isAnalyzing(),null,{timeout:60000});
 const x=await p.evaluate(()=>{const r=window.LedgerApp.getResult(),s=window.LedgerApp.getSession(),V=window.ReviewVariance;
  const pick=re=>r.findings.find(f=>f.monthlyCheck&&re.test(f.title||''));const pl=pick(/月次金額が前月から大きく変動/),bs=pick(/月末残高が前月から大きく変動/);
  const h=f=>f?V.findingHTML(f,s,r):'';const text=f=>f?V.findingText(f,s,r):'';
  return {pl:!!pl,bs:!!bs,plHtml:h(pl),bsHtml:h(bs),bsText:text(bs),plFacts:window.ReviewVariancePlus.facts(pl,s,r)};});
 check('PL・BSの変動の候補がある（テストの前提）',()=>{assert.ok(x.pl);assert.ok(x.bs);},x);
 check('候補の詳細の「月次変動の説明」に、根拠の補足が足される',()=>{assert.match(x.plHtml,/v44-variance-plus/);assert.match(x.plHtml,/当月の借方合計（仕訳）/);assert.match(x.plHtml,/取引先が空欄の分/);},x.plHtml.slice(-800));
 check('BSは月末残高の差と当月の取引額を別の行に置く',()=>{assert.match(x.bsHtml,/月末残高の差（帳票）/);assert.match(x.bsHtml,/混ぜて読まないでください/);},x.bsHtml.slice(-900));
 check('照合の確認がまだの資料では「参考（照合未確定）」の印',()=>assert.match(x.plHtml,/参考（照合未確定）/),x.plFacts);
 check('コピー用の文（findingText。S1 の指紋に使う）は変えない',()=>assert.doesNotMatch(x.bsText,/根拠の補足/));
 check('ページのエラーなし',()=>assert.deepStrictEqual(errors,[]),errors);
 await b.close();
 for(const [k,l]of results)console.log(k,l);
 const ng=results.filter(k=>k[0]==='NG').length;console.log(ng?`NG ${ng}件`:`すべてOK（${results.length}件）`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
