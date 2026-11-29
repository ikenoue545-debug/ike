// 拡張機能のテスト・録画で共通の準備：架空の freee 風ページと、自計化レビューを 127.0.0.1 で配り、拡張機能を読み込んだ Chromium を開く。
// 本番の拡張機能は freee のドメインと file:// だけで動く。テストでは同じコードに 127.0.0.1 を足した写しを使う（本物の freee には接続しない）。
'use strict';
const http=require('http'),fs=require('fs'),os=require('os'),path=require('path'),{execFileSync}=require('child_process');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'/opt/node22/lib/node_modules/playwright');
const {chromePath}=require('./chrome-path');
const ROOT=path.join(__dirname,'..'),FX=path.join(__dirname,'fixtures');
const DIST=process.env.DIST||path.join(ROOT,'dist','自計化レビュー_v4.4b.html');
const CSV={'journal-2026.csv':path.join(FX,'journal-2026.csv'),'bs-party-2026.csv':path.join(FX,'freee/bs-party-2026.csv'),'pl-party-2026.csv':path.join(FX,'freee/pl-party-2026.csv'),
 'invoices.csv':null,'bs-other-2026.csv':null};
// 架空の freee API の応答（tools/freee_fetch/tests の fake_api から作る。Python の変換結果も正解として入っている）
let FAKE=null;
function fake(){
 if(!FAKE){const f=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'fake-api-')),'fake.json');execFileSync('python3',['-I',path.join(ROOT,'tools/freee_fetch/tests/dump_fake_api.py'),f]);FAKE=JSON.parse(fs.readFileSync(f,'utf8'));}
 return FAKE;
}
const apiLog=[];
const DEV_TOKEN_PREFIX='dev-test-token-';   // 架空の「開発者ページのトークン」の頭（tests/ui-extension-register.js）
function fakeApi(req,rsp,u,q){
 const j=(o,st=200)=>{rsp.writeHead(st,{'content-type':'application/json'});rsp.end(JSON.stringify(o));};
 apiLog.push(req.method+' '+u+(q.toString()?'?'+q:''));
 // v4.6 段階1：明細・取引・マスタ（架空。tests/fixtures/fake-bookkeeping.js）。Python の架空 API より先に見る
 if(req.method==='GET'&&u.startsWith('/fapi/')){const b=require('./fixtures/fake-bookkeeping').respond(u.replace(/^\/fapi/,''),q);if(b)return j(b.body,b.status);}
 // v4.6 段階2：開発者ページのトークン（架空）でつないだ「開発用テスト事業所」への書き込み（create_deal・reset）と、その確かめの読み取り
 if(u.startsWith('/fapi/')&&String(req.headers.authorization||'').split(' ')[1]?.startsWith(DEV_TOKEN_PREFIX)){
  if(u==='/fapi/api/1/companies/1')return j({company:{id:1,display_name:'開発用テスト事業所',fiscal_years:[{start_date:'2026-01-01',end_date:'2026-12-31'}]}});
  if(req.method==='POST'){const parts=[];req.on('data',c=>parts.push(c));req.on('end',()=>{const raw=Buffer.concat(parts),multi=/multipart\/form-data/.test(req.headers['content-type']||'');const b=require('./fixtures/fake-bookkeeping').write('POST',u.replace(/^\/fapi/,''),q,multi?raw:raw.length?JSON.parse(raw.toString('utf8')):null);if(!b)return j({},404);if(b.body===null){rsp.writeHead(b.status);return rsp.end();}j(b.body,b.status);});return;}
  if(req.method==='DELETE'){const b=require('./fixtures/fake-bookkeeping').write('DELETE',u.replace(/^\/fapi/,''),q,null);if(!b)return j({},404);rsp.writeHead(b.status);return rsp.end();}
  const b=require('./fixtures/fake-bookkeeping').write('GET',u.replace(/^\/fapi/,''),q,null);if(b)return j(b.body,b.status);
 }
 const F=fake();
 if(u==='/fauth/public_api/authorize'){const r=new URL(q.get('redirect_uri'));r.searchParams.set('code','fake-code-'+q.get('code_challenge').slice(0,8));r.searchParams.set('state',q.get('state'));rsp.writeHead(302,{location:r.toString()});return rsp.end();}
 if(u==='/fauth/public_api/token'&&req.method==='POST')return j({access_token:'fake_access_'+'A'.repeat(30),refresh_token:'fake_refresh_'+'B'.repeat(30),expires_in:21600,scope:'read'});
 if(req.method!=='GET')return j({},405);
 if(u==='/fapi/api/1/companies')return j({companies:[{id:1,display_name:F.company.display_name,role:'read_only'}]});
 if(u==='/fapi/api/1/companies/1')return j({company:F.company});
 if(u==='/fapi/api/1/journals')return j({journals:{id:Number(q.get('start_date').slice(0,4)),company_id:1}},202);
 let m=u.match(/^\/fapi\/api\/1\/journals\/reports\/(\d+)\/(status|download)$/);
 if(m){const y=m[1];if(m[2]==='status')return j({journals:{id:+y,company_id:1,status:'uploaded',start_date:y+'-01-01',end_date:y+'-12-31'}});rsp.writeHead(200,{'content-type':'text/csv'});return rsp.end(F.journals[y]);}
 m=u.match(/^\/fapi\/api\/1\/reports\/trial_(bs|pl)$/);
 if(m){const t=q.get('breakdown_display_type'),mm=`2026-${String(q.get('end_month')).padStart(2,'0')}`;
  if(m[1]==='bs')return j(F.bs[t][mm]);
  if(q.get('start_month')===q.get('end_month'))return j(F.pl[t].single[mm]);
  return j(F.pl[t].whole);}
 return j({},404);
}
function serve(){
 return new Promise(res=>{
  const s=http.createServer((req,rsp)=>{
   const full=new URL(req.url,'http://x'),u=decodeURIComponent(full.pathname);
   if(u.startsWith('/fapi/')||u.startsWith('/fauth/'))return fakeApi(req,rsp,u,full.searchParams);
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
function testCopy(port,fast){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jikeika-ext-'));
 for(const f of fs.readdirSync(path.join(ROOT,'extension')))fs.copyFileSync(path.join(ROOT,'extension',f),path.join(dir,f));
 const m=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
 m.host_permissions.push('http://127.0.0.1/*');
 m.content_scripts[0].matches.push('http://127.0.0.1/freee/*');
 m.content_scripts[1].matches.push('http://127.0.0.1/app/*');
 fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(m,null,1));
 // freee の API の代わりに、同じサーバーの架空の API へ向ける（テスト用の写しだけ）
 const api=path.join(dir,'api.js');let src=fs.readFileSync(api,'utf8');
 const before=src;src=src.replace("export const API='https://api.freee.co.jp',AUTH='https://accounts.secure.freee.co.jp';",`export const API='http://127.0.0.1:${port}/fapi',AUTH='http://127.0.0.1:${port}/fauth';`);
 if(src===before)throw Error('api.js の通信先の行が見つかりません');
 if(fast)src=src.replace('MIN_INTERVAL=1000','MIN_INTERVAL=120');   // 録画用に、呼び出しの間隔だけ短くする
 fs.writeFileSync(api,src);
 // v4.6 段階2：書き込み用の通信（write-api.js）も架空の freee へ向ける
 const wapi=path.join(dir,'write-api.js');let w=fs.readFileSync(wapi,'utf8');const wb=w;
 w=w.replace("export const API='https://api.freee.co.jp';",`export const API='http://127.0.0.1:${port}/fapi';`);
 if(w===wb)throw Error('write-api.js の通信先の行が見つかりません');
 if(fast)w=w.replace('MIN_INTERVAL=1000','MIN_INTERVAL=120');
 fs.writeFileSync(wapi,w);
 return dir;
}
async function open(opts={}){
 const server=await serve(),port=server.address().port,ext=testCopy(port,opts.fastApi),profile=fs.mkdtempSync(path.join(os.tmpdir(),'jikeika-prof-'));
 const ctx=await chromium.launchPersistentContext(profile,{executablePath:chromePath(),headless:true,acceptDownloads:true,viewport:{width:1280,height:720},
  args:[`--disable-extensions-except=${ext}`,`--load-extension=${ext}`],...(({fastApi,...o})=>o)(opts)});
 let [sw]=ctx.serviceWorkers();if(!sw)sw=await ctx.waitForEvent('serviceworker');
 const extId=new URL(sw.url()).host;
 const base=`http://127.0.0.1:${port}`;
 const close=async()=>{await ctx.close();server.close();fs.rmSync(ext,{recursive:true,force:true});fs.rmSync(profile,{recursive:true,force:true});};
 return {ctx,sw,extId,base,close};
}
module.exports={open,fake,apiLog};
