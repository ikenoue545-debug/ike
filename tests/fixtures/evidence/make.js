// 証憑照合の録画・テスト用の架空の証憑（領収書・請求書）を作る。実在の店・会社ではない。
//   node tests/fixtures/evidence/make.js
// 画像は PNG（tEXt「fake-evidence」に、Claude が読むはずの値を JSON で埋め込む）、請求書は PDF（%FAKE-EVIDENCE の行）。
// 偽の claude コマンド（tools/claude_bridge/tests/fake_claude.py）はその値を返す。最後に python で ZIP にまとめる。
'use strict';
const path=require('path'),fs=require('fs'),zlib=require('zlib'),{execFileSync}=require('child_process');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'/opt/node22/lib/node_modules/playwright');
const OUT=path.join(__dirname,'docs');
const REG='T9000000000001',REG2='T9000000000002',REG3='T9000000000003',REG4='T9000000000004',REG5='T9000000000005',REG6='T9000000000006';
const R=(file,store,date,lines,o={})=>({file,type:'receipt',store,date,lines,...o});
const yen=n=>'¥'+n.toLocaleString('ja-JP');
const DOCS=[
 R('2026-04-03_みどり文具.png','株式会社みどり文具 駅前店','2026-04-03',[['コピー用紙 A4 5冊',2500,10],['ゲルインクペン 3本',800,10]],{reg:REG,pay:'現金',acct:'消耗品費',summary:'コピー用紙・ペン'}),
 R('2026-04-10_喫茶ひかり.png','喫茶ひかり','2026-04-10',[['ブレンドコーヒー 2',1100,10],['サンドイッチ（持帰り）',540,8]],{reg:REG2,pay:'現金',acct:'会議費',summary:'コーヒー・軽食（打合せ）'}),
 R('2026-04-02_さくら交通.png','さくら交通','2026-04-02',[['運賃（空港→本社）',12800,10]],{pay:'クレジット',acct:'旅費交通費',summary:'タクシー運賃'}),
 R('2026-04-12_書店つばさ.png','書店つばさ','2026-04-12',[['月刊 店舗経営 5月号',4400,10]],{reg:REG4,pay:'現金',acct:'新聞図書費',summary:'雑誌'}),
 R('2026-04-18_ホームセンターもり.png','ホームセンターもり','2026-04-18',[['清掃用品',2200,10],['ペットボトル茶 24本',3300,8]],{reg:REG5,pay:'現金',acct:'消耗品費',summary:'清掃用品・飲料'}),
 R('2026-04-22_ネットショップ.png','ネットショップ ほしのや','2026-04-22',[['LEDデスクライト',7700,10]],{reg:REG6,pay:'クレジット',acct:'消耗品費',summary:'デスクライト'}),
 R('かすれたレシート.png','？？？','',[['？？？',0,10]],{blur:true}),
 {file:'請求書_ひかり通信_2026-04.pdf',type:'invoice',store:'ひかり通信株式会社',to:'みらい商店',date:'2026-04-08',lines:[['光回線 4月分',5500,10]],reg:REG3,acct:'通信費',summary:'光回線 4月分'},
 {file:'請求書_料亭あおい_0420.pdf',type:'invoice',store:'料亭あおい',to:'みらい商店',date:'2026-04-20',lines:[['ご会食 5名様',50000,10]],reg:'T9000000000007',acct:'接待交際費',summary:'会食 5名'},
 {file:'請求書_デザイン室こだま.pdf',type:'invoice',store:'デザイン室こだま',to:'みらい商店',date:'2026-04-30',lines:[['チラシデザイン・制作',80000,10]],reg:'T9000000000008',acct:'広告宣伝費',summary:'チラシデザイン・制作'},
];
// 税込の合計と、税率ごとの合計。請求書は税抜＋消費税で書く
const total=d=>d.type==='invoice'?Math.round(d.lines.reduce((s,l)=>s+l[1],0)*1.1):d.lines.reduce((s,l)=>s+l[1],0);
function facts(d){
 if(d.blur)return {kind:'unreadable',date:null,total:null,counterparty:null,registration_no:null,tax_lines:[],items_summary:null,payment_method:null,suggested_account:null,confidence:'low',notes:'印字がかすれていて金額・日付が読めません'};
 const byRate={};for(const [,a,r] of d.lines)byRate[r]=(byRate[r]||0)+(d.type==='invoice'?Math.round(a*1.1):a);
 return {kind:d.type,date:d.date,total:total(d),counterparty:d.store,registration_no:d.reg||null,tax_lines:Object.entries(byRate).map(([r,a])=>({rate:+r,amount:a})),
  items_summary:d.summary,payment_method:d.pay||'振込',suggested_account:d.acct,confidence:'high',notes:''};
}
const wa=d=>d?`${d.slice(0,4)}年${+d.slice(5,7)}月${+d.slice(8,10)}日`:'';
function receiptHTML(d){
 const t=total(d),r8=d.lines.filter(l=>l[2]===8).reduce((s,l)=>s+l[1],0),r10=t-r8;
 return `<div class="r ${d.blur?'blur':''}"><h1>${d.store}</h1><p class="c">領 収 書</p><p class="c small">${wa(d.date)} 14:${String(d.file.length%60).padStart(2,'0')}</p><hr>
 ${d.lines.map(([n,a,r])=>`<div class="l"><span>${n}${r===8?' ※':''}</span><span>${yen(a)}</span></div>`).join('')}<hr>
 <div class="l big"><span>合計</span><span>${yen(t)}</span></div>
 ${r10?`<div class="l small"><span>（10%対象</span><span>${yen(r10)}）</span></div>`:''}${r8?`<div class="l small"><span>（8%対象</span><span>${yen(r8)}）</span></div><p class="small">※は軽減税率対象</p>`:''}
 <div class="l small"><span>お支払</span><span>${d.pay||''}</span></div><hr>${d.reg?`<p class="small">登録番号 ${d.reg}</p>`:''}<p class="c small">架空の証憑（テスト用）</p></div>`;
}
function invoiceHTML(d){
 const sub=d.lines.reduce((s,l)=>s+l[1],0),tax=Math.round(sub*0.1);
 return `<div class="inv"><h1>請 求 書</h1><div class="top"><div><p class="to">${d.to} 御中</p><p>下記のとおりご請求申し上げます。</p><p class="amt">ご請求金額　${yen(sub+tax)}（税込）</p></div>
 <div class="from"><p>請求日 ${wa(d.date)}</p><b>${d.store}</b><p>登録番号 ${d.reg}</p></div></div>
 <table><tr><th>品目</th><th>金額（税抜）</th></tr>${d.lines.map(([n,a])=>`<tr><td>${n}</td><td>${yen(a)}</td></tr>`).join('')}
 <tr><td>小計（10%対象）</td><td>${yen(sub)}</td></tr><tr><td>消費税（10%）</td><td>${yen(tax)}</td></tr><tr class="t"><td>合計</td><td>${yen(sub+tax)}</td></tr></table><p class="note">架空の請求書（テスト用）。実在の会社ではありません。</p></div>`;
}
const CSS=`body{margin:0;background:#e9e6df;font-family:"Noto Sans CJK JP","Noto Sans JP",sans-serif}
.r{width:300px;margin:16px;padding:22px 20px;background:#fffdf8;font-family:"Noto Sans Mono CJK JP",monospace;color:#222;font-size:13px;box-shadow:0 2px 8px #0002}
.r h1{font-size:16px;text-align:center;margin:0 0 6px}.c{text-align:center}.small{font-size:11px;margin:3px 0}.l{display:flex;justify-content:space-between;margin:3px 0}.big{font-size:17px;font-weight:700}
hr{border:0;border-top:1px dashed #999;margin:8px 0}.blur{filter:blur(2.6px) contrast(.6)}
.inv{width:700px;padding:44px 50px;background:#fff;color:#222;font-size:14px}.inv h1{text-align:center;letter-spacing:.5em;font-size:26px;margin:0 0 30px}
.top{display:flex;justify-content:space-between}.to{font-size:18px;border-bottom:1px solid #222;padding-bottom:4px}.amt{font-size:18px;font-weight:700;border-bottom:2px solid #222;padding:6px 0}
.from{text-align:right}.from b{font-size:16px}table{width:100%;border-collapse:collapse;margin-top:30px}th,td{border:1px solid #888;padding:8px 10px}td:last-child{text-align:right;width:180px}th{background:#eee}
.t td{font-weight:700}.note{font-size:11px;color:#777;margin-top:30px}`;
function pngWithText(buf,key,text){
 const crc=b=>{let c,t=[];for(let n=0;n<256;n++){c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c>>>0;}let x=0xffffffff;for(const v of b)x=t[(x^v)&255]^(x>>>8);return (x^0xffffffff)>>>0;};
 const data=Buffer.concat([Buffer.from(key,'latin1'),Buffer.from([0]),Buffer.from(text,'utf8')]),type=Buffer.from('tEXt');
 const len=Buffer.alloc(4);len.writeUInt32BE(data.length);const c=Buffer.alloc(4);c.writeUInt32BE(crc(Buffer.concat([type,data])));
 return Buffer.concat([buf.subarray(0,33),len,type,data,c,buf.subarray(33)]);
}
(async()=>{
 fs.rmSync(OUT,{recursive:true,force:true});fs.mkdirSync(OUT,{recursive:true});
 const b=await chromium.launch({executablePath:require('../../chrome-path').chromePath()});
 const p=await b.newPage({deviceScaleFactor:2});
 for(const d of DOCS){
  const f=JSON.stringify(facts(d));
  if(d.type==='invoice'){await p.setContent(`<style>${CSS}body{background:#fff}</style>${invoiceHTML(d)}`);const pdf=await p.pdf({format:'A4',printBackground:true});
   fs.writeFileSync(path.join(OUT,d.file),Buffer.concat([pdf,Buffer.from('\n%FAKE-EVIDENCE '+f+'\n','utf8')]));}
  else{await p.setContent(`<style>${CSS}</style>${receiptHTML(d)}`);const png=await p.locator('.r').screenshot();fs.writeFileSync(path.join(OUT,d.file),pngWithText(png,'fake-evidence',f));}
 }
 await b.close();
 const zipPath=path.join(__dirname,'架空_証憑_2026-04.zip');
 execFileSync('python3',['-c',`import zipfile,os,sys
src,dst=sys.argv[1],sys.argv[2]
with zipfile.ZipFile(dst,'w',zipfile.ZIP_DEFLATED) as z:
    for n in sorted(os.listdir(src)):
        z.write(os.path.join(src,n),'みらい商店_2026年4月/'+n)
    z.writestr('みらい商店_2026年4月/メモ.txt','架空データ')`,OUT,zipPath]);
 console.log('wrote',DOCS.length,'docs and',path.relative(process.cwd(),zipPath));
})();
