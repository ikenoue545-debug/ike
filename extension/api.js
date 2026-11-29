/* freee の公式 API から、読み取りだけで資料を取る（tools/freee_fetch/freee_fetch.py と同じ決まり）。
   - freee のデータに対しては GET だけ。POST はトークン発行（/public_api/token）だけ。下の guard で毎回確かめる
   - 通信先は freee の公式ドメイン（api.freee.co.jp・accounts.secure.freee.co.jp）だけ。リダイレクトはたどらない
   - 読み取りの権限（scope=read）だけを求め、書き込みの権限が付いたトークンは保存せずに止める
   - 取った資料はファイルにせず、拡張機能の中で受信トレイ用の形に変換して、レビューへ渡す */
import './convert.js';
const CV=globalThis.JikeikaConvert;
export const API='https://api.freee.co.jp',AUTH='https://accounts.secure.freee.co.jp';
const ALLOWED_GET=[/^\/api\/1\/companies$/,/^\/api\/1\/companies\/\d+$/,/^\/api\/1\/journals$/,/^\/api\/1\/journals\/reports\/\d+\/status$/,/^\/api\/1\/journals\/reports\/\d+\/download$/,/^\/api\/1\/reports\/trial_bs$/,/^\/api\/1\/reports\/trial_pl$/,
 // v4.6 段階1（登録案）：明細・取引・口座・マスタ・自動登録ルールの一覧だけ。個別取得（{id} 付き）は足さない
 /^\/api\/1\/walletables$/,/^\/api\/1\/wallet_txns$/,/^\/api\/1\/deals$/,/^\/api\/1\/account_items$/,/^\/api\/1\/taxes\/companies\/\d+$/,/^\/api\/1\/partners$/,/^\/api\/1\/items$/,/^\/api\/1\/sections$/,/^\/api\/1\/user_matchers$/];
const MIN_INTERVAL=1000,MAX_429=5,MAX_5XX=2;
export class Stop extends Error{}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function get(k,d){const o=await chrome.storage.local.get(k);return o[k]??d;}

export function guard(method,url){
 let u;try{u=new URL(url);}catch{throw new Stop('想定外の通信先のため止めました');}
 if(/[\s#]/.test(url)||u.username||u.password||u.hash)throw new Stop('想定外の通信先のため止めました');
 const api=new URL(API),auth=new URL(AUTH),path=u.pathname.slice(api.pathname.replace(/\/$/,'').length);
 if(method==='GET'&&u.origin===api.origin&&u.pathname.startsWith(api.pathname.replace(/\/$/,''))&&ALLOWED_GET.some(r=>r.test(path)))return;
 if(method==='POST'&&u.origin===auth.origin&&u.pathname===auth.pathname.replace(/\/$/,'')+'/public_api/token'&&!u.search)return;
 throw new Stop('想定外の通信（読み取り以外、または freee 以外）のため止めました');
}
let last=0;export let calls=0;
async function send(method,url,headers,body){
 guard(method,url);
 let t429=0,t5=0;
 for(;;){
  const wait=last+MIN_INTERVAL-Date.now();if(wait>0)await sleep(wait);
  last=Date.now();calls++;
  let r;
  try{r=await fetch(url,{method,headers,body,redirect:'error',credentials:'omit',cache:'no-store'});}
  catch{if(method==='GET'&&t5<MAX_5XX){t5++;await sleep(3000*t5);continue;}throw new Stop('freee に接続できませんでした（ネットワークを確認してください）');}
  if(r.status===429&&t429<MAX_429){t429++;const ra=r.headers.get('Retry-After');await sleep(/^\d+$/.test(ra||'')?Math.min(300,+ra)*1000:Math.min(60,2**t429*2)*1000);continue;}
  if(r.status>=500&&method==='GET'&&t5<MAX_5XX){t5++;await sleep(3000*t5);continue;}   // 読み取りだけなので、少し待ってやり直す
  return r;
 }
}

/* ---------- ログイン（OAuth 2.0・PKCE。ブラウザの拡張機能用の受け取り先） ---------- */
export const redirectUri=()=>chrome.identity.getRedirectURL('freee');
const b64url=buf=>btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const rand=n=>b64url(crypto.getRandomValues(new Uint8Array(n)));
async function tokenRequest(params){
 const r=await send('POST',AUTH+'/public_api/token',{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},new URLSearchParams(params).toString());
 if(r.status!==200)throw new Stop(`トークンを取得できませんでした（HTTP ${r.status}）。ログインし直してください`);
 let tok;try{tok=await r.json();}catch{tok=null;}
 const life=Number(tok?.expires_in??21600);
 if(!tok||typeof tok.access_token!=='string'||typeof tok.refresh_token!=='string'||tok.access_token.length<10||tok.refresh_token.length<10||!(life>=60&&life<=86400))throw new Stop('トークンの応答の形が想定と違うため止めました');
 if(String(tok.scope||'').split(/\s+/).includes('write'))throw new Stop('書き込みの権限が付いたトークンが発行されたため、保存せずに止めました。freee のアプリの権限を「参照」だけにしてください');
 // リフレッシュトークンは1回しか使えないため、受け取ったらすぐ保存する
 await chrome.storage.local.set({apiToken:{access:tok.access_token,refresh:tok.refresh_token,expires_at:Date.now()+Math.max(0,life-120)*1000}});
}
export async function login(){
 const c=await get('apiClient',null);if(!c?.client_id||!c?.client_secret)throw new Stop('先に Client ID と Client Secret を保存してください');
 const state=rand(24),verifier=rand(48),challenge=b64url(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier)));
 const q=new URLSearchParams({response_type:'code',client_id:c.client_id,redirect_uri:redirectUri(),state,prompt:'select_company',scope:'read',code_challenge:challenge,code_challenge_method:'S256'});
 let back;try{back=await chrome.identity.launchWebAuthFlow({url:AUTH+'/public_api/authorize?'+q,interactive:true});}catch{throw new Stop('ログインが完了しませんでした（画面を閉じたか、許可されませんでした）');}
 const u=new URL(back),code=u.searchParams.get('code');
 if(u.searchParams.get('state')!==state||!code)throw new Stop('ログインの応答を確かめられませんでした（state が一致しません）');
 await tokenRequest({grant_type:'authorization_code',client_id:c.client_id,client_secret:c.client_secret,code,redirect_uri:redirectUri(),code_verifier:verifier});
}
// v4.6 段階2：テスト事業所の案づくりだけ、登録画面に貼った開発者ページのトークンで読む（読み取りの許可リストはそのまま）。
// 読み終えたら必ず外す（background の runProposals）。保存キー apiToken には入れない
let tokenOverride=null;
export function useToken(t){tokenOverride=typeof t==='string'&&t?t:null;}
async function token(){
 if(tokenOverride)return tokenOverride;
 const t=await get('apiToken',null);
 if(t?.access&&t.expires_at>Date.now())return t.access;
 const c=await get('apiClient',null);
 if(t?.refresh&&c?.client_id){await tokenRequest({grant_type:'refresh_token',client_id:c.client_id,client_secret:c.client_secret,refresh_token:t.refresh});return (await get('apiToken',null)).access;}
 throw new Stop('ログインしていません');
}
export async function apiGet(path,params,raw){
 const qs=new URLSearchParams(params||{}).toString(),url=API+path+(qs?'?'+qs:'');
 let r;
 for(const attempt of [1,2]){
  r=await send('GET',url,{Authorization:'Bearer '+await token(),Accept:raw?'*/*':'application/json'});
  if(r.status===401&&attempt===1&&!tokenOverride){const t=await get('apiToken',null);if(t)await chrome.storage.local.set({apiToken:{...t,expires_at:0}});continue;}
  break;
 }
 if(r.status===200||r.status===202)return raw?new Uint8Array(await r.arrayBuffer()):r.json();
 if(r.status===403)throw new Stop('freee が拒否しました（HTTP 403）。この事業所での権限が足りないか、呼び出しの上限に達した可能性があります');
 if(r.status===404)throw new Stop('freee に見つかりませんでした（HTTP 404）');
 throw new Stop(`freee の応答がエラーでした（HTTP ${r.status}）`);
}

/* ---------- 取得 ---------- */
const plain=s=>String(s??'').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g,'');
export async function companies(){
 const list=(await apiGet('/api/1/companies')).companies||[];
 return list.map(c=>({id:c.id,name:plain(c.display_name||c.name||'(名前なし)')}));
}
export async function companyDetail(id){
 const d=(await apiGet(`/api/1/companies/${id}`)).company||{};
 if(d.id!==undefined&&d.id!==id)throw new Stop('事業所の応答が、指定した事業所IDと違うため止めました');
 const name=plain(d.display_name||d.name||'').trim();
 if(!name)throw new Stop('事業所名を取得できませんでした（取り違え防止のため、名前のない事業所は取得しません）');
 return {id,name,fiscal_years:d.fiscal_years||[]};
}
/* ---------- v4.6 段階1：登録案のための読み取り（freee には書かない） ----------
   応答の項目名は変えずに返す（文字列だけ制御文字を除く）。形はスキーマ（freee-api-schema v2020_06_15）に合わせる：
   口座は type／自動登録ルールの配列は data／sections・account_items・taxes はページ送りなし */
const cleanValue=v=>typeof v==='string'?plain(v):Array.isArray(v)?v.map(cleanValue):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,cleanValue(x)])):v;
const MAX_PAGES=200,WALLET_TYPES=['bank_account','credit_card','wallet'];
export async function fetchBookkeeping({company,from,to},progress=async()=>{}){
 calls=0;const cid=company?.id;
 if(!Number.isSafeInteger(cid)||!/^\d{4}-\d{2}-\d{2}$/.test(from||'')||!/^\d{4}-\d{2}-\d{2}$/.test(to||'')||from>to)throw new Stop('事業所または取得期間の指定が正しくありません');
 const rows=(resp,key,label)=>{
  if(resp&&resp.company_id!==undefined&&resp.company_id!==cid)throw new Stop(`${label}の応答が、指定した事業所と違うため止めました`);
  const a=resp?.[key];if(!Array.isArray(a))throw new Stop(`${label}の応答の形が想定と違うため止めました`);
  for(const x of a)if(x&&x.company_id!==undefined&&x.company_id!==cid)throw new Stop(`${label}の応答に、指定した事業所と違うものが含まれていたため止めました`);
  return a.map(cleanValue);
 };
 const one=async(label,path,key,params={})=>{await progress(label);return rows(await apiGet(path,{company_id:cid,...params}),key,label);};
 const pages=async(label,path,key,params,limit)=>{
  const all=[];
  for(let i=0;i<MAX_PAGES;i++){
   await progress(`${label}（${i+1}ページ目）`);
   const a=rows(await apiGet(path,{company_id:cid,...params,limit,offset:i*limit}),key,label);all.push(...a);
   if(a.length<limit)return all;
  }
  throw new Stop(`${label}が多すぎるため止めました（${MAX_PAGES*limit}件まで）。期間を短くしてください`);
 };
 const walletables=await one('口座','/api/1/walletables','walletables');
 const walletTxns=[];
 for(const w of walletables){
  if(!WALLET_TYPES.includes(w?.type)||!Number.isSafeInteger(w?.id))throw new Stop('口座の応答の形が想定と違うため止めました');
  walletTxns.push(...await pages(`明細（${w.name||w.id}）`,'/api/1/wallet_txns','wallet_txns',{walletable_type:w.type,walletable_id:w.id,start_date:from,end_date:to},100));
 }
 const deals=await pages('取引','/api/1/deals','deals',{start_issue_date:from,end_issue_date:to},100);
 const accountItems=await one('勘定科目','/api/1/account_items','account_items');
 const taxes=await one('税区分',`/api/1/taxes/companies/${cid}`,'taxes');
 const partners=await pages('取引先','/api/1/partners','partners',{},1000);
 const items=await pages('品目','/api/1/items','items',{},1000);
 const sections=await one('部門','/api/1/sections','sections');
 const userMatchers=await pages('自動登録ルール','/api/1/user_matchers','data',{active:'all'},100);
 return {walletables,walletTxns,deals,accountItems,taxes,partners,items,sections,userMatchers,calls};
}
export function fiscalRange(company,year){
 const fys=[...company.fiscal_years].sort((a,b)=>a.start_date<b.start_date?-1:1);
 if(!fys.length)throw new Stop('事業所の会計年度を取得できませんでした');
 let cand;
 if(!year){const today=new Date().toISOString().slice(0,10);cand=fys.filter(f=>f.start_date<=today&&today<=f.end_date);if(!cand.length)cand=[fys.at(-1)];}
 else{cand=fys.filter(f=>+f.start_date.slice(0,4)===year);if(!cand.length)throw new Stop('指定した会計年度がこの事業所にありません');}
 if(cand.length>1)throw new Stop('指定した年に始まる会計年度が複数あります。このツールでは取得できません（手作業で出力してください）');
 const target=cand[0],months=CV.monthList(target.start_date,target.end_date);
 if(months.length>12||new Set(months.map(m=>m.slice(5))).size!==months.length)throw new Stop('会計年度が12か月を超えるため、このツールでは取得できません（手作業で出力してください）');
 const prior=fys.filter(f=>f.end_date<target.start_date).at(-1)||null;
 return {target,prior,months};
}
async function fetchJournal(cid,fy,progress){
 const req=(await apiGet('/api/1/journals',{company_id:cid,download_type:'generic_v2',encoding:'utf-8',start_date:fy.start_date,end_date:fy.end_date})).journals||{};
 if(req.company_id!==undefined&&req.company_id!==cid)throw new Stop('仕訳帳の応答が、指定した事業所と違うため止めました');
 const rid=parseInt(req.id,10);if(!Number.isSafeInteger(rid))throw new Stop('仕訳帳の応答の形が想定と違います');
 for(let i=0;;i++){
  if(i>=120)throw new Stop('仕訳帳の作成が終わりませんでした（時間切れ）');
  const st=(await apiGet(`/api/1/journals/reports/${rid}/status`,{company_id:cid})).journals||{};
  if(st.company_id!==undefined&&st.company_id!==cid||st.start_date&&st.start_date!==fy.start_date||st.end_date&&st.end_date!==fy.end_date)throw new Stop('仕訳帳の応答の事業所・期間が、指定と違うため止めました');
  if(st.status==='uploaded')break;
  if(st.status==='failed')throw new Stop('freee 側で仕訳帳の作成に失敗しました。やり直してください');
  await progress('仕訳帳の作成を待っています');await sleep(Math.min(10,2+i)*1000);
 }
 return apiGet(`/api/1/journals/reports/${rid}/download`,{company_id:cid},true);
}
function checked(resp,key,want){
 const body=resp?.[key];if(!body||typeof body!=='object')throw new Stop('試算表の応答の形が想定と違うため止めました');
 for(const k of ['company_id','start_month','end_month','breakdown_display_type'])if(k in want&&!(k in body))throw new Stop('試算表の応答に、事業所・月・タグの指定が含まれていないため止めました');
 for(const [k,v] of Object.entries(want))if(k in body&&body[k]!==v)throw new Stop('試算表の応答の事業所・年度・月が、指定と違うため止めました');
 return resp;
}
async function fetchReports(cid,fy,dim,months,progress){
 const year=+fy.start_date.slice(0,4),first=+months[0].slice(5),bs={},pl={};
 const base={company_id:cid,fiscal_year:year,breakdown_display_type:dim};
 for(const m of months){
  const mm=+m.slice(5);await progress(`月次BS・PL（${CV.DIMENSIONS[dim][1]}別）${m}`);
  let q={...base,start_month:first,end_month:mm};bs[m]=checked(await apiGet('/api/1/reports/trial_bs',q),'trial_bs',q);
  q={...base,start_month:mm,end_month:mm};pl[m]=checked(await apiGet('/api/1/reports/trial_pl',q),'trial_pl',q);
 }
 const q={...base,start_month:first,end_month:+months.at(-1).slice(5)};
 return {bs,pl,whole:checked(await apiGet('/api/1/reports/trial_pl',q),'trial_pl',q)};
}
const safeName=s=>(plain(s).replace(/[\\/:*?"<>|]/g,'_').replace(/^[ .]+|[ .]+$/g,'').slice(0,60))||'事業所';
/* 1社・1年度分を取って、受信トレイに渡すファイル（名前と中身）を返す。ファイルには保存しない */
export async function fetchAll({company,year,tags,prior:wantPrior},progress){
 calls=0;
 const {target,prior,months}=fiscalRange(company,year),cid=company.id,name=company.name,safe=safeName(name),fyl=target.start_date.slice(0,4),files=[],summary=[];
 await progress('当期の仕訳帳');
 let [text,n]=CV.journalCSV(name,await fetchJournal(cid,target,progress),target.start_date,target.end_date);
 files.push({name:`${safe}_${cid}_仕訳帳_当期_${fyl}.csv`,text,kind:'journal',label:'仕訳帳（当期）',period:`${target.start_date}〜${target.end_date}`,rows:n});summary.push(`当期の仕訳帳：${n}行`);
 if(prior&&wantPrior!==false){
  await progress('前期の仕訳帳');
  [text,n]=CV.journalCSV(name,await fetchJournal(cid,prior,progress),prior.start_date,prior.end_date);
  files.push({name:`${safe}_${cid}_仕訳帳_前期_${prior.start_date.slice(0,4)}.csv`,text,kind:'journal',label:'仕訳帳（前期）',period:`${prior.start_date}〜${prior.end_date}`,rows:n});summary.push(`前期の仕訳帳：${n}行`);
 }
 for(const t of tags){
  const {bs,pl,whole}=await fetchReports(cid,target,t,months,progress),label=CV.DIMENSIONS[t][2];
  let [s,st]=CV.monthlyBS(name,t,months,bs);
  files.push({name:`${safe}_${cid}_月次BS_${label}_${fyl}.csv`,text:s,kind:'monthlyBS',label:`月次BS（${label}別）`,period:`${months[0]}〜${months.at(-1)}`,rows:st.accounts+st.tag_rows});
  summary.push(`月次BS（${label}）：科目${st.accounts}・内訳${st.tag_rows}行・内訳が科目合計と合わない箇所${st.tag_mismatch}`);
  [s,st]=CV.monthlyPL(name,t,months,pl,whole);
  files.push({name:`${safe}_${cid}_月次PL_${label}_${fyl}.csv`,text:s,kind:'monthlyPL',label:`月次PL（${label}別）`,period:`${months[0]}〜${months.at(-1)}`,rows:st.accounts+st.tag_rows});
  summary.push(`月次PL（${label}）：科目${st.accounts}・内訳${st.tag_rows}行・内訳が科目合計と合わない箇所${st.tag_mismatch}・期間累計と照合できなかった行${st.unchecked}`);
 }
 return {files,summary,months,calls};
}
