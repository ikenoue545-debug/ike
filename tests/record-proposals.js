// v4.6 段階1：登録案を見て直す画面の録画（架空の freee・架空データだけ）。
//   node tests/record-proposals.js [出力フォルダ]     → <出力フォルダ>/登録案_デモ.webm
// 拡張機能（テスト用の写し。通信先は 127.0.0.1 の架空の freee）を読み込んだ Chromium を動かし、
// ポップアップ → 登録案を作る → 直す・確認・まとめて確認 → 絞り込み → CSV 保存、までを撮る。本物の freee には接続しない。
'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),H=require('./ext-harness');
const OUT=path.resolve(process.argv[2]||path.join(__dirname,'..','demo'));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 fs.mkdirSync(OUT,{recursive:true});
 const vdir=fs.mkdtempSync(path.join(os.tmpdir(),'jikeika-video-'));
 const {ctx,sw,extId,close}=await H.open({fastApi:true,recordVideo:{dir:vdir,size:{width:1280,height:720}}});
 // 了承・つないだ事業所・読み取り用トークンは、ポップアップで済ませた状態にしておく（架空）
 await sw.evaluate(()=>chrome.storage.local.set({consent:{at:new Date().toISOString(),by:'デモ'},apiClient:{client_id:'fake-client-id',client_secret:'fake-client-secret'},
  apiToken:{access:'fake_access_'+'A'.repeat(30),refresh:'fake_refresh_'+'B'.repeat(30),expires_at:Date.now()+3600e3},apiCompany:{id:1,name:'やまだデザイン事務所（架空）',fiscal_years:[{start_date:'2026-01-01',end_date:'2026-12-31'}]}}));
 const p=await ctx.newPage();
 const caption=async t=>{await p.evaluate(t=>{let c=document.getElementById('demo-cap');if(!c){c=document.createElement('div');c.id='demo-cap';c.style.cssText='position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:99999;background:rgba(5,12,24,.92);color:#fff;border:1px solid #6be4ef;border-radius:12px;padding:10px 18px;font:600 16px "Noto Sans JP","Yu Gothic",sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.5);max-width:90%;text-align:center';document.body.appendChild(c);}c.textContent=t;},t);await wait(2200);};
 await p.goto(`chrome-extension://${extId}/popup.html`);await p.waitForSelector('#goProposals');
 await caption('拡張機能のポップアップ：「登録案を見て直す（試作）」を開きます');
 await p.hover('#goProposals');await wait(800);
 await p.goto(`chrome-extension://${extId}/proposals.html`);await p.waitForSelector('#confirmId');
 await caption('取り違え防止のため、つないでいる事業所のIDを入れてから読み取ります（freee には書きません）');
 await p.type('#confirmId','1',{delay:150});await p.click('#make');
 await p.waitForSelector('#list',{timeout:120000});
 await caption('未処理の明細8件に、過去24か月の取引から「高・中・低・人が決める」の案が付きました');
 await p.mouse.wheel(0,260);await wait(1200);
 const row=t=>p.locator('#list tr',{hasText:t});
 await row('ｶｸｳｺｰﾋｰ').scrollIntoViewIfNeeded();
 await caption('「中」：過去の登録が会議費と消耗品費に分かれています。会議費に直します');
 await row('ｶｸｳｺｰﾋｰ').locator('select').first().selectOption({label:'会議費'});await wait(900);
 await row('ｶｸｳｺｰﾋｰ').getByRole('button',{name:'確認'}).click();await wait(900);
 await row('ｶｸｳｾﾐﾅｰ').scrollIntoViewIfNeeded();
 await caption('「人が決める」：履歴がないので、人が科目と税区分を選んでから1件ずつ確認します');
 await row('ｶｸｳｾﾐﾅｰ').locator('select').nth(0).selectOption({label:'支払手数料'});await wait(600);
 await row('ｶｸｳｾﾐﾅｰ').locator('select').nth(1).selectOption({label:'課対仕入10%'});await wait(600);
 await row('ｶｸｳｾﾐﾅｰ').getByRole('button',{name:'確認'}).click();await wait(900);
 await row('ｷﾕｳﾖ').scrollIntoViewIfNeeded();
 await caption('給与・自動登録ルールの対象などは案にしません（人が決める・ルールに任せる）');
 await row('ｷﾕｳﾖ').getByRole('button',{name:'保留'}).click();await wait(900);
 await p.evaluate(()=>window.scrollTo({top:0,behavior:'smooth'}));await wait(800);
 await caption('確認する人の名前を入れ、「高」で直していないものだけをまとめて確認します');
 await p.fill('#reviewer','架空 確認者');await p.press('#reviewer','Tab');await wait(500);
 await p.click('#bulk');await wait(1200);
 await caption('確認済みだけに絞り込み。確認した人も残ります');
 await p.locator('select').filter({hasText:'状態：すべて'}).selectOption('checked');await wait(1800);
 await caption('一覧は CSV で保存できます（freee への登録は次の段階で付けます）');
 // CSV は chrome.downloads（保存先を聞く）で保存する。録画では押すところまで見せ、ファイルは中身の部品から直接書く
 await p.hover('#csv');await wait(1200);
 const csv=await p.evaluate(()=>{const s=document.querySelectorAll('#list tbody tr').length;return s;});
 fs.writeFileSync(path.join(OUT,'登録案_デモ_表示件数.txt'),String(csv));
 const video=p.video();await p.close();
 const src=await video.path();await close();
 const dest=path.join(OUT,'登録案_デモ.webm');fs.copyFileSync(src,dest);fs.rmSync(vdir,{recursive:true,force:true});
 console.log('録画：'+dest);
})().catch(e=>{console.error(e);process.exit(1);});
