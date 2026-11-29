// v4.4b S1（資料を更新しても、候補の内容が同じ完了記録は引き継ぐ）の動作確認（架空データだけを使う）。
//   node tests/ui-scoped.js [スクリーンショットの出力先]
// どの段階のあとにも、次の2つの不変条件を確かめる。
//   (安全)   完了のまま残った記録は、更新前にも完了で、新しい集計に同じ候補があり、その内容の指紋が更新前と同じ
//   (一貫)   保存データの段階と、画面の組み立て（build）の段階が一致する
'use strict';
const path=require('path'),fs=require('fs'),assert=require('assert');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'/opt/node22/lib/node_modules/playwright');
const {chromePath}=require('./chrome-path');
const ROOT=path.join(__dirname,'..'),FX=path.join(__dirname,'fixtures');
const DIST=process.env.DIST||path.join(ROOT,'dist','自計化レビュー_v4.4b.html'),BASE=path.join(ROOT,'base','jikeika-review-v4.3.html');
const read=f=>fs.readFileSync(path.join(FX,f),'utf8');
const J26=read('journal-2026.csv'),J25=read('journal-2025.csv'),BS=read('freee/bs-party-2026.csv'),PL=read('freee/pl-party-2026.csv');
const csv=(name,text)=>({name,text});
// 帳票の、ある科目の「科目合計」と「最初の内訳」の行の、ある列の金額を +delta する（内訳の合計＝科目合計を保つ）
function changedJournal(base,delta,line){
 const lines=base.split(/\r?\n/);const head=lines[0].split(',');const ai=head.findIndex(h=>/借方金額/.test(h)),bi=head.findIndex(h=>/貸方金額/.test(h));
 const cells=lines[line].split(',');const v=Number(cells[ai].replace(/"/g,''));cells[ai]=String(v+delta);cells[bi]=String(v+delta);lines[line]=cells.join(',');return lines.join('\n');
}
function bump(text,account,col,delta,alsoCol){
 const lines=text.split(/\r?\n/);let total=-1,part=-1;
 for(const [i,l]of lines.entries()){const c=l.split(',');if(c[1]!=='"'+account+'"')continue;if(c[2]==='""'&&total<0)total=i;else if(c[2]!=='""'&&part<0)part=i;}
 if(total<0||part<0)throw Error(account+' の行が見つかりません');
 for(const i of [total,part]){const c=lines[i].split(',');for(const k of [col,alsoCol].filter(x=>x!==undefined))c[k]='"'+(Number(c[k].replace(/"/g,''))+delta)+'"';lines[i]=c.join(',');}
 return lines.join('\n');
}
const results=[];
const check=(label,fn,info)=>{try{fn();results.push(['OK',label]);}catch(e){results.push(['NG',label+'：'+String(e.message).split('\n')[0]+(info!==undefined?' ／ '+JSON.stringify(info).slice(0,700):'')]);}};

(async()=>{
 const out=process.argv[2];if(out)fs.mkdirSync(out,{recursive:true});
 const b=await chromium.launch({executablePath:chromePath()});
 const ctx=await b.newContext({viewport:{width:1360,height:940}});
 const p=await ctx.newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
 const ready=()=>p.waitForFunction(()=>window.LedgerApp&&window.ReviewAppBridge&&!window.ReviewAppBridge.loading()&&window.ReviewInbox&&window.ReviewScopedReview,{timeout:30000});
 const idle=()=>p.waitForFunction(()=>!window.LedgerApp.isAnalyzing(),null,{timeout:60000});
 const render=()=>p.evaluate(()=>window.ReviewAppBridge.render());
 await p.goto('file://'+DIST);await ready();
 const drop=async list=>{
  await p.evaluate(fs=>window.ReviewInbox.receive(fs.map(f=>new File([f.text],f.name,{type:'text/csv'}))),list);
  await p.waitForFunction(n=>{const s=window.ReviewInbox.state();return s&&!s.reading&&s.items.length>=n&&document.querySelector('#inboxDialog[open]');},list.length,{timeout:30000});
  return p.evaluate(()=>window.ReviewInbox.state());
 };
 const apply=async()=>{
  const note=await p.$eval('#inboxDialog',d=>d.textContent);
  await p.check('#inboxConfirm');await p.click('#inboxDialog [data-inbox="apply"]');
  await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return !s||!s.busy&&(s.view==='result'||s.error);},null,{timeout:120000});
  await idle();
  const res=await p.$eval('#inboxDialog',d=>d.textContent);
  if(await p.$('#inboxDialog[open]'))await p.click('#inboxDialog .dialogfoot [data-inbox="close"]');
  await p.waitForFunction(()=>!document.querySelector('#inboxDialog[open]'));
  await render();
  return {note,res};
 };
 // 資料・条件を直接変えて、アプリと同じく無効化→再集計→描画する
 const mutate=async fn=>{await p.evaluate(fn);await idle();await render();};
 // 今、画面で完了と表示されている記録と、その候補の指紋
 const evidenceOfComplete=()=>p.evaluate(()=>{const R=window.ReviewResponseWorkflow,S=window.ReviewScopedReview,s=window.LedgerApp.getSession(),r=window.LedgerApp.getResult(),plan=R.build(s,r),byId=new Map(r.findings.map(f=>[f.id,f])),m={};for(const t of plan.tasks)if(t.stage==='complete'&&byId.has(t.id))m[t.id]=S.evidence(byId.get(t.id),r,s);return m;});
 const state=()=>p.evaluate(()=>{const R=window.ReviewResponseWorkflow,S=window.ReviewScopedReview,s=window.LedgerApp.getSession(),r=window.LedgerApp.getResult(),plan=R.build(s,r),byId=new Map(r.findings.map(f=>[f.id,f])),shown={},stored={},ev={};
  for(const t of plan.tasks)shown[t.id]=t.stage;for(const [id,x]of Object.entries(s.responseWorkflow.tasks))stored[id]=x.stage;for(const id of Object.keys(stored))if(byId.has(id))ev[id]=S.evidence(byId.get(id),r,s);
  return {shown,stored,ev,moves:[...S.moves(s)],v44:JSON.parse(JSON.stringify(s.v44)),history:Object.fromEntries(Object.entries(s.responseWorkflow.tasks).map(([id,x])=>[id,x.history.at(-1)])),decisions:JSON.parse(JSON.stringify(s.decisions))};});
 const invariants=(label,before,after)=>{
  // 付け替え（旧ID→新ID）をたどって、更新前の同じ記録と比べる
  const from=new Map((after.moves||[]).map(([a,b])=>[b,a]));
  check(label+'：(安全) 完了のまま残った記録は、同じ候補・同じ指紋',()=>{for(const [id,st]of Object.entries(after.stored))if(st==='complete'){const old=before[id]!==undefined?id:from.get(id);assert.ok(old&&before[old],'更新前に完了でなかった記録が完了：'+id);assert.strictEqual(after.ev[id],before[old],'指紋が違うのに完了：'+id);}});
  check(label+'：(一貫) 保存データと画面の段階が一致',()=>{for(const [id,st]of Object.entries(after.stored))assert.strictEqual(after.shown[id]==='complete',st==='complete',id+' 保存:'+st+' 画面:'+after.shown[id]);});
 };
 // 「変更不要」で完了させる（filter：根拠資料の種類。'' はすべて）
 const complete=(filter,n,note)=>p.evaluate(([filter,n,note])=>{
  const R=window.ReviewResponseWorkflow,s=window.LedgerApp.getSession(),r=window.LedgerApp.getResult(),plan=R.build(s,r),done=[];
  for(const t of plan.tasks){
   if(done.length>=n)break;if(t.kind!=='finding'||t.stage==='complete')continue;
   const types=[...new Set((t.record.findingSnapshot.sourceRefs||[]).map(x=>x.type+'|'+x.dimension))].sort().join(',');
   if(filter&&types!==filter)continue;
   if(!R.assist(s,r,t.id,{model:plan}).choices.find(c=>c.key==='no_change')?.enabled)continue;
   R.resolveShort(s,r,t.id,'no_change',{answer:'架空の確認：'+note,reference:'架空の資料',reviewer:'架空 確認者'});done.push(t.id);
  }
  window.ReviewAppBridge.save();return done;},[filter,n,note]);
 const removePrior=reason=>mutate(reason=>{const s=window.LedgerApp.getSession();s.datasets.prior=[];s.imports=s.imports.filter(i=>i.type!=='prior');window.ReviewResponseWorkflow.invalidate(s,reason);window.ReviewAppBridge.recompute();},reason);

 // 0. 会社を作り、基本の4資料を入れる
 await p.evaluate(()=>{const E=window.ReviewEngine,W=window.ReviewWorkspace,s=E.newSession();Object.assign(s.project,{name:'S1検証（架空）',type:'individual',start:'2026-01',end:'2026-09'});const ws=window.LedgerApp.getWorkspace();const c=W.add(ws,{name:'S1検証（架空）',entityType:'individual'},s);window.LedgerApp.openCompany(c.id,'data');});
 await drop([csv('journal-2026.csv',J26),csv('journal-2025.csv',J25),csv('bs-party-2026.csv',BS),csv('pl-party-2026.csv',PL)]);
 await apply();
 let st=await state();
 check('0. session.v44 の初期値',()=>assert.deepStrictEqual(st.v44,{schema:1,settings:{legacyInvalidate:false},facts:{}}),st.v44);

 // 1. 根拠の種類ごとに完了させる（当期の仕訳帳だけ×3、BSだけ×1、BS＋前期×1）
 const C=await complete('current|',3,'請求書と通帳で一致'),B=await complete('monthlyBS|party',1,'残高証明で一致'),BP=await complete('monthlyBS|party,prior|',1,'前期の資料で一致');
 check('1. 根拠の種類ごとに完了記録を作れた（前提）',()=>{assert.strictEqual(C.length,3);assert.strictEqual(B.length,1);assert.strictEqual(BP.length,1);},{C,B,BP});
 const all=[...C,...B,...BP];
 await render();st=await state();
 check('1. 5件とも完了',()=>all.forEach(id=>assert.strictEqual(st.shown[id],'complete')),all.map(id=>st.shown[id]));

 // 2. 再読込しても完了が残る
 await p.evaluate(()=>window.ReviewAppBridge.save());await p.waitForTimeout(800);
 await p.reload();await ready();
 const coId=await p.evaluate(()=>window.LedgerApp.getWorkspace().companies.find(c=>c.name.normalize('NFKC').startsWith('S1検証')).id);
 await p.evaluate(id=>window.LedgerApp.openCompany(id,'data'),coId);await idle();await render();
 st=await state();
 check('2. 再読込後も完了が残る',()=>all.forEach(id=>assert.strictEqual(st.shown[id],'complete')));

 // 3. PL だけ変える → 候補の内容が変わらない完了は引き継ぐ
 let before=await evidenceOfComplete();
 await drop([csv('pl-party-2026_修正.csv',bump(PL,'売上高',8,1,15))]);
 let shown=await apply();
 st=await state();invariants('3. PLを変更',before,st);
 const kept3=all.filter(id=>st.stored[id]==='complete');
 check('3. 仕訳帳だけを根拠にする3件は完了のまま',()=>C.forEach(id=>assert.strictEqual(st.stored[id],'complete')),all.map(id=>st.stored[id]));
 check('3. 反映前の説明は「最大」の件数と引継ぎ',()=>assert.match(shown.note,/最大\d+件が「再確認」に戻ります。対応記録のうち、集計し直しても候補の内容（根拠）が変わらないものは、完了に戻します/),shown.note.slice(0,300));
 check('3. 反映後の結果に、引き継いだ件数が出る',()=>assert.match(shown.res,new RegExp(`候補の内容（根拠）が変わらない対応記録 ${kept3.length}件は、完了のまま引き継ぎました`)),shown.res.slice(0,500));
 check('3. 引き継いだ記録の履歴に、無効化と引継ぎの理由が残る',()=>kept3.forEach(id=>{assert.strictEqual(st.history[id].event,'saved');assert.match(st.history[id].summary,/前回の完了を引き継ぎ/);}));
 // 引継ぎの保存で取り消しの基準がずれず、しばらく待っても「反映前に戻す」が使える（Codex の指摘）
 await p.waitForTimeout(1500);await p.evaluate(()=>{if(!document.querySelector('#dropzone'))document.querySelector('[data-view="data"]')?.click();});await render();
 const undoOk=await p.evaluate(()=>!!document.querySelector('#inboxBanner [data-inbox-open="result"]'));
 check('3. 引き継いだ後も、しばらく「反映前に戻す」が使える',()=>assert.ok(undoOk));
 check('3. 旧版の確認メモも解決のまま',()=>kept3.forEach(id=>assert.strictEqual(st.decisions[id]?.status,'resolved')));

 // 4. BS の候補の科目・月の金額を変える → その候補は再確認。仕訳帳だけの候補は完了のまま
 const target=await p.evaluate(id=>{const f=window.LedgerApp.getResult().findings.find(f=>f.id===id);return {account:f?.account,months:f?.months};},B[0]);
 before=await evidenceOfComplete();
 const month=(target.months||[])[0]||'2026-01',col=3+Number(month.slice(5,7));
 await drop([csv('bs-party-2026_修正.csv',bump(BS,target.account,col,1))]);
 await apply();
 st=await state();invariants('4. BSを変更',before,st);
 check('4. 金額を変えたBSの科目・月の候補は再確認',()=>assert.notStrictEqual(st.stored[B[0]],'complete'),{target,stage:st.stored[B[0]]});
 check('4. 仕訳帳だけを根拠にする3件は完了のまま',()=>C.forEach(id=>assert.strictEqual(st.stored[id],'complete')),C.map(id=>st.stored[id]));

 // 4b. 当期の仕訳帳を1件だけ直して入れ直す：内容が同じ候補でもIDが変わる → 記録を新しいIDへ付け替える
 await complete('',12,'仕訳と証憑で一致');
 const asked=await p.evaluate(()=>{const R=window.ReviewResponseWorkflow,s=window.LedgerApp.getSession(),r=window.LedgerApp.getResult(),plan=R.build(s,r);
  const t=plan.tasks.find(t=>t.kind==='finding'&&!s.responseWorkflow.tasks[t.id]);R.resolveShort(s,r,t.id,'ask',{answer:'架空：請求書の写しを依頼中',owner:'架空 担当',dueDate:'2026-12-10'});window.ReviewAppBridge.save();return {id:t.id,stage:s.responseWorkflow.tasks[t.id].stage};});
 await render();
 const idsBefore=await p.evaluate(()=>window.LedgerApp.getResult().findings.map(f=>f.id));
 before=await evidenceOfComplete();
 const askedEv=await p.evaluate(id=>{const r=window.LedgerApp.getResult(),s=window.LedgerApp.getSession();return window.ReviewScopedReview.evidence(r.findings.find(f=>f.id===id),r,s);},asked.id);
 shown=await drop([csv('journal-2026_修正.csv',changedJournal(J26,5000,5))]);
 shown=await apply();
 st=await state();invariants('4b. 仕訳帳を1件直して入れ直す',before,st);
 const idsAfter=await p.evaluate(()=>window.LedgerApp.getResult().findings.map(f=>f.id));
 const changedIds=idsBefore.filter(id=>!idsAfter.includes(id)).length;
 const mv=new Map(st.moves);
 const movedComplete=[...mv].filter(([a,b])=>before[a]&&st.stored[b]==='complete');
 check('4b. 仕訳帳を直すと、候補のIDの多くが変わる（テストの前提）',()=>assert.ok(changedIds>idsBefore.length/2),{changedIds,total:idsBefore.length});
 check('4b. 完了の記録は、新しいIDへ完了のまま付け替わる（指紋が同じもの）',()=>{assert.ok(movedComplete.length>0);movedComplete.forEach(([a,b])=>assert.strictEqual(st.ev[b],before[a]));},{moved:mv.size,movedComplete:movedComplete.length,complete:Object.keys(before).length});
 check('4b. 旧IDの記録は残らない（付け替え済み）',()=>movedComplete.forEach(([a])=>assert.ok(!(a in st.stored))));
 check('4b. 付け替えた記録の履歴に旧IDが残る',()=>movedComplete.forEach(([a,b])=>{assert.strictEqual(st.history[b].event,'saved');assert.ok(st.history[b].summary.includes(a));}));
 const askedNew=mv.get(asked.id);
 const askedAfter=askedNew?await p.evaluate(id=>{const r=window.LedgerApp.getResult(),s=window.LedgerApp.getSession();return {stage:s.responseWorkflow.tasks[id]?.stage,owner:s.responseWorkflow.tasks[id]?.owner,ev:window.ReviewScopedReview.evidence(r.findings.find(f=>f.id===id),r,s),snapId:s.responseWorkflow.tasks[id]?.findingSnapshot?.id};},askedNew):null;
 check('4b. 作業途中（確認依頼中）の記録も、段階・担当を保ったまま新しいIDへ付け替わる',()=>{assert.ok(askedAfter);assert.strictEqual(askedAfter.stage,asked.stage);assert.strictEqual(askedAfter.owner,'架空 担当');assert.strictEqual(askedAfter.ev,askedEv);assert.strictEqual(askedAfter.snapId,askedNew);},{asked,askedNew,askedAfter});
 check('4b. 受信トレイの結果の件数は、付け替えをたどって数える',()=>assert.match(shown.res,new RegExp(`対応記録 ${movedComplete.length+[...Object.keys(before)].filter(id=>st.stored[id]==='complete').length}件は、完了のまま引き継ぎました`)),shown.res.slice(0,500));

 // 4c. 内容が変わってIDも変わった候補には、科目・月・種類が同じ前回の記録を「前回の判断（参考）」として出す（表示だけ）
 //     架空データでは内容が同じ候補はほぼ付け替えで引き継がれるため、今回の集計結果から、1つの候補のIDと金額だけを変えた結果を作って確かめる
 await complete('',60,'前回の確認');await render();
 const prev=await p.evaluate(()=>{const S=window.ReviewScopedReview,U=window.ReviewResponseUI,s=window.LedgerApp.getSession(),r=window.LedgerApp.getResult(),counts=new Map();
  for(const f of r.findings){const k=S.issueKey(f);counts.set(k,(counts.get(k)||0)+1);}
  const f=r.findings.find(f=>s.responseWorkflow.tasks[f.id]?.stage==='complete'&&counts.get(S.issueKey(f))===1&&f.account);
  if(!f)return {found:false};
  const before=JSON.stringify(s.responseWorkflow.tasks[f.id]);
  const nf={...f,id:f.id+'-new',amount:(f.amount||0)+12345};
  const fake={...r,findings:r.findings.map(x=>x.id===f.id?nf:x)};
  const x=S.previousFor(s,fake,nf.id),html=U.detail(s,fake,nf.id,{compact:true});
  // 鍵が同じ候補が2つあるときは出さない
  const twin={...fake,findings:fake.findings.concat([{...nf,id:f.id+'-twin'}])};
  return {found:true,old:f.id,match:x?.id,html:html.includes('前回の判断（参考）')&&html.includes('data-v44-previous'),amounts:html.includes((f.amount||0).toLocaleString('ja-JP')+'円')&&html.includes(((f.amount||0)+12345).toLocaleString('ja-JP')+'円'),created:!!s.responseWorkflow.tasks[nf.id],same:JSON.stringify(s.responseWorkflow.tasks[f.id])===before,twin:!!S.previousFor(s,twin,nf.id),selfHasRecord:!!S.previousFor(s,r,f.id)};});
 check('4c. 鍵が1つに決まる完了済みの候補がある（テストの前提）',()=>assert.ok(prev.found),prev);
 check('4c. IDと金額が変わった候補に、前回の記録が対応づく',()=>assert.strictEqual(prev.match,prev.old),prev);
 check('4c. 対応の詳細に「前回の判断（参考）」と、前回・今回の金額が出る',()=>{assert.ok(prev.html);assert.ok(prev.amounts);},prev);
 check('4c. 参考を出すだけで、記録を作らない・前回の記録を書き換えない',()=>{assert.strictEqual(prev.created,false);assert.ok(prev.same);},prev);
 check('4c. 同じ鍵の候補が複数あるとき・記録がすでにあるときは出さない',()=>{assert.strictEqual(prev.twin,false);assert.strictEqual(prev.selfHasRecord,false);},prev);

 // 5. 前期の仕訳帳を外す（参照に載らない前期の検索に頼る候補）
 before=await evidenceOfComplete();
 await removePrior('前期の仕訳帳を削除');
 st=await state();invariants('5. 前期の仕訳帳を外す',before,st);
 await drop([csv('journal-2025.csv',J25)]);await apply();

 // 5b. 前期の仕訳帳の一部を外す：候補は同じでも、画面に出る照合の詳細・変動の説明が変わる記録は引き継がない
 await complete('',40,'過去の仕訳と照合して一致');await render();
 const shownText=()=>p.evaluate(()=>{const R=window.ReviewResponseWorkflow,H=window.ReviewEngine.History,V=window.ReviewVariance,s=window.LedgerApp.getSession(),r=window.LedgerApp.getResult(),plan=R.build(s,r),byId=new Map(r.findings.map(f=>[f.id,f])),m={};for(const t of plan.tasks)if(byId.has(t.id)){const f=byId.get(t.id);m[t.id]=String(H.contextText(H.contextFor(r.history,f))||'')+'\n'+String(V.findingText(f,s,r)||'');}return m;});
 const textBefore=await shownText();before=await evidenceOfComplete();
 await mutate(()=>{const s=window.LedgerApp.getSession();s.datasets.prior=s.datasets.prior.slice(0,-30);window.ReviewResponseWorkflow.invalidate(s,'前期の仕訳帳の一部を外す');window.ReviewAppBridge.recompute();});
 st=await state();invariants('5b. 前期の仕訳帳の一部を外す',before,st);
 const textAfter=await shownText();
 const changedText=Object.keys(before).filter(id=>textAfter[id]!==undefined&&textAfter[id]!==textBefore[id]);
 check('5b. 照合の詳細・変動の説明が変わった完了記録は、再確認',()=>{assert.ok(changedText.length>0,'変わった記録がない（テストの前提）');changedText.forEach(id=>assert.notStrictEqual(st.stored[id],'complete'));},{changed:changedText.length,complete:Object.keys(before).length});
 await removePrior('前期を入れ直す');await drop([csv('journal-2025.csv',J25)]);await apply();

 // 5c. アプリが採用していない集計結果では引き継がない。無効化の後に会社を開き直したら（集計前でも）引き継がない
 await complete('current|',2,'請求書で一致');await render();
 const foreign=await p.evaluate(()=>{const R=window.ReviewResponseWorkflow,S=window.ReviewScopedReview,s=window.LedgerApp.getSession(),r=window.LedgerApp.getResult();
  const ids=Object.entries(s.responseWorkflow.tasks).filter(([,x])=>x.stage==='complete').map(([id])=>id);
  R.invalidate(s,'別の結果の確認');const n=S.settle(s,{...r,findings:r.findings.slice()});
  return {ids,n,after:ids.map(id=>s.responseWorkflow.tasks[id].stage)};});
 check('5c. 採用していない集計結果を渡しても引き継がない',()=>{assert.strictEqual(foreign.n,0);assert.ok(foreign.ids.length>0&&foreign.after.every(x=>x!=='complete'));},foreign);
 await mutate(()=>window.ReviewAppBridge.recompute());
 await complete('current|',2,'請求書で一致（2回目）');await render();
 const sw=await p.evaluate(()=>{const R=window.ReviewResponseWorkflow,E=window.ReviewEngine,W=window.ReviewWorkspace,s=window.LedgerApp.getSession(),ws=window.LedgerApp.getWorkspace(),me=ws.activeId;
  const ids=Object.entries(s.responseWorkflow.tasks).filter(([,x])=>x.stage==='complete').map(([id])=>id);
  R.invalidate(s,'会社の切替の確認');let other=ws.companies.find(c=>c.id!==me);if(!other){const o=E.newSession();Object.assign(o.project,{name:'別会社（架空）',type:'individual',start:'2026-01',end:'2026-09'});other=W.add(ws,{name:'別会社（架空）',entityType:'individual'},o);}
  window.LedgerApp.openCompany(other.id,'data');window.LedgerApp.openCompany(me,'data');return {ids};});
 await idle();await render();st=await state();
 check('5c. 無効化の後に会社を行き来したら、戻っても引き継がない（再確認のまま）',()=>{assert.ok(sw.ids.length>0);sw.ids.forEach(id=>assert.notStrictEqual(st.stored[id],'complete'));},sw.ids.map(id=>st.stored[id]));

 // 5d. 無効化と再集計をくり返して履歴が上限に達しても、根拠が同じなら引き継ぐ
 await complete('current|',1,'通帳で一致');await render();
 const loopId=await p.evaluate(()=>Object.entries(window.LedgerApp.getSession().responseWorkflow.tasks).find(([,x])=>x.stage==='complete')?.[0]);
 for(let i=0;i<25;i++)await mutate(()=>{const s=window.LedgerApp.getSession();window.ReviewResponseWorkflow.invalidate(s,'くり返しの確認');window.ReviewAppBridge.recompute();});
 st=await state();
 const hlen=await p.evaluate(id=>window.LedgerApp.getSession().responseWorkflow.tasks[id].history.length,loopId);
 check('5d. 25回くり返しても完了のまま（履歴は上限内）',()=>{assert.strictEqual(st.stored[loopId],'complete');assert.ok(hlen<=40);},{stage:st.stored[loopId],hlen});

 // 5e. 月次変動の説明（前年同月の比較）が前期の仕訳帳に頼る候補：前期を外して説明が変われば、再確認
 const vids=await p.evaluate(()=>{const R=window.ReviewResponseWorkflow,V=window.ReviewVariance,s=window.LedgerApp.getSession(),r=window.LedgerApp.getResult(),plan=R.build(s,r),done=[];
  for(const t of plan.tasks){const f=r.findings.find(f=>f.id===t.id);if(!f||t.stage==='complete')continue;if(!/前年同月/.test(V.findingText(f,s,r)||''))continue;
   if(!R.assist(s,r,t.id,{model:plan}).choices.find(c=>c.key==='no_change')?.enabled)continue;
   R.resolveShort(s,r,t.id,'no_change',{answer:'架空の確認：前年同月と比べて一致',reference:'架空の前期資料',reviewer:'架空 確認者'});done.push(t.id);if(done.length>=3)break;}
  window.ReviewAppBridge.save();return done;});
 await render();
 const vtext=()=>p.evaluate(ids=>{const r=window.LedgerApp.getResult(),s=window.LedgerApp.getSession(),m={};for(const id of ids){const f=r.findings.find(f=>f.id===id);m[id]=f?String(window.ReviewVariance.findingText(f,s,r)||''):null;}return m;},vids);
 const vBefore=await vtext();before=await evidenceOfComplete();
 await removePrior('前期の仕訳帳を削除（変動の説明）');
 st=await state();invariants('5e. 前期を外す（変動の説明）',before,st);
 const vAfter=await vtext();const vChanged=vids.filter(id=>vAfter[id]!==null&&vAfter[id]!==vBefore[id]);
 check('5e. 前年同月の説明がある変動の候補を完了させ、前期を外すと説明が変わる（テストの前提）',()=>assert.ok(vids.length>0&&vChanged.length>0),{vids:vids.length,vChanged:vChanged.length});
 check('5e. 説明が変わった変動の候補は、再確認',()=>vChanged.forEach(id=>assert.notStrictEqual(st.stored[id],'complete')),vChanged.map(id=>st.stored[id]));
 await drop([csv('journal-2025.csv',J25)]);await apply();

 // 6. 科目の役割の変更（会社の前提）は、候補が同じでも引き継がない
 await complete('current|',2,'契約書で一致');await render();
 before=await evidenceOfComplete();
 await mutate(()=>{const s=window.LedgerApp.getSession(),F=window.ReviewFinancial;const roles=Object.keys(F.roles||{});const key='monthlyBS:現金';const now=s.financial.accountRoles?.[key];window.ReviewResponseWorkflow.invalidate(s,'科目の役割を変更');s.financial.accountRoles={...(s.financial.accountRoles||{}),[key]:roles.find(r=>r!==now)};window.ReviewAppBridge.recompute();});
 st=await state();invariants('6. 科目の役割を変更',before,st);
 check('6. 前提が変わると、すべて再確認',()=>assert.ok(Object.keys(before).length>0&&!Object.values(st.stored).includes('complete')),{n:Object.keys(before).length});

 // 7. 完了の直後に、画面を描かずに資料を変える → 安全側（再確認）で、保存と画面が一致
 const quick=await p.evaluate(()=>{const R=window.ReviewResponseWorkflow,s=window.LedgerApp.getSession(),r=window.LedgerApp.getResult(),plan=R.build(s,r);
  const t=plan.tasks.find(t=>t.kind==='finding'&&t.stage!=='complete'&&R.assist(s,r,t.id,{model:plan}).choices.find(c=>c.key==='no_change')?.enabled);
  R.resolveShort(s,r,t.id,'no_change',{answer:'架空の確認：見積書で一致',reference:'架空の見積書',reviewer:'架空 確認者'});
  R.invalidate(s,'描画前の更新');window.ReviewAppBridge.recompute();return t.id;});
 await idle();await render();st=await state();
 check('7. 描画前に更新した完了は、再確認（安全側）で、保存と画面が一致',()=>{assert.notStrictEqual(st.stored[quick],'complete');assert.notStrictEqual(st.shown[quick],'complete');},{stored:st.stored[quick],shown:st.shown[quick]});

 // 8. 従来の動き（すべて再確認）への切替（受信トレイの画面から）
 await complete('current|',1,'納品書で一致');await render();
 await drop([csv('pl-party-2026_修正2.csv',bump(PL,'売上高',8,2,15))]);
 await p.check('#inboxLegacy');
 const legacyNote=await p.$eval('#inboxDialog',d=>d.textContent);
 if(out){await p.uncheck('#inboxLegacy');await p.$eval('#inboxDialog .inbox-confirm',e=>e.scrollIntoView());await p.screenshot({path:path.join(out,'scoped-inbox.png')});await p.setViewportSize({width:390,height:844});await p.screenshot({path:path.join(out,'scoped-inbox-390.png')});await p.setViewportSize({width:1360,height:940});await p.check('#inboxLegacy');}
 await apply();st=await state();
 check('8. 従来の動きに切り替えると、すべて再確認',()=>assert.ok(!Object.values(st.stored).includes('complete')),Object.values(st.stored));
 check('8. 切替は保存される',()=>assert.strictEqual(st.v44.settings.legacyInvalidate,true));
 check('8. 切り替えると、反映前の説明も従来の文',()=>{assert.match(legacyNote,/1ファイルずつ読み込む場合と同じ動きです/);assert.doesNotMatch(legacyNote,/最大\d+件/);},legacyNote.slice(0,300));

 // 9. 不正な session.v44 は読み込まない。v44 がない（v4.3 の）データは初期値
 const val=await p.evaluate(()=>{const S=window.ReviewScopedReview,out={};
  try{S.validateV44({schema:2});out.schema='通った';}catch(e){out.schema=e.message;}
  try{S.validateV44({schema:1,links:{}});out.extra='通った';}catch(e){out.extra=e.message;}
  out.empty=S.validateV44(undefined);return out;});
 check('9. 不正な形は読み込まない',()=>{assert.match(val.schema,/不正/);assert.match(val.extra,/不正/);assert.deepStrictEqual(val.empty,{schema:1,settings:{legacyInvalidate:false},facts:{}});},val);

 // 10. v4.3 で同じ保存データを開いてもエラーにならない
 await p.evaluate(()=>window.ReviewAppBridge.save());await p.waitForTimeout(800);
 const p43=await ctx.newPage();const e43=[];p43.on('pageerror',e=>e43.push(e.message));
 await p43.goto('file://'+BASE);await p43.waitForFunction(()=>window.LedgerApp&&document.querySelector('[data-view]'),{timeout:30000});await p43.waitForTimeout(1500);
 const v43=await p43.evaluate(()=>({companies:window.LedgerApp.getWorkspace().companies.map(c=>c.name.normalize('NFKC')),text:document.body.innerText.includes('保存データを読めませんでした')}));
 check('10. v4.3 で開いても読める',()=>{assert.ok(v43.companies.some(n=>n.startsWith('S1検証')));assert.strictEqual(v43.text,false);assert.deepStrictEqual(e43,[]);},{v43,e43});

 check('ページのエラーなし',()=>assert.deepStrictEqual(errors,[]),errors);
 await b.close();
 for(const [x,l]of results)console.log(x,l);
 const ng=results.filter(x=>x[0]==='NG').length;console.log(ng?`NG ${ng}件`:`すべてOK（${results.length}件）`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
