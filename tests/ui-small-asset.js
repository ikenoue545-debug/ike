// v4.4b F02：少額減価償却資産の特例の期限（2029/3/31までの取得）が、v4.3 の判定（画面側・Worker 側）に入っていることの確認（架空データ）。
//   node tests/ui-small-asset.js
'use strict';
const path=require('path'),fs=require('fs'),assert=require('assert');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'/opt/node22/lib/node_modules/playwright');
const {chromePath}=require('./chrome-path');
const ROOT=path.join(__dirname,'..'),DIST=process.env.DIST||path.join(ROOT,'dist','自計化レビュー_v4.4b.html');
const head='取引日,伝票番号,借方勘定科目,借方金額,借方税区分,借方取引先,借方品目,借方部門,貸方勘定科目,貸方金額,貸方税区分,貸方取引先,貸方品目,貸方部門,摘要';
// 年の各月に通常の取引を置き（月の網羅性）、5月に35万円の消耗品を1件
function journal(year,copies,invoice){
 const out=[head];let no=1;
 for(let k=0;k<copies;k++)for(let m=1;m<=12;m++)for(let i=0;i<4;i++)out.push(`${year}/${String(m).padStart(2,'0')}/1${i},${no++},通信費,${1000+i},,架空通信,,,普通預金,${1000+i},,,,,通信料`);
 out.push(`${year}/05/10,${no++},消耗品費,350000,,架空電機,,,普通預金,350000,,,,,パソコン 1台`);
 if(invoice)out.push(`${year}/11/10,${no++},外注費,55000,課対仕入10%（控80）,架空個人,,,普通預金,55000,,,,,作業委託`);
 return out.join('\n');
}
const results=[];
const check=(label,fn,info)=>{try{fn();results.push(['OK',label]);}catch(e){results.push(['NG',label+'：'+String(e.message).split('\n')[0]+(info!==undefined?' ／ '+JSON.stringify(info).slice(0,600):'')]);}};
(async()=>{
 const b=await chromium.launch({executablePath:chromePath()});
 const p=await (await b.newContext()).newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.goto('file://'+DIST);
 await p.waitForFunction(()=>window.LedgerApp&&window.ReviewAppBridge&&!window.ReviewAppBridge.loading()&&window.ReviewInbox,{timeout:30000});
 const run=async(name,year,copies,invoice)=>{
  await p.evaluate(([name,year])=>{const E=window.ReviewEngine,W=window.ReviewWorkspace,s=E.newSession();Object.assign(s.project,{name,type:'corp',start:year+'-01',end:year+'-12'});const ws=window.LedgerApp.getWorkspace();const c=W.add(ws,{name,entityType:'corp',closingMonth:12},s);window.LedgerApp.openCompany(c.id,'data');},[name,year]);
  await p.evaluate(text=>window.ReviewAppBridge.legacyQueue([new File([text],'journal.csv',{type:'text/csv'})]),journal(year,copies,invoice));
  await p.waitForSelector('#importDialog[open] [data-action="commitImport"]:not([disabled])',{timeout:60000});await p.click('#importDialog [data-action="commitImport"]');
  await p.waitForFunction(()=>!document.querySelector('#importDialog[open]')&&!window.LedgerApp.isAnalyzing(),null,{timeout:180000});
  return p.evaluate(()=>{const r=window.LedgerApp.getResult(),f=r.findings.find(f=>f.check==='asset'&&/消耗品/.test(f.reason||''));const inv=r.findings.find(f=>f.check==='vat'&&/インボイス経過措置/.test(f.title||''));return {rows:window.LedgerApp.getSession().datasets.current.length,lesson:f?.lesson||'',reason:f?.reason||'',basis:f?.basis||'',invTitle:inv?.title||'',invReason:inv?.reason||''};});
 };
 const y26=await run('少額2026（架空）',2026,1);
 check('2026年5月の取得：40万円未満の特例で判定（従来どおり）',()=>{assert.match(y26.reason,/20万円以上40万円未満/);assert.doesNotMatch(y26.lesson,/期限を過ぎています/);},y26);
 const y29=await run('少額2029（架空）',2029,1);
 check('2029年5月の取得：特例の期限を過ぎているため、特例の基準では判定しない',()=>{assert.match(y29.reason,/20万円以上/);assert.doesNotMatch(y29.reason,/40万円未満/);assert.match(y29.lesson,/2029年4月1日以後の取得は、少額減価償却資産の特例（措法67の5・28の2）の期限を過ぎています/);assert.match(y29.lesson,/特例を前提にせず/);},y29);
 const big=await run('少額2029大（架空）',2029,110);
 check('大きな資料（5,000行超・Worker の集計）でも同じ',()=>{assert.ok(big.rows>5000);assert.strictEqual(big.reason,y29.reason);assert.strictEqual(big.lesson,y29.lesson);},{rows:big.rows,reason:big.reason});
 const inv=await run('インボイス2026（架空）',2026,1,true);
 check('インボイス経過措置：「取引日と合っていない」と断定せず、仕訳日の割合と違う候補として、課税仕入れの日で決まることを示す',()=>{assert.strictEqual(inv.invTitle,'インボイス経過措置の控除割合を確認（仕訳日の割合と違う）');assert.match(inv.invReason,/仕訳日（2026-11-10）で見た割合は『控70（7割控除）』/);assert.match(inv.invReason,/課税仕入れを行った日（商品は引渡日、役務は全部完了日/);},inv);
 check('ページのエラーなし',()=>assert.deepStrictEqual(errors,[]),errors);
 await b.close();
 for(const [k,l]of results)console.log(k,l);
 const ng=results.filter(k=>k[0]==='NG').length;console.log(ng?`NG ${ng}件`:`すべてOK（${results.length}件）`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
