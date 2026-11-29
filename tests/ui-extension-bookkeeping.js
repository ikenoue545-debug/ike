// v4.6 段階1：拡張機能の中（service worker）で fetchBookkeeping を動かし、架空の freee（ext-harness）から読めることを確かめる。
//   node tests/ui-extension-bookkeeping.js   （Playwright と Chromium が要る。ブラウザなしの確認は tests/bookkeeping-fetch.test.mjs）
'use strict';
const assert=require('assert'),H=require('./ext-harness'),FB=require('./fixtures/fake-bookkeeping');
(async()=>{
 const {ctx,sw,extId,close}=await H.open();
 // service worker では import() が使えないので、拡張機能のページの中で動かす（同じ chrome.storage・同じ権限）
 const pg=await ctx.newPage();await pg.goto(`chrome-extension://${extId}/proposals.html`);
 try{
  await sw.evaluate(()=>chrome.storage.local.set({apiToken:{access:'fake_access_'+'A'.repeat(30),refresh:'fake_refresh_'+'B'.repeat(30),expires_at:Date.now()+3600e3}}));
  const d=await pg.evaluate(async()=>{const A=await import(chrome.runtime.getURL('api.js'));return A.fetchBookkeeping({company:{id:1,name:'架空事業所'},from:'2025-01-01',to:'2026-12-31'});});
  const D=FB.build();
  assert.equal(d.walletables.length,2);assert.equal(d.walletTxns.length,D.txns.length);assert.equal(d.deals.length,D.deals.length);assert.deepEqual(d.userMatchers.map(x=>x.id),[501]);
  assert.ok(H.apiLog.some(x=>x.includes('/wallet_txns')&&x.includes('walletable_id=11')&&x.includes('offset=100')));
  assert.ok(H.apiLog.every(x=>{const [m,u]=x.split(' ');return m==='GET'||m==='POST'&&u.startsWith('/fauth/public_api/token');}));
  console.log(`OK fetchBookkeeping（拡張機能の中）：明細${d.walletTxns.length}・取引${d.deals.length}・API ${d.calls}回`);
 }finally{await close();}
})().catch(e=>{console.error(e);process.exit(1);});
