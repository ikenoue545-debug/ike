// v4.6 U2「決算への引継ぎ」の書き出しの確認（架空データ：株式会社あおば商会（架空）の freee 仕訳帳。決算側 hojinzei の架空データと同じファイル）。
//   node tests/ui-handoff.js [書き出した JSON の保存先]
// 決算側（hojinzei/backend/autopilot/handoff.py）が同じ CSV から作る集計と一致するかは、保存した JSON を hojinzei のテストで確かめる。
'use strict';
const path=require('path'),fs=require('fs'),assert=require('assert');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'/opt/node22/lib/node_modules/playwright');
const {chromePath}=require('./chrome-path');
const ROOT=path.join(__dirname,'..');
const DIST=process.env.DIST||path.join(ROOT,'dist','自計化レビュー_v4.4b.html');
const JNAME='仕訳帳_2025-10_2026-09.csv',J=fs.readFileSync(path.join(__dirname,'fixtures','handoff',JNAME),'utf8');
const results=[];
const check=async(label,fn)=>{try{await fn();results.push(['OK',label]);}catch(e){results.push(['NG',label+'：'+String(e.message).split('\n')[0]]);}};
(async()=>{
 const out=process.argv[2];
 const b=await chromium.launch({executablePath:chromePath()});
 const ctx=await b.newContext({viewport:{width:1360,height:940},acceptDownloads:true});
 const p=await ctx.newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.goto('file://'+DIST);
 await p.waitForFunction(()=>window.LedgerApp&&window.ReviewAppBridge&&!window.ReviewAppBridge.loading()&&window.ReviewInbox&&window.ReviewHandoff,null,{timeout:60000});
 await p.evaluate(()=>{const E=window.ReviewEngine,W=window.ReviewWorkspace,s=E.newSession();Object.assign(s.project,{name:'株式会社あおば商会（架空）',type:'corp',start:'2025-10',end:'2026-09'});const ws=window.LedgerApp.getWorkspace();const c=W.add(ws,{name:'株式会社あおば商会（架空）',entityType:'corp'},s);window.LedgerApp.openCompany(c.id,'data');});
 await p.waitForFunction(()=>!window.LedgerApp.isAnalyzing(),null,{timeout:60000});
 await p.evaluate(f=>window.ReviewInbox.receive([new File([f.text],f.name,{type:'text/csv'})]),{name:JNAME,text:J});
 await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return s&&!s.reading&&s.items.length>=1&&document.querySelector('#inboxDialog[open]');},null,{timeout:30000});
 await p.check('#inboxConfirm');await p.click('#inboxDialog [data-inbox="apply"]');
 await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return !s||!s.busy&&(s.view==='result'||s.error);},null,{timeout:120000});
 if(await p.$('#inboxDialog[open]'))await p.click('#inboxDialog .dialogfoot [data-inbox="close"]');
 await p.waitForFunction(()=>!window.LedgerApp.isAnalyzing(),null,{timeout:60000});
 const h=await p.evaluate(()=>window.ReviewHandoff.build());
 await check('schema と集計の方法',()=>{assert.strictEqual(h.schema,'ike-review-handoff/1');assert.strictEqual(h.journal_digest.method,'account-month-v2');});
 await check('会社名・期間（最初の月の1日〜最後の月の末日）',()=>{assert.strictEqual(h.company.name.normalize('NFKC'),'株式会社あおば商会(架空)'.normalize('NFKC'),h.company.name);assert.strictEqual(h.company.period_start,'2025-10-01');assert.strictEqual(h.company.period_end,'2026-09-30');});
 await check('最終確認をしていないので complete は false・確認者は空',()=>{assert.strictEqual(h.final_review.complete,false);assert.strictEqual(h.final_review.reviewer,'');assert.ok(h.open.tasks>=0);});
 await check('行数と、科目×月の借貸の合計が一致（貸借一致）',()=>{const c=h.journal_digest.cells;assert.ok(h.journal_digest.rows>0&&c.length>0);const dr=c.reduce((a,x)=>a+x[2],0),cr=c.reduce((a,x)=>a+x[3],0);assert.strictEqual(dr,cr);});
 await check('取引先・摘要を入れない',()=>{const txt=JSON.stringify(h),rows=J.replace(/^\ufeff/,'').split(/\r?\n/).filter(Boolean).map(l=>l.split(',').map(x=>x.replace(/"/g,'')));
  const head=rows[0],cols=head.map((x,i)=>/取引先|摘要/.test(x)?i:-1).filter(i=>i>=0),vals=[...new Set(rows.slice(1).flatMap(r=>cols.map(i=>r[i])).filter(Boolean))];
  assert.ok(vals.length>0,'取引先・摘要の値が見つからない');for(const x of vals)assert.ok(!txt.includes(x),'入っている：'+x);});
 await check('ハッシュが中身と合う（同じ方法で計算し直す）',async()=>{const again=await p.evaluate(async c=>{const t=new TextEncoder().encode(JSON.stringify(c));return [...new Uint8Array(await crypto.subtle.digest('SHA-256',t))].map(b=>b.toString(16).padStart(2,'0')).join('');},h.journal_digest.cells);assert.strictEqual(again,h.journal_digest.sha256);});
 await check('税区分・税額の入った行を数える（freee の仕訳帳の税金額の列を読む）',()=>{const t=h.journal_digest.tax_lines;assert.ok(t&&t.category>0&&t.amount>0,JSON.stringify(t));});
 await check('正規化の共通テストベクトル（決算側と同じ）',async()=>{
  const V=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures','handoff','norm_vectors.json'),'utf8'));
  const r=await p.evaluate(async V=>{const H=window.ReviewHandoff,ng=[];
   for(const [a,b] of V.account)if(H.normAccount(a)!==b)ng.push('科目 '+a);
   for(const [a,b] of V.tax)if(H.normTax(a)!==b)ng.push('税区分 '+a);
   for(const [a,b] of V.company)if(H.normCompany(a)!==b)ng.push('会社 '+a);
   for(const [a,b] of V.tax_amount)if(H.taxAmount(a)!==b)ng.push('税額 '+a);
   const L=V.line_key.line,ls=H.lines([{date:L.date,debit:'',debitAmount:0,credit:L.account,creditAmount:L.amount,creditTax:L.tax,creditTaxAmount:L.tax_amount}]);
   if(JSON.stringify(ls[0])!==V.line_key.json)ng.push('行 '+JSON.stringify(ls[0]));
   const t=new TextEncoder().encode(JSON.stringify(ls[0])),hx=[...new Uint8Array(await crypto.subtle.digest('SHA-256',t))].map(b=>b.toString(16).padStart(2,'0')).join('');
   if(hx!==V.line_key.sha256)ng.push('行のハッシュ');return ng;},V);
  assert.deepStrictEqual(r,[]);});
 await check('読めない税額は止める',async()=>{const m=await p.evaluate(()=>{try{window.ReviewHandoff.taxAmount('12a');return 'ok';}catch(e){return e.message;}});assert.ok(/税額を読めない/.test(m),m);});
 // 画面：最終確認の欄に書き出しのボタンが出て、押すとファイルが保存される
 await p.evaluate(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>/対応|レビュー対応/.test(x.textContent)&&x.dataset.page);if(b)b.click();});
 await check('最終確認の欄のボタンでファイルが保存される',async()=>{
  const html=await p.evaluate(()=>window.ReviewHandoff.buttonHTML({finalComplete:false}));assert.ok(html.includes('data-review-handoff'));
  await p.evaluate(h=>{const d=document.createElement('div');d.id='handoffTest';d.innerHTML=h;document.body.appendChild(d);},html);
  const [dl]=await Promise.all([p.waitForEvent('download',{timeout:20000}),p.evaluate(()=>document.querySelector('#handoffTest [data-review-handoff]').click())]);
  // 見出しのない Chromium（テスト用）は blob の日本語のファイル名を落とすため、名前は関数で確かめる
  const name=await p.evaluate(h=>window.ReviewHandoff.fileName(h),h);assert.ok(/^決算への引継ぎ_株式会社あおば商会.*_2026-09\.json$/.test(name),name);
  const saved=JSON.parse(fs.readFileSync(await dl.path(),'utf8'));assert.strictEqual(saved.journal_digest.sha256,h.journal_digest.sha256);
 });
 await check('画面のエラーなし',()=>assert.deepStrictEqual(errors,[]));
 if(out){fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,JSON.stringify(h,null,1));}
 await b.close();
 for(const [r,l]of results)console.log(r,l);
 const ng=results.filter(r=>r[0]!=='OK').length;console.log(`${results.length-ng}/${results.length} OK`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
