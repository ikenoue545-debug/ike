// v4.5（試作）拡張機能から freee の公式 API で直接読む：ログイン → 事業所の確認 → 取得 → ファイルを作らずに受信トレイへ、までを確かめる。
//   node tests/ui-extension-api.js
// 本物の freee には接続しない。架空の API（tools/freee_fetch/tests/fake_api の応答）を 127.0.0.1 で返す。
'use strict';
const assert=require('assert');
const H=require('./ext-harness');
const results=[];
const check=async(label,fn)=>{try{await fn();results.push(['OK',label]);}catch(e){results.push(['NG',label+'：'+String(e.message).split('\n')[0]]);}};
(async()=>{
 const {ctx,sw,extId,base,close}=await H.open();
 const store=k=>sw.evaluate(async k=>(await chrome.storage.local.get(k))[k],k);
 const p=await ctx.newPage();await p.goto(`chrome-extension://${extId}/popup.html`);
 await check('了承の記録の前は使えない',async()=>{assert.match(await p.textContent('#api'),/了承を記録すると使えます/);const r=await sw.evaluate(()=>new Promise(res=>chrome.runtime.sendMessage({type:'api/login'},res)).catch(e=>({ok:false,reason:String(e)})));});
 await p.click('#cSave');await p.waitForSelector('#apiId');
 await check('コールバックURL（拡張機能用の受け取り先）を案内する',async()=>assert.match(await p.textContent('#apiRedirect'),/^https:\/\/[a-p]{32}\.chromiumapp\.org\/freee$/));
 await p.fill('#apiId','fake-client-id');await p.fill('#apiSecret','fake-client-secret');await p.click('#apiSave');
 await p.waitForSelector('#apiLogin');await p.click('#apiLogin');
 await p.waitForSelector('#apiCompany',{timeout:20000});
 await check('ログインは読み取りの権限（scope=read）だけを求め、PKCE と state を使う',async()=>{const a=H.apiLog.find(x=>x.includes('/authorize'));const q=new URL('http://x'+a.split(' ')[1]).searchParams;assert.strictEqual(q.get('scope'),'read');assert.strictEqual(q.get('prompt'),'select_company');assert.strictEqual(q.get('code_challenge_method'),'S256');assert.ok(q.get('state').length>=24);});
 await check('事業所名・事業所ID・会計年度を見せ、5事業所の枠と連携解除の案内を出す',async()=>{const t=await p.textContent('#api');assert.match(t,/やまだデザイン事務所（架空）[\s\S]*事業所ID：1[\s\S]*2026-01-01 〜 2026-12-31/);assert.match(t,/5事業所まで[\s\S]*連携解除/);assert.match(t,/今つながっている事業所：1社/);});
 await p.fill('#apiConfirm','999');await p.click('#apiStart');
 await check('事業所IDの確認が違えば取得しない',async()=>{await p.waitForSelector('#apiErr');assert.match(await p.textContent('#apiErr'),/一致しない/);assert.ok(!H.apiLog.some(x=>x.includes('trial_')||x.includes('journals')));});
 await p.fill('#apiConfirm','1');await p.click('#apiStart');
 const t0=Date.now();
 for(;;){const j=await store('apiJob');if(j&&j.state!=='running')break;if(Date.now()-t0>240000)throw Error('時間切れ');await p.waitForTimeout(1000);}
 const job=await store('apiJob');
 await check('取得が終わる（8ファイル）',async()=>{assert.strictEqual(job.state,'done',job.reason);assert.strictEqual(job.files,8);});
 await check('freee への通信は、許可した GET とトークン発行の POST だけ',async()=>{for(const x of H.apiLog){const [m,u]=x.split(' ');assert.ok(m==='GET'||(m==='POST'&&u==='/fauth/public_api/token'),x);}});
 await check('取得したものは、Python の取得ツールの変換と1文字も違わない',async()=>{
  const F=H.fake(),items=(await store('items')).filter(x=>x.source==='api');assert.strictEqual(items.length,8);
  const want={'仕訳帳_当期_2026':'journal-2026','仕訳帳_前期_2025':'journal-2025','月次BS_取引先':'bs-partner','月次PL_取引先':'pl-partner','月次BS_品目':'bs-item','月次PL_品目':'pl-item','月次BS_部門':'bs-section','月次PL_部門':'pl-section'};
  for(const it of items){const k=Object.keys(want).find(k=>it.name.includes(k));assert.ok(k,it.name);assert.strictEqual(it.text,F.expected[want[k]],it.name);}
 });
 await check('ファイルは作らない（ダウンロードの記録がない）',async()=>assert.deepStrictEqual(await sw.evaluate(()=>chrome.downloads.search({})),[]));
 await check('取得が終わると、そのままレビューへ送る準備ができる',async()=>{const ob=await store('outbox');assert.ok(ob);assert.strictEqual(ob.items.length,8);assert.strictEqual(ob.company,'やまだデザイン事務所（架空）');});
 const app=await ctx.newPage();const errors=[];app.on('pageerror',e=>errors.push(e.message));
 await app.goto(base+'/app/');
 await app.waitForFunction(()=>window.LedgerApp&&window.ReviewAppBridge&&!window.ReviewAppBridge.loading()&&window.ReviewExtReceiver,{timeout:30000});
 await app.evaluate(name=>{const E=window.ReviewEngine,W=window.ReviewWorkspace,s=E.newSession();Object.assign(s.project,{name,type:'individual',start:'2026-01',end:'2026-12'});const ws=window.LedgerApp.getWorkspace();const c=W.add(ws,{name,entityType:'individual',closingMonth:12},s);window.LedgerApp.openCompany(c.id,'data');},'やまだデザイン事務所（架空）');
 await app.waitForSelector('#jikeika-ext-banner');await app.click('#jikeika-ext-banner button:has-text("受信トレイで確認")');
 await app.waitForSelector('#extCompanyDialog[open]');await app.click('#extCompanyDialog button[value="yes"]');
 await app.waitForFunction(()=>{const s=window.ReviewInbox.state();return s&&!s.reading&&s.items.length>=8&&document.querySelector('#inboxDialog[open]');},null,{timeout:60000});
 await check('受信トレイに8ファイルが入り、すべて「反映する」になる',async()=>{const st=await app.evaluate(()=>window.ReviewInbox.state().items.map(i=>i.status));assert.strictEqual(st.length,8);assert.ok(st.every(s=>s==='apply'),JSON.stringify(st));});
 await app.check('#inboxConfirm');await app.click('#inboxDialog [data-inbox="apply"]');
 await app.waitForFunction(()=>{const s=window.ReviewInbox.state();return !s||!s.busy&&(s.view==='result'||s.error);},null,{timeout:180000});
 await app.waitForFunction(()=>!window.LedgerApp.isAnalyzing(),null,{timeout:180000});
 await check('反映してレビューの候補が出る',async()=>{const n=await app.evaluate(()=>window.LedgerApp.getResult().findings.length);assert.ok(n>=5,String(n));});
 await check('受け取られたら、拡張機能の中の中身を消す',async()=>{const it=(await store('items')).filter(x=>x.source==='api');assert.ok(it.every(x=>x.status==='sent'&&!x.text));});
 await check('ページのエラーなし',async()=>assert.deepStrictEqual(errors,[]));
 // ログアウトするとトークンを消す
 await p.reload();await p.waitForSelector('#apiLogout');await p.click('#apiLogout');await p.waitForSelector('#apiLogin');
 await check('ログアウトでトークンを消す',async()=>assert.strictEqual(await store('apiToken'),undefined));
 await close();
 for(const [x,l] of results)console.log(x,l);
 const ng=results.filter(x=>x[0]==='NG').length;console.log(ng?`NG ${ng}件`:`すべてOK（${results.length}件）`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
