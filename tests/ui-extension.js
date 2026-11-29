// v4.5（試作）拡張機能：架空の freee 風ページでCSVを出力 → 拡張機能が検知 → 一覧から送る → 自計化レビューの受信トレイに入る、までを確かめる。
//   node tests/ui-extension.js
// 本物の freee には接続しない。データはすべて架空（tests/fixtures）。
'use strict';
const assert=require('assert');
const H=require('./ext-harness');
const results=[];
const check=async(label,fn)=>{try{await fn();results.push(['OK',label]);}catch(e){results.push(['NG',label+'：'+String(e.message).split('\n')[0]]);}};
(async()=>{
 const {ctx,sw,extId,base,close}=await H.open();
 const items=()=>sw.evaluate(async()=>(await chrome.storage.local.get('items')).items||[]);
 const store=k=>sw.evaluate(async k=>(await chrome.storage.local.get(k))[k],k);
 const freee=await ctx.newPage();await freee.goto(base+'/freee/');
 const download=async id=>{const [d]=await Promise.all([freee.waitForEvent('download'),freee.click('#'+id)]);await d.path();await freee.waitForTimeout(600);};
 const waitItems=async n=>{for(let i=0;i<40;i++){if((await items()).length>=n)return;await freee.waitForTimeout(150);}};

 await check('freee の画面に「動作中」の表示が出る（了承前は取り込まないと表示）',async()=>assert.match(await freee.textContent('#jikeika-ext-badge'),/了承が未記録/));
 await download('dlBS');await waitItems(1);
 await check('了承の記録がないと取り込まない（中身を持たない）',async()=>{const it=await items();assert.strictEqual(it.length,1);assert.strictEqual(it[0].status,'skipped');assert.ok(!it[0].text);});

 const popup=await ctx.newPage();await popup.goto(`chrome-extension://${extId}/popup.html`);
 await popup.fill('#cScope','読み取りのみ。仕訳帳・月次BS・月次PL（架空のテスト）');await popup.click('#cSave');
 await check('了承を記録すると「動作中」になる',async()=>{await popup.waitForFunction(()=>document.querySelector('#stateText')?.textContent==='動作中',null,{timeout:5000});assert.ok(await store('consent'));});
 await freee.reload();
 await check('freee の画面の表示も「動作中」に変わる',async()=>assert.match(await freee.textContent('#jikeika-ext-badge'),/動作中/));
 for(const id of ['dlJournal','dlBS','dlPL','dlOther'])await download(id);
 await download('dlBS');   // 同じものをもう一度
 await waitItems(4);
 await check('仕訳帳・月次BS・月次PL の3つだけが一覧に入る（請求書は対象外、同じ内容の2回目は重複させない）',async()=>{
  const it=(await items()).filter(x=>x.status==='new');
  assert.deepStrictEqual(it.map(x=>x.kind).sort(),['journal','monthlyBS','monthlyPL']);
  assert.ok(it.every(x=>/^[0-9a-f]{64}$/.test(x.sha256)&&x.text));
  const bs=it.find(x=>x.kind==='monthlyBS');assert.strictEqual(bs.company,'やまだデザイン事務所（架空）');assert.strictEqual(bs.period,'2026-01〜2026-12');assert.match(bs.label,/取引先別/);
  const j=it.find(x=>x.kind==='journal');assert.match(j.period,/^2026-01-03〜/);assert.ok(j.rows>100);
 });
 await check('拡張機能のアイコンに件数が出る',async()=>assert.strictEqual(await sw.evaluate(()=>chrome.action.getBadgeText({})),'3'));
 await popup.reload();await popup.click('#goCsv');await popup.click('#sendBtn');
 await check('「レビューへ送る」で送る準備ができる',async()=>{const ob=await store('outbox');assert.ok(ob);assert.strictEqual(ob.items.length,3);assert.strictEqual(ob.company,'やまだデザイン事務所（架空）');});

 // アプリ側
 const app=await ctx.newPage();const errors=[];app.on('pageerror',e=>errors.push(e.message));
 await app.goto(base+'/app/');
 await app.waitForFunction(()=>window.LedgerApp&&window.ReviewAppBridge&&!window.ReviewAppBridge.loading()&&window.ReviewInbox&&window.ReviewExtReceiver,{timeout:30000});
 const addCompany=name=>app.evaluate(name=>{const E=window.ReviewEngine,W=window.ReviewWorkspace,s=E.newSession();Object.assign(s.project,{name,type:'individual',start:'2026-01',end:'2026-12'});const ws=window.LedgerApp.getWorkspace();const c=W.add(ws,{name,entityType:'individual',closingMonth:12},s);window.LedgerApp.openCompany(c.id,'data');return c.id;},name);
 const other=await addCompany('さとう商店（架空）');
 const yamada=await addCompany('やまだデザイン事務所（架空）');
 await app.waitForSelector('#jikeika-ext-banner',{timeout:10000});
 await check('アプリを開くと、届いている資料の案内が出る',async()=>assert.match(await app.textContent('#jikeika-ext-banner'),/3ファイル[\s\S]*やまだデザイン事務所（架空）/));
 await app.click('#jikeika-ext-banner button:has-text("受信トレイで確認")');
 await app.waitForSelector('#extCompanyDialog[open]');
 await check('初回は、事業所と会社の対応を確認する',async()=>assert.match(await app.textContent('#extCompanyDialog'),/やまだデザイン事務所（架空）[\s\S]*開いている会社/));
 await app.click('#extCompanyDialog button[value="yes"]');
 await app.waitForFunction(()=>{const s=window.ReviewInbox.state();return s&&!s.reading&&s.items.length>=3&&document.querySelector('#inboxDialog[open]');},null,{timeout:60000});
 await check('受信トレイに3ファイルが入り、種類が判定される',async()=>{const k=await app.evaluate(()=>window.ReviewInbox.state().items.map(i=>i.kind||i.type).sort());assert.strictEqual(k.length,3);});
 await app.waitForFunction(()=>!document.getElementById('jikeika-ext-banner'),null,{timeout:10000});
 await check('受け取られたら、拡張機能は中身を消して記録だけ残す',async()=>{assert.strictEqual(await store('outbox'),undefined);const it=(await items()).filter(x=>x.status==='sent');assert.strictEqual(it.length,3);assert.ok(it.every(x=>!x.text));});
 await app.evaluate(()=>document.querySelector('#inboxDialog[open]')?.close());

 // 受け口の検査（ページの中から直接送って確かめる）
 const send=d=>app.evaluate(d=>new Promise(res=>{const on=e=>{if(e.data?.type==='jikeika-ext/result'&&e.data.id===d.id){removeEventListener('message',on);res(e.data);}};addEventListener('message',on);postMessage(d,'*');setTimeout(()=>res(null),8000);}),d);
 const text='"月次推移：貸借対照表_やまだデザイン事務所（架空）（期間：2026年01月～2026年12月、表示単位：円）"\n';
 const sha=await app.evaluate(async t=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(t)))].map(x=>x.toString(16).padStart(2,'0')).join(''),text);
 const mk=(o={})=>({type:'jikeika-ext/delivery',version:1,id:'test'+Math.random().toString(36).slice(2,10),envelope:{company:'やまだデザイン事務所（架空）',files:[{name:'a.csv',sha256:sha}]},files:[{name:'a.csv',text}],...o});
 await check('中身が記録と違う（改ざん）なら受け取らない',async()=>{const r=await send(mk({files:[{name:'a.csv',text:text+'x'}]}));assert.strictEqual(r.ok,false);assert.match(r.reason,/中身/);});
 await check('版が違えば受け取らない',async()=>{const r=await send(mk({version:2}));assert.strictEqual(r.ok,false);assert.match(r.reason,/版/);});
 await check('CSV以外の名前・数の多すぎは受け取らない',async()=>{
  let r=await send(mk({files:[{name:'../a.exe',text}],envelope:{company:'やまだデザイン事務所（架空）',files:[{name:'../a.exe',sha256:sha}]}}));assert.strictEqual(r.ok,false);
  const many=Array.from({length:11},(_, i)=>({name:`a${i}.csv`,text}));r=await send(mk({files:many,envelope:{company:'やまだデザイン事務所（架空）',files:many.map(f=>({name:f.name,sha256:sha}))}}));assert.strictEqual(r.ok,false);assert.match(r.reason,/10ファイル/);
 });
 await app.evaluate(id=>window.LedgerApp.openCompany(id,'data'),other);
 await check('登録と違う会社を開いているときは受け取らない（取り違え防止）',async()=>{const r=await send(mk());assert.strictEqual(r.ok,false);assert.match(r.reason,/別の会社/);});
 await check('ページのエラーなし',async()=>assert.deepStrictEqual(errors,[]));
 await check('拡張機能に、freee のドメイン以外への通信先・画面の自動操作がない（コードの検索）',async()=>{
  const fs=require('fs'),path=require('path'),dir=path.join(__dirname,'..','extension');
  const src=fs.readdirSync(dir).filter(f=>/\.js$/.test(f)).map(f=>fs.readFileSync(path.join(dir,f),'utf8')).join('\n');
  // SVG の名前空間（http://www.w3.org/2000/svg）は通信先ではないので除く。コードに書いてよい URL は、freee の公式 API・ログインの2つだけ（ほかはダウンロードの URL を読み直すだけ）
  assert.deepStrictEqual([...new Set(src.match(/https?:\/\/[^\s'"`)]+/g)||[])].filter(u=>u!=='http://www.w3.org/2000/svg').sort(),['http://127.0.0.1:47615','https://accounts.secure.freee.co.jp','https://api.freee.co.jp']);   // 127.0.0.1:47615 は、この PC の中継役（証憑を Claude で読む。設計の通信先）
  assert.ok(!/\.click\(\)|dispatchEvent\(|XMLHttpRequest|WebSocket|sendBeacon/.test(src));
  const m=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
  assert.deepStrictEqual(m.host_permissions,['https://*.freee.co.jp/*','http://127.0.0.1:47615/*']);
  assert.deepStrictEqual(m.permissions.sort(),['downloads','identity','storage','unlimitedStorage']);
  assert.ok(!/['"](PUT|PATCH)['"]/.test(src),'PUT・PATCH はコードにない（取引の置き換えはしない）');
  // 読み取り側（write-api.js・proposals.js 以外）の POST はトークン発行と、その確認の2か所だけ。proposals.js の POST は 127.0.0.1 の中継役（証憑を読む）だけ
  const read=fs.readdirSync(dir).filter(f=>/\.js$/.test(f)&&!['write-api.js','proposals.js'].includes(f)).map(f=>fs.readFileSync(path.join(dir,f),'utf8')).join('\n');
  assert.strictEqual((read.match(/'POST'/g)||[]).length,2,'読み取り側の POST はトークン発行と、その確認の2か所だけ');
  assert.ok(!/['"]DELETE['"]/.test(read),'読み取り側に DELETE はない');
  const pr=fs.readFileSync(path.join(dir,'proposals.js'),'utf8');assert.ok(!/api\.freee|fetch\((?!BRIDGE)/.test(pr),'画面が freee と直接通信しない（中継役だけ）');
  // write-api.js（v4.6 段階2・3）：書き込みの窓口は create_deal・reset・reconcile（承認した明細だけ）、receipts・deals、DELETE はこの登録で作った取引だけ
  const w=fs.readFileSync(path.join(dir,'write-api.js'),'utf8');
  assert.ok(w.includes(String.raw`/^\/api\/1\/wallet_txns\/(\d+)\/(create_deal|reset|reconcile)$/`),'明細への書き込みは create_deal・reset・reconcile だけ');
  assert.ok(w.includes(`if(method==='DELETE'&&del&&owned?.has(+del[1]))return;`),'DELETE はこの登録で作った取引だけ');
  assert.strictEqual((w.match(/method==='(POST|DELETE)'&&/g)||[]).length,3,'書き込みの許可は3行だけ');
 });
 await close();
 for(const [x,l] of results)console.log(x,l);
 const ng=results.filter(x=>x[0]==='NG').length;console.log(ng?`NG ${ng}件`:`すべてOK（${results.length}件）`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
