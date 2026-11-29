// freee API から取得して変換した CSV（架空の応答から作ったもの）を受信トレイに読ませ、
// 手作業で出力した CSV の見本（tests/fixtures）を読ませたときと同じ集計・候補になることを確かめる。
//   node tests/ui-freee-fetch.js
'use strict';
const path=require('path'),fs=require('fs'),os=require('os'),assert=require('assert'),{execFileSync}=require('child_process');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'/opt/node22/lib/node_modules/playwright');
const {chromePath}=require('./chrome-path');
const ROOT=path.join(__dirname,'..'),FX=path.join(__dirname,'fixtures');
const DIST=process.env.DIST||path.join(ROOT,'dist','自計化レビュー_v4.4b.html');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'freee-fetch-ui-'));
execFileSync('python3',['-I',path.join(ROOT,'tools/freee_fetch/tests/make_fake_outputs.py'),tmp]);
const manual=[['journal-2026.csv','journal-2026.csv'],['journal-2025.csv','journal-2025.csv'],...['party','item','department'].flatMap(n=>[[`freee/bs-${n}-2026.csv`,`bs-${n}-2026.csv`],[`freee/pl-${n}-2026.csv`,`pl-${n}-2026.csv`]])].map(([f,name])=>({name,text:fs.readFileSync(path.join(FX,f),'utf8')}));
const api=fs.readdirSync(tmp).map(f=>({name:f,text:fs.readFileSync(path.join(tmp,f),'utf8')}));
const results=[];
const check=(label,fn,info)=>{try{fn();results.push(['OK',label]);}catch(e){results.push(['NG',label+'：'+String(e.message).split('\n')[0]+(info!==undefined?' ／ '+JSON.stringify(info).slice(0,800):'')]);}};
(async()=>{
 const b=await chromium.launch({executablePath:chromePath()});
 const p=await (await b.newContext({viewport:{width:1360,height:940}})).newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.goto('file://'+DIST);
 await p.waitForFunction(()=>window.LedgerApp&&window.ReviewAppBridge&&!window.ReviewAppBridge.loading()&&window.ReviewInbox,{timeout:30000});
 const run=async(name,files)=>{
  await p.evaluate(name=>{const E=window.ReviewEngine,W=window.ReviewWorkspace,s=E.newSession();Object.assign(s.project,{name,type:'individual',start:'2026-01',end:'2026-09'});const ws=window.LedgerApp.getWorkspace();const c=W.add(ws,{name,entityType:'individual',closingMonth:12},s);window.LedgerApp.openCompany(c.id,'data');},name);
  await p.evaluate(fs=>window.ReviewInbox.receive(fs.map(f=>new File([f.text],f.name,{type:'text/csv'}))),files);
  await p.waitForFunction(n=>{const s=window.ReviewInbox.state();return s&&!s.reading&&s.items.length>=n&&document.querySelector('#inboxDialog[open]');},files.length,{timeout:60000});
  const plan=await p.evaluate(()=>window.ReviewInbox.state().items.map(i=>({name:i.name||i.file?.name,kind:i.kind||i.type,status:i.status,error:i.error||null})));
  await p.check('#inboxConfirm');await p.click('#inboxDialog [data-inbox="apply"]');
  await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return !s||!s.busy&&(s.view==='result'||s.error);},null,{timeout:180000});
  await p.waitForFunction(()=>!window.LedgerApp.isAnalyzing(),null,{timeout:180000});
  const snap=await p.evaluate(()=>{const r=window.LedgerApp.getResult(),s=window.LedgerApp.getSession();
   const groups=xs=>(xs||[]).map(g=>JSON.stringify([g.account,g.role||'',g.tagDimension||'',g.party||g.tag||'',g.values||null])).sort();
   const ds={};for(const [k,v] of Object.entries(s.datasets||{}))ds[k]=Array.isArray(v)?v.length:null;
   const strip=r=>{const o={};for(const [k,v] of Object.entries(r))if(!/line|source|file|raw|code|import|^id$|sheet|row/i.test(k))o[k]=v;return JSON.stringify(o);};
   const rows=['monthlyBS','monthlyPL'].flatMap(k=>(s.datasets[k]||[]).map(r=>k+':'+strip(r))).sort();
   return {rows,keys:Object.keys((s.datasets.monthlyBS||[])[0]||{}),ds,bs:groups(r.financial?.bs),pl:groups(r.financial?.pl),findings:r.findings.map(f=>JSON.stringify([f.title,f.amount,f.check,(f.rows||[]).length])).sort(),comparisons:(r.financial?.comparisons||[]).map(c=>[c.type,c.account,c.month,c.status].join('|')).sort()};});
  return {plan,snap};
 };
 const A=await run('手作業CSV（架空）',manual);
 const B=await run('API取得CSV（架空）',api);
 check('比べる中身が空でない（見本側）',()=>{assert.ok(A.snap.bs.length>=15&&A.snap.pl.length>=15,'集計');assert.ok(A.snap.rows.length>=3000,'帳票の行');assert.ok(A.snap.findings.length>=5,'候補');assert.ok(A.snap.comparisons.length>=20,'照合');assert.ok(Object.values(A.snap.ds).filter(n=>n>0).length>=3,'資料');},{bs:A.snap.bs.length,pl:A.snap.pl.length,f:A.snap.findings.length,c:A.snap.comparisons.length,ds:A.snap.ds});
 check('受信トレイ：API取得のCSVも8ファイルすべて読み込み対象になる',()=>{assert.strictEqual(B.plan.length,8);assert.deepStrictEqual(B.plan.map(x=>x.kind).sort(),A.plan.map(x=>x.kind).sort());},{A:A.plan,B:B.plan});
 check('読み込んだ件数（資料の種類ごと）が同じ',()=>assert.deepStrictEqual(B.snap.ds,A.snap.ds),{A:A.snap.ds,B:B.snap.ds});
 check('帳票の各行（科目・タグ・月・金額。行番号と科目コードを除く）が同じ',()=>assert.deepStrictEqual(B.snap.rows,A.snap.rows),{keys:A.snap.keys,onlyA:A.snap.rows.filter(x=>!B.snap.rows.includes(x)).slice(0,3),onlyB:B.snap.rows.filter(x=>!A.snap.rows.includes(x)).slice(0,3)});
 check('月次BSの集計（科目・タグ・各月）が同じ',()=>assert.deepStrictEqual(B.snap.bs,A.snap.bs),{onlyA:A.snap.bs.filter(x=>!B.snap.bs.includes(x)).slice(0,3),onlyB:B.snap.bs.filter(x=>!A.snap.bs.includes(x)).slice(0,3)});
 check('月次PLの集計が同じ',()=>assert.deepStrictEqual(B.snap.pl,A.snap.pl),{onlyA:A.snap.pl.filter(x=>!B.snap.pl.includes(x)).slice(0,3),onlyB:B.snap.pl.filter(x=>!A.snap.pl.includes(x)).slice(0,3)});
 check('帳票と仕訳の照合の結果が同じ',()=>assert.deepStrictEqual(B.snap.comparisons,A.snap.comparisons),{onlyA:A.snap.comparisons.filter(x=>!B.snap.comparisons.includes(x)).slice(0,5),onlyB:B.snap.comparisons.filter(x=>!A.snap.comparisons.includes(x)).slice(0,5)});
 check('確認候補（見出し・金額・根拠の行数）が同じ',()=>assert.deepStrictEqual(B.snap.findings,A.snap.findings),{onlyA:A.snap.findings.filter(x=>!B.snap.findings.includes(x)).slice(0,5),onlyB:B.snap.findings.filter(x=>!A.snap.findings.includes(x)).slice(0,5)});
 check('ページのエラーなし',()=>assert.deepStrictEqual(errors,[]),errors);
 await b.close();fs.rmSync(tmp,{recursive:true,force:true});
 for(const [x,l]of results)console.log(x,l);
 const ng=results.filter(x=>x[0]==='NG').length;console.log(ng?`NG ${ng}件`:`すべてOK（${results.length}件）`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);fs.rmSync(tmp,{recursive:true,force:true});process.exit(1);});
