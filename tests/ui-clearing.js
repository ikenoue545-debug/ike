// v4.4b F06：仮勘定・立替の解消確認の画面での確認（架空データだけを使う）。
//   node tests/ui-clearing.js
// 架空の仕訳帳に立替金の行を足し、取引先別BSに立替金の行（科目合計0円・取引先ごとに±）を足して読み込み、
// 画面側の集計（小さな資料）と Worker の集計（仕訳を25倍にした大きな資料）の両方で、同じ候補が出ることを確かめる。
'use strict';
const path=require('path'),fs=require('fs'),assert=require('assert');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'/opt/node22/lib/node_modules/playwright');
const {chromePath}=require('./chrome-path');
const ROOT=path.join(__dirname,'..'),FX=path.join(__dirname,'fixtures');
const DIST=process.env.DIST||path.join(ROOT,'dist','自計化レビュー_v4.4b.html');
const J26=fs.readFileSync(path.join(FX,'journal-2026.csv'),'utf8'),BS=fs.readFileSync(path.join(FX,'freee/bs-party-2026.csv'),'utf8');
// 仕訳帳：同じ取引先への立替が2回（精算なし）
function journal(k){
 const lines=J26.split(/\r?\n/).filter(Boolean),head=lines[0],cols=head.replace(/^﻿/,'').split(','),idx=cols.findIndex(h=>/伝票番号/.test(h)),out=[head];
 for(let n=0;n<k;n++)for(const l of lines.slice(1)){const c=l.split(',');c[idx]=String(Number(c[idx].replace(/"/g,''))+n*100000);out.push(c.join(','));}
 const row=(date,no,amount)=>{const c=new Array(cols.length).fill('');const at=h=>cols.indexOf(h);c[at('取引日')]=date;c[at('伝票番号')]=String(no);c[at('借方勘定科目')]='立替金';c[at('借方金額')]=String(amount);c[at('借方取引先')]='架空 立替先';c[at('貸方勘定科目')]='普通預金';c[at('貸方金額')]=String(amount);c[at('摘要')]='架空 立替（精算待ち）';return c.join(',');};
 out.push(row('2026/02/10',990001,12000),row('2026/03/10',990002,18000));
 return out.join('\n');
}
// 取引先別BS：立替金は科目合計0円、取引先「架空 立替先」+30,000円・未選択 −30,000円が 2026-03 から動かない
function bs(){
 const lines=BS.split(/\r?\n/),at=lines.findIndex(l=>/^"","現金","",/.test(l));
 const vals=['0','0','0','30000','30000','30000','30000','30000','30000','30000','0','0','0'];   // 期首,1〜12月（10月以降は0：対象期間は9月まで）
 const total=`"","立替金","",${['0','0','0','0','0','0','0','0','0','0','0','0','0'].map(v=>'"'+v+'"').join(',')}`;
 const plus=`"","立替金","架空 立替先",${vals.map(v=>'"'+v+'"').join(',')}`;
 const minus=`"","立替金","未選択",${vals.map(v=>'"'+(v==='0'?'0':'-'+v)+'"').join(',')}`;
 lines.splice(at,0,total,plus,minus);return lines.join('\n');
}
const results=[];
const check=(label,fn,info)=>{try{fn();results.push(['OK',label]);}catch(e){results.push(['NG',label+'：'+String(e.message).split('\n')[0]+(info!==undefined?' ／ '+JSON.stringify(info).slice(0,600):'')]);}};

(async()=>{
 const b=await chromium.launch({executablePath:chromePath()});
 const p=await (await b.newContext({viewport:{width:1360,height:940}})).newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.goto('file://'+DIST);
 await p.waitForFunction(()=>window.LedgerApp&&window.ReviewAppBridge&&!window.ReviewAppBridge.loading()&&window.ReviewInbox&&window.ReviewClearing,{timeout:30000});
 const run=async(name,k)=>{
  await p.evaluate(name=>{const E=window.ReviewEngine,W=window.ReviewWorkspace,s=E.newSession();Object.assign(s.project,{name,type:'corp',start:'2026-01',end:'2026-09'});const ws=window.LedgerApp.getWorkspace();const c=W.add(ws,{name,entityType:'corp',closingMonth:12},s);window.LedgerApp.openCompany(c.id,'data');},name);
  await p.evaluate(fs=>window.ReviewInbox.receive(fs.map(f=>new File([f.text],f.name,{type:'text/csv'}))),[{name:'journal-2026.csv',text:journal(k)},{name:'bs-party-2026.csv',text:bs()}]);
  await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return s&&!s.reading&&s.items.length>=2&&document.querySelector('#inboxDialog[open]');},null,{timeout:60000});
  await p.check('#inboxConfirm');await p.click('#inboxDialog [data-inbox="apply"]');
  await p.waitForFunction(()=>{const s=window.ReviewInbox.state();return !s||!s.busy&&(s.view==='result'||s.error);},null,{timeout:180000});
  await p.waitForFunction(()=>!window.LedgerApp.isAnalyzing(),null,{timeout:180000});
  return p.evaluate(()=>{const r=window.LedgerApp.getResult(),s=window.LedgerApp.getSession();return {rows:s.datasets.current.length,findings:r.findings.filter(f=>{try{return JSON.parse(f.reviewContext||'[]')[0]==='v44-clearing';}catch(_){return false;}}).map(f=>({check:f.check,title:f.title,reason:f.reason,account:f.account,amount:f.amount,rows:f.rows.length,steps:f.steps}))};});
 };
 const small=await run('立替（架空・小）',1);
 check('小さな資料（画面側の集計）：取引先ごとに±が残る立替金の候補',()=>{const f=small.findings.find(f=>/取引先ごとに見ると、動いていない残高/.test(f.title));assert.ok(f);assert.match(f.reason,/架空 立替先 \+30,000円/);assert.match(f.reason,/科目全体では0円ですが/);assert.strictEqual(f.check,'temp');},small);
 check('小さな資料：同じ相手の立替が2回あり精算がない候補（根拠の仕訳2行）',()=>{const f=small.findings.find(f=>/精算の仕訳が足りません/.test(f.title));assert.ok(f);assert.match(f.reason,/2回（合計 \+30,000円、2026-02〜2026-03）/);assert.strictEqual(f.rows,2);},small);
 check('法人なので、役員への立替なら経済的利益を確認する手順がある（給与課税は確定しない）',()=>assert.ok(small.findings[0].steps.some(s=>/経済的利益/.test(s)&&/確定しない/.test(s))),small.findings[0]?.steps);
 const large=await run('立替（架空・大）',25);
 check('大きな資料（5,000行超・Worker の集計）でも同じ候補（見出し・理由・金額・根拠の行数）が出る',()=>{assert.ok(large.rows>5000);const pick=xs=>xs.map(f=>JSON.stringify([f.title,f.reason,f.amount,f.rows,f.check])).sort();assert.deepStrictEqual(pick(large.findings),pick(small.findings));},{rows:large.rows,small:small.findings.map(f=>f.title),large:large.findings.map(f=>f.title)});
 check('ページのエラーなし',()=>assert.deepStrictEqual(errors,[]),errors);
 await b.close();
 for(const [x,l]of results)console.log(x,l);
 const ng=results.filter(x=>x[0]==='NG').length;console.log(ng?`NG ${ng}件`:`すべてOK（${results.length}件）`);process.exit(ng?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
