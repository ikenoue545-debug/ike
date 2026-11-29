// v4.6 段階2：拡張機能の中で「開発用テスト事業所につなぐ → 案を作る → 確認 → freee に登録 → 取り消す」を通しで動かす（架空の freee だけ）。
//   node tests/ui-extension-register.js              確かめる
//   node tests/ui-extension-register.js --record DIR 確かめながら録画（DIR/登録_段階2_デモ.webm）
// 本物の freee には接続しない（ext-harness が通信先を 127.0.0.1 の架空の freee に向けた写しを使う）
'use strict';
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),H=require('./ext-harness'),FB=require('./fixtures/fake-bookkeeping');
const ri=process.argv.indexOf('--record'),OUT=ri>0?path.resolve(process.argv[ri+1]||'demo'):null;
const wait=ms=>new Promise(r=>setTimeout(r,OUT?ms:0));
const results=[];const check=async(label,fn)=>{try{await fn();results.push(['OK',label]);}catch(e){results.push(['NG',label+'：'+e.message]);}};
(async()=>{
 const vdir=OUT&&fs.mkdtempSync(path.join(os.tmpdir(),'jikeika-video-'));
 const {ctx,sw,extId,close}=await H.open({fastApi:true,...(OUT?{recordVideo:{dir:vdir,size:{width:1280,height:720}}}:{})});
 await sw.evaluate(()=>chrome.storage.local.set({consent:{at:new Date().toISOString(),by:'デモ'}}));
 const p=await ctx.newPage(),errors=[];p.on('pageerror',e=>{errors.push(e.message);if(process.env.STACK)console.error(e.stack);});
 let dialogs=0;p.on('dialog',d=>{dialogs++;d.accept();});
 const caption=async t=>{if(!OUT)return;await p.evaluate(t=>{let c=document.getElementById('demo-cap');if(!c){c=document.createElement('div');c.id='demo-cap';c.style.cssText='position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:99999;background:rgba(5,12,24,.94);color:#fff;border:1px solid #ffcf8a;border-radius:12px;padding:10px 18px;font:600 16px "Noto Sans JP","Yu Gothic",sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.5);max-width:90%;text-align:center';document.body.appendChild(c);}c.textContent=t;},t);await wait(3200);};
 const D=FB.state(),txn=d=>D.txns.find(t=>t.description===d&&t.date>='2026-11-01');
 try{
  await p.goto(`chrome-extension://${extId}/proposals.html`);await p.waitForSelector('#tConnect');
  await caption('段階2：開発用テスト事業所で、確認済みの登録案を freee に登録します（これは架空の freee です）');
  await check('名前が「開発用テスト事業所」でない事業所にはつながない（トークンの形が違えば断る）',async()=>{
   await p.fill('#tToken','short');await p.fill('#tCompany','1');await p.click('#tConnect');
   await p.waitForSelector('#tMsg');assert.match(await p.textContent('#tMsg'),/形が違います/);
  });
  await caption('開発者ページの「クリップボードにコピー」で写したトークンを貼り、事業所IDを入れてつなぎます');
  await p.type('#tToken','dev-test-token-'+'x'.repeat(24),{delay:OUT?15:0});await p.fill('#tCompany','');await p.type('#tCompany','1',{delay:OUT?120:0});await p.click('#tConnect');
  await check('開発用テスト事業所につながる（トークンは session だけ）',async()=>{
   await p.waitForFunction(()=>/につなぎました/.test(document.querySelector('#tMsg')?.textContent||''));
   const st=await sw.evaluate(async()=>({s:await chrome.storage.session.get('writeToken'),l:JSON.stringify(await chrome.storage.local.get(null))}));
   assert.equal(st.s.writeToken.companyId,1);assert.ok(!st.l.includes('dev-test-token-'),'local にトークンがない');
  });
  await caption('同じ事業所IDを入れて「読み取って案を作る」。読み取りは貼ったトークンで、読み取りの許可リストのままです');
  await p.type('#confirmId','1',{delay:OUT?120:0});await p.click('#make');await p.waitForSelector('#list',{timeout:120000});
  const row=t=>p.locator('#list tr',{hasText:t});
  await caption('「高」の案をまとめて確認し、「中」のコーヒー代は会議費に直してから確認します');
  await p.fill('#reviewer','架空 確認者');await p.press('#reviewer','Tab');
  await p.click('#bulk');await wait(900);
  await row('ｶｸｳｺｰﾋｰ').scrollIntoViewIfNeeded();
  await row('ｶｸｳｺｰﾋｰ').locator('select').first().selectOption({label:'会議費'});await wait(700);
  await row('ｶｸｳｺｰﾋｰ').getByRole('button',{name:'確認'}).click();await wait(700);
  await p.locator('#write').scrollIntoViewIfNeeded();
  await caption('確認済みの件数と合計を見て、事業所IDを入れてから登録します');
  const ready=await p.textContent('#wRegister');
  await check('登録ボタンに確認済みの件数と合計が出る',async()=>assert.match(ready,/確認済みの \d+件（[\d,]+円）を登録する/));
  await p.type('#wConfirm','1',{delay:OUT?120:0});await wait(600);
  await p.click('#wRegister');
  await p.waitForSelector('dialog.ui-modal');dialogs++;await p.click('#modalOk');   // 確認はモーダル（事業所・件数・合計を見せる）
  await p.waitForFunction(()=>/登録 \d+/.test(document.querySelector('#write')?.textContent||''),null,{timeout:60000});
  await p.locator('#write .card').first().scrollIntoViewIfNeeded();
  await caption('登録しました。明細から取引を作り、その明細で消し込んでいます。記録に件数と確認した人が残ります');
  const n=+(ready.match(/確認済みの (\d+)件/)[1]);
  await check('freee（架空）に確認済みの件数だけ取引ができ、明細は消込済みになる',async()=>{
   const done=D.txns.filter(t=>t.date>='2026-11-01'&&t.status===2);
   assert.equal(done.length,n);assert.equal(D.deals.filter(d=>d.fromTxn).length,n);
   assert.equal(txn('ｶｸｳｺｰﾋｰ').status,2);
   const d=D.deals.find(d=>d.fromTxn===txn('ｶｸｳｺｰﾋｰ').id);assert.equal(d.details[0].account_item_id,205,'人が直した科目（会議費）で登録');assert.match(d.ref_number,/^v46-/);
   assert.equal(txn('ｷﾕｳﾖ ｶｸｳ').status,1,'確認していない明細は送らない');
  });
  await check('通信は create_deal と確かめの GET だけ（PUT・DELETE・POST /deals なし）',async()=>{
   const w=H.apiLog.filter(x=>!x.startsWith('GET'));assert.ok(w.length>=n);
   assert.ok(w.every(x=>/^POST \/fapi\/api\/1\/wallet_txns\/\d+\/create_deal$/.test(x)),w.join('\n'));
  });
  await check('もう一度押せない（登録済みは件数に入らない）・一覧に「freee に登録済み」が出る',async()=>{
   assert.equal(await p.isDisabled('#wRegister'),true);assert.match(await p.textContent('#wRegister'),/確認済みの 0件/);
   assert.match(await row('ｶｸｳｺｰﾋｰ').textContent(),/freee に登録済み/);
  });
  await caption('「この登録を取り消す」で消込を外すと、取引は freee が消します（人が直した取引は消しません）');
  await p.getByRole('button',{name:'この登録を取り消す'}).click();
  await p.waitForSelector('dialog.ui-modal');dialogs++;await p.click('#modalOk');
  await p.waitForFunction(()=>/取り消し \d+/.test(document.querySelector('#write')?.textContent||''),null,{timeout:60000});
  await check('取り消すと明細は未処理に戻り、取引は消える',async()=>{
   assert.equal(D.txns.filter(t=>t.date>='2026-11-01'&&t.status===2).length,0);assert.equal(D.deals.filter(d=>d.fromTxn).length,0);
   assert.ok(H.apiLog.filter(x=>x.endsWith('/reset')).length===n);
  });
  await caption('取り消した明細は、確認し直せばもう一度登録できます。本物の関与先には、freee の確認が済むまで登録しません');
  await check('確認のモーダルが2回（登録・取り消し）出た',async()=>assert.equal(dialogs,2));
  await check('ページのエラーなし',async()=>assert.deepEqual(errors,[]));
 }finally{
  if(OUT){const video=p.video();await p.close();const src=await video.path();await close();fs.mkdirSync(OUT,{recursive:true});const dest=path.join(OUT,'登録_段階2_デモ.webm');fs.copyFileSync(src,dest);fs.rmSync(vdir,{recursive:true,force:true});console.log('録画：'+dest);}
  else await close();
 }
 for(const [x,l] of results)console.log(x,l);
 const ng=results.filter(x=>x[0]==='NG').length;console.log(ng?`NG ${ng}件`:`すべてOK（${results.length}件）`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
