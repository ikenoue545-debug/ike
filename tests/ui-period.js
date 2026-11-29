// v4.4b S2：当期の仕訳帳の、対象期間の外の行の案内と「対象期間を広げる」の動作確認（架空データだけを使う）。
//   node tests/ui-period.js [スクリーンショットの出力先]
// 架空の仕訳帳は 2026-01〜2026-09（月ごとに19〜27行）。
'use strict';
const path=require('path'),fs=require('fs'),assert=require('assert');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'/opt/node22/lib/node_modules/playwright');
const {chromePath}=require('./chrome-path');
const ROOT=path.join(__dirname,'..'),FX=path.join(__dirname,'fixtures');
const DIST=process.env.DIST||path.join(ROOT,'dist','自計化レビュー_v4.4b.html');
const J26=fs.readFileSync(path.join(FX,'journal-2026.csv'),'utf8');
const results=[];
const check=(label,fn,info)=>{try{fn();results.push(['OK',label]);}catch(e){results.push(['NG',label+'：'+String(e.message).split('\n')[0]+(info!==undefined?' ／ '+JSON.stringify(info).slice(0,600):'')]);}};

(async()=>{
 const out=process.argv[2];if(out)fs.mkdirSync(out,{recursive:true});
 const b=await chromium.launch({executablePath:chromePath()});
 const ctx=await b.newContext({viewport:{width:1360,height:940}});
 const p=await ctx.newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
 await p.goto('file://'+DIST);
 await p.waitForFunction(()=>window.LedgerApp&&window.ReviewAppBridge&&!window.ReviewAppBridge.loading()&&window.ReviewInbox&&window.ReviewPeriodExtend,{timeout:30000});
 const idle=()=>p.waitForFunction(()=>!window.LedgerApp.isAnalyzing(),null,{timeout:60000});
 // 会社を作り、当期の仕訳帳を入れてから、対象期間を設定する（狭い期間のまま入れると受信トレイが「要確認」にするため）
 const company=async(name,start,end,closingMonth)=>{
  await p.evaluate(([name,closingMonth])=>{const E=window.ReviewEngine,W=window.ReviewWorkspace,s=E.newSession();Object.assign(s.project,{name,type:'corp',start:'2026-01',end:'2026-09'});const ws=window.LedgerApp.getWorkspace();const c=W.add(ws,{name,entityType:'corp',closingMonth},s);window.LedgerApp.openCompany(c.id,'data');},[name,closingMonth]);
  await p.evaluate(text=>window.ReviewInbox.receive([new File([text],'journal-2026.csv',{type:'text/csv'})]),J26);
  await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return s&&!s.reading&&s.items.length>=1&&document.querySelector('#inboxDialog[open]');},null,{timeout:30000});
  await p.check('#inboxConfirm');await p.click('#inboxDialog [data-inbox="apply"]');
  await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return !s||!s.busy&&(s.view==='result'||s.error);},null,{timeout:60000});
  if(await p.$('#inboxDialog[open]'))await p.click('#inboxDialog .dialogfoot [data-inbox="close"]');
  await idle();
  await p.evaluate(([start,end])=>{const s=window.LedgerApp.getSession();s.project={...s.project,start,end};window.ReviewAppBridge.recompute();},[start,end]);
  await idle();
  await p.evaluate(()=>{if(!document.querySelector('#dropzone'))document.querySelector('[data-view="data"]')?.click();window.ReviewAppBridge.render();});
 };
 const banner=()=>p.evaluate(()=>{const e=document.querySelector('#periodBanner');return e?{text:e.textContent.replace(/\s+/g,' '),buttons:[...e.querySelectorAll('[data-period-extend]')].map(x=>x.dataset.periodExtend+':'+(x.dataset.periodEnd||''))}:null;});

 // 1. 対象期間 2026-01〜2026-06、決算月12 → 7〜9月の69行が期間外。9月まで広げる提案
 await company('期間A（架空）','2026-01','2026-06',12);
 let bn=await banner();
 check('1. 期間より後の行（7〜9月、69行）を知らせる',()=>{assert.ok(bn);assert.match(bn.text,/より後の行が69行あります（2026年7月〜2026年9月）/);},bn);
 check('1. 9月まで広げる提案（1回目は確認を求める）',()=>assert.deepStrictEqual(bn.buttons,['ask:2026-09']),bn);
 if(out)await p.screenshot({path:path.join(out,'period-1.png')});
 await p.click('#periodBanner [data-period-extend="ask"]');bn=await banner();
 check('1. 確認：確認済みの記録が再確認に戻ることを示し、確定・やめるを出す',()=>{assert.match(bn.text,/確認済みの記録は「再確認」に戻り/);assert.deepStrictEqual(bn.buttons,['confirm:2026-09','cancel:']);},bn);
 await p.click('#periodBanner [data-period-extend="cancel"]');bn=await banner();
 check('1. やめると元に戻る（期間は変わらない）',()=>{assert.deepStrictEqual(bn.buttons,['ask:2026-09']);},bn);
 // 確認の途中で当期の仕訳帳が変わったら、確認をやり直させる（古い確認のまま期間を変えない）
 await p.click('#periodBanner [data-period-extend="ask"]');
 await p.evaluate(()=>{const s=window.LedgerApp.getSession();s.datasets.current=s.datasets.current.slice(0,-1);window.ReviewAppBridge.render();});
 bn=await banner();
 check('1. 確認の途中で資料が変わると、確認をやり直させる',()=>assert.deepStrictEqual(bn.buttons,['ask:2026-09']),bn);
 await p.click('#periodBanner [data-period-extend="ask"]');
 const askText=(await banner()).text;
 check('1. 確認文：対象期間が変わるため、完了記録の引継ぎもしない',()=>assert.match(askText,/完了記録の引継ぎもしません/),askText);
 await p.click('#periodBanner [data-period-extend="confirm"]');await idle();
 await p.evaluate(()=>{if(!document.querySelector('#dropzone'))document.querySelector('[data-view="data"]')?.click();window.ReviewAppBridge.render();});
 const proj=await p.evaluate(()=>window.LedgerApp.getSession().project);bn=await banner();
 check('1. 確定すると対象期間が 2026-01〜2026-09 になり、案内が消える',()=>{assert.strictEqual(proj.start,'2026-01');assert.strictEqual(proj.end,'2026-09');assert.strictEqual(bn,null);},{proj,bn});

 // 2. 決算月3（事業年度 2026-01〜2026-03）、対象期間 2026-01〜2026-02 → 3月までだけ広げる。4〜9月は翌期として案内だけ
 await company('期間B（架空）','2026-01','2026-02',3);
 bn=await banner();
 check('2. 決算月までだけ広げる提案（3月）',()=>assert.deepStrictEqual(bn.buttons,['ask:2026-03']),bn);
 check('2. 決算月より後の行は、翌期として案内だけ（4〜9月の132行）',()=>assert.match(bn.text,/事業年度の終わり（2026年3月）より後の132行は、翌期の取引の可能性/),bn);

 // 3. 対象期間がすでに事業年度の終わり（決算月6、2026-01〜2026-06）→ 広げる提案はなく、翌期の案内だけ
 await company('期間C（架空）','2026-01','2026-06',6);
 bn=await banner();
 check('3. 事業年度の終わりまで設定済みなら、広げる提案はしない',()=>{assert.deepStrictEqual(bn.buttons,[]);assert.match(bn.text,/より後の69行は、翌期の取引の可能性/);},bn);

 // 4. 対象期間の開始より前の行（開始 2026-03）→ 前期の資料の混入を確認するよう促す。広げない
 await company('期間D（架空）','2026-03','2026-09',null);
 bn=await banner();
 check('4. 開始より前の行（1〜2月、42行）は、確認を促すだけ（ボタンなし）',()=>{assert.match(bn.text,/より前の行が42行あります（2026年1月〜2026年2月）/);assert.match(bn.text,/自動では広げません/);assert.deepStrictEqual(bn.buttons,[]);},bn);

 // 5. 決算月が未設定なら、開始月から12か月目を事業年度の終わりとみなす
 const fe=await p.evaluate(()=>[window.ReviewPeriodExtend.fiscalEnd('2026-04',null),window.ReviewPeriodExtend.fiscalEnd('2026-04',3),window.ReviewPeriodExtend.fiscalEnd('2026-01',12)]);
 check('5. 事業年度の終わりの計算（未設定・3月決算・12月決算）',()=>assert.deepStrictEqual(fe,['2027-03','2027-03','2026-12']),fe);

 // 6. 期間外の行がなければ案内は出ない
 await company('期間E（架空）','2026-01','2026-09',12);
 bn=await banner();
 check('6. 期間外の行がなければ案内なし',()=>assert.strictEqual(bn,null),bn);
 if(out){await p.setViewportSize({width:390,height:844});await company('期間F（架空）','2026-01','2026-06',12);await p.screenshot({path:path.join(out,'period-390.png')});}

 // 7. 消費税の経理方式：架空の仕訳帳は税区分が空欄なので判定保留。設定を選ぶと保存される
 await company('方式A（架空）','2026-01','2026-09',12);
 const tax=()=>p.evaluate(()=>{const e=document.querySelector('#taxMethodBanner');return e?e.textContent.replace(/\s+/g,' '):null;});
 let tx=await tax();
 check('7. 税区分が空欄の仕訳帳は、方式を判定保留にする',()=>{assert.ok(tx);assert.match(tx,/判定できない（判定保留）/);assert.match(tx,/方式列に有効な値がなく/);assert.strictEqual((tx.match(/方式列に有効な値がなく/g)||[]).length,1,'同じ理由を2回出さない');},tx);
 await p.selectOption('#taxMethodBanner [data-tax-setting]','exclusive');await p.waitForTimeout(300);
 const saved=await p.evaluate(()=>window.LedgerApp.getSession().v44.facts);
 check('7. 会社の設定を選ぶと保存される',()=>assert.deepStrictEqual(saved,{taxInclusive:'exclusive'}),saved);
 // 8. 方式の列に「税抜」がある仕訳帳 → 税抜と推定。会社の設定が税込なら「差あり」
 const lines=J26.split(/\r?\n/).filter(Boolean),head=lines[0].split(','),ti=head.indexOf('借方税区分');
 const taxed=[lines[0]+',消費税経理処理方法',...lines.slice(1).map(l=>{const c=l.split(',');if(/費$/.test(c[2]))c[ti]='課対仕入10%';return c.join(',')+',税抜';})].join('\n');
 await p.evaluate(()=>{const E=window.ReviewEngine,W=window.ReviewWorkspace,s=E.newSession();Object.assign(s.project,{name:'方式B（架空）',type:'corp',start:'2026-01',end:'2026-09'});const ws=window.LedgerApp.getWorkspace();const c=W.add(ws,{name:'方式B（架空）',entityType:'corp',closingMonth:12},s);window.LedgerApp.openCompany(c.id,'data');});
 await p.evaluate(text=>window.ReviewInbox.receive([new File([text],'journal-2026-taxed.csv',{type:'text/csv'})]),taxed);
 await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return s&&!s.reading&&s.items.length>=1&&document.querySelector('#inboxDialog[open]');},null,{timeout:30000});
 await p.check('#inboxConfirm');await p.click('#inboxDialog [data-inbox="apply"]');
 await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return !s||!s.busy&&(s.view==='result'||s.error);},null,{timeout:60000});
 if(await p.$('#inboxDialog[open]'))await p.click('#inboxDialog .dialogfoot [data-inbox="close"]');await idle();
 await p.evaluate(()=>{if(!document.querySelector('#dropzone'))document.querySelector('[data-view="data"]')?.click();window.ReviewAppBridge.render();});
 tx=await tax();
 check('8. 方式の列が「税抜」なら、税抜と推定（確からしさ：高）',()=>assert.match(tx,/仕訳帳からの推定：税抜（確からしさ：高）/),tx);
 await p.selectOption('#taxMethodBanner [data-tax-setting]','inclusive');await p.waitForTimeout(300);tx=await tax();
 check('8. 会社の設定が税込なら「差あり」を示す',()=>assert.match(tx,/仕訳から推定した方式は税抜、会社設定は税込です/),tx);
 await p.selectOption('#taxMethodBanner [data-tax-setting]','exclusive');await p.waitForTimeout(300);tx=await tax();
 check('8. 会社の設定が税抜なら「一致」',()=>assert.match(tx,/会社設定と一致します（税抜）/),tx);
 if(out){await p.$eval('#taxMethodBanner',e=>e.scrollIntoView());await p.screenshot({path:path.join(out,'tax-method.png')});}

 // 9. 制度の確認：3月決算の法人（2026-04〜2027-03）。区分が未設定の会社はすべて判定保留
 const rules=async(name,entityType,closingMonth,start,end)=>{
  await p.evaluate(([name,entityType,closingMonth,start,end])=>{const E=window.ReviewEngine,W=window.ReviewWorkspace,s=E.newSession();Object.assign(s.project,{name,type:'corp',start,end});const ws=window.LedgerApp.getWorkspace();const c=W.add(ws,{name,entityType,closingMonth},s);if(!entityType)c.entityType='';/* W.add は空の区分をプロジェクトの区分で埋めるため、未設定の場面を作る */window.LedgerApp.openCompany(c.id,'data');},[name,entityType,closingMonth,start,end]);
  await idle();await p.evaluate(()=>{if(!document.querySelector('#dropzone'))document.querySelector('[data-view="data"]')?.click();window.ReviewAppBridge.render();});
  return p.evaluate(()=>{const e=document.querySelector('#rulesPanel');if(!e)return null;e.open=true;return {summary:e.querySelector('summary').textContent,rows:[...e.querySelectorAll('tbody tr')].map(r=>[r.querySelector('th').textContent.split('成立')[0].split('改正案')[0].trim(),r.querySelector('.v44-rule-status').textContent])};});
 };
 let rl=await rules('制度A（架空）','corp',3,'2026-04','2027-03');
 const stOf=(rl,name)=>rl.rows.find(r=>r[0].startsWith(name))?.[1];
 check('9. 3月決算の法人（2026年4月〜2027年3月）：2割特例・防衛特別法人税は「適用し得る」',()=>{assert.strictEqual(stOf(rl,'2割特例'),'適用し得る');assert.strictEqual(stOf(rl,'防衛特別法人税'),'適用し得る');},rl);
 check('9. 3割特例は法人なので「対象外」、飲食料品の税率引下げは「判定に使わない」',()=>{assert.strictEqual(stOf(rl,'3割特例'),'対象外');assert.strictEqual(stOf(rl,'飲食料品の消費税率引下げ'),'判定に使わない');},rl);
 if(out){await p.$eval('#rulesPanel',e=>e.scrollIntoView());await p.screenshot({path:path.join(out,'rules.png')});}
 rl=await rules('制度B（架空）','',null,'2026-04','2027-03');
 check('9. 区分が未設定の会社は、すべて判定保留（未成立の改正は判定に使わない）',()=>assert.ok(rl.rows.every(r=>r[1]==='判定保留'||r[1]==='判定に使わない')),rl);

 check('ページのエラーなし',()=>assert.deepStrictEqual(errors,[]),errors);
 await b.close();
 for(const [x,l]of results)console.log(x,l);
 const ng=results.filter(x=>x[0]==='NG').length;console.log(ng?`NG ${ng}件`:`すべてOK（${results.length}件）`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
