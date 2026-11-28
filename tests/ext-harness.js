// 拡張機能のテスト・録画で共通の準備：架空の freee 風ページと、自計化レビューを 127.0.0.1 で配り、拡張機能を読み込んだ Chromium を開く。
// 本番の拡張機能は freee のドメインと file:// だけで動く。テストでは同じコードに 127.0.0.1 を足した写しを使う（本物の freee には接続しない）。
'use strict';
const http=require('http'),fs=require('fs'),os=require('os'),path=require('path');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'/opt/node22/lib/node_modules/playwright');
const {chromePath}=require('./chrome-path');
const ROOT=path.join(__dirname,'..'),FX=path.join(__dirname,'fixtures');
const DIST=process.env.DIST||path.join(ROOT,'dist','自計化レビュー_v4.4b.html');
const CSV={'journal-2026.csv':path.join(FX,'journal-2026.csv'),'bs-party-2026.csv':path.join(FX,'freee/bs-party-2026.csv'),'pl-party-2026.csv':path.join(FX,'freee/pl-party-2026.csv'),
 'invoices.csv':null,'bs-other-2026.csv':null};
function serve(){
 return new Promise(res=>{
  const s=http.createServer((req,rsp)=>{
   const u=decodeURIComponent(new URL(req.url,'http://x').pathname);
   if(u==='/freee/'){rsp.writeHead(200,{'content-type':'text/html; charset=utf-8'});return rsp.end(fs.readFileSync(path.join(FX,'ext/fake-freee.html')));}
   if(u==='/app/'){rsp.writeHead(200,{'content-type':'text/html; charset=utf-8'});return rsp.end(fs.readFileSync(DIST));}
   const m=u.match(/^\/csv\/([\w.-]+)$/);
   if(m&&m[1] in CSV){
    let body;
    if(m[1]==='invoices.csv')body='﻿請求書番号,取引先,金額\nINV-001,架空商事,1000\n';
    else if(m[1]==='bs-other-2026.csv')body=fs.readFileSync(CSV['bs-party-2026.csv'],'utf8').replace('やまだデザイン事務所（架空）','さとう商店（架空）');
    else body=fs.readFileSync(CSV[m[1]]);
    rsp.writeHead(200,{'content-type':'text/csv; charset=utf-8','content-disposition':`attachment; filename="${m[1]}"`});return rsp.end(body);
   }
   rsp.writeHead(404);rsp.end();
  });
  s.listen(0,'127.0.0.1',()=>res(s));
 });
}
function testCopy(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jikeika-ext-'));
 for(const f of fs.readdirSync(path.join(ROOT,'extension')))fs.copyFileSync(path.join(ROOT,'extension',f),path.join(dir,f));
 const m=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
 m.host_permissions.push('http://127.0.0.1/*');
 m.content_scripts[0].matches.push('http://127.0.0.1/freee/*');
 m.content_scripts[1].matches.push('http://127.0.0.1/app/*');
 fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(m,null,1));
 return dir;
}
async function open(opts={}){
 const server=await serve(),port=server.address().port,ext=testCopy(),profile=fs.mkdtempSync(path.join(os.tmpdir(),'jikeika-prof-'));
 const ctx=await chromium.launchPersistentContext(profile,{executablePath:chromePath(),headless:true,acceptDownloads:true,viewport:{width:1280,height:720},
  args:[`--disable-extensions-except=${ext}`,`--load-extension=${ext}`],...opts});
 let [sw]=ctx.serviceWorkers();if(!sw)sw=await ctx.waitForEvent('serviceworker');
 const extId=new URL(sw.url()).host;
 const base=`http://127.0.0.1:${port}`;
 const close=async()=>{await ctx.close();server.close();fs.rmSync(ext,{recursive:true,force:true});fs.rmSync(profile,{recursive:true,force:true});};
 return {ctx,sw,extId,base,close};
}
module.exports={open};
