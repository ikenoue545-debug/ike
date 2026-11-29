// v4.6 段階1のテスト用：架空の freee の応答（明細・取引・口座・マスタ・自動登録ルール）。形は freee 公開スキーマ（v2020_06_15）に合わせる。
// 本物のデータは含まない。名前はすべて「架空」。
'use strict';
const CID=1;
function build(){
 const walletables=[{id:11,name:'架空銀行 普通',type:'bank_account',bank_id:1},{id:12,name:'架空カード',type:'credit_card',bank_id:2}];
 const txns=[],deals=[];let tid=1,did=1;
 const pair=(wid,wtype,date,amount,desc,acct,tax,partner)=>{
  txns.push({id:tid++,company_id:CID,date,amount,due_amount:0,balance:null,entry_side:'expense',walletable_type:wtype,walletable_id:wid,description:desc,status:2,rule_matched:false});
  deals.push({id:did++,company_id:CID,issue_date:date,due_date:null,amount,due_amount:0,type:'expense',partner_id:partner,partner_code:null,ref_number:null,status:'settled',deal_origin_name:'手動',
   details:[{id:did*10,account_item_id:acct,tax_code:tax,partner_id:partner,item_id:null,section_id:null,tag_ids:[],amount,vat:Math.floor(amount/11),description:'',entry_side:'debit'}],
   payments:[{id:did*10+1,date,from_walletable_type:wtype,from_walletable_id:wid,amount}],receipts:[]});
 };
// 2025-01〜2026-10：毎月の家賃・通信費（銀行）と、2つの店（カード）。銀行の明細は 101 件を超えてページ送りが起きる
 for(let y=2025;y<=2026;y++)for(let m=1;m<=12;m++){
  if(y===2026&&m===11)break;const mm=String(m).padStart(2,'0');
  pair(11,'bank_account',`${y}-${mm}-05`,5500,`ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ`,201,136,301);
  pair(11,'bank_account',`${y}-${mm}-27`,110000,'ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ',202,136,302);
  for(let k=1;k<=3;k++)pair(11,'bank_account',`${y}-${mm}-1${k}`,300+k,`ﾌﾘｺﾐﾃｽｳﾘﾖｳ`,203,136,null);
  pair(12,'credit_card',`${y}-${mm}-15`,1000+m,'ｶｸｳｼｮｳﾃﾝ',204,136,303);
  pair(12,'credit_card',`${y}-${mm}-20`,660+m,'ｶｸｳｺｰﾋｰ',m%3===0?204:205,136,null);   // 会議費と消耗品費に割れている → 「中」
 }
 // 2026-11：未処理の明細
 const open=(wid,wtype,date,amount,desc,side='expense')=>txns.push({id:tid++,company_id:CID,date,amount,due_amount:amount,balance:null,entry_side:side,walletable_type:wtype,walletable_id:wid,description:desc,status:1,rule_matched:false});
 open(11,'bank_account','2026-11-05',5500,'ﾂｳｼﾝﾘﾖｳ ｶｸｳﾂｳｼﾝ');
 open(11,'bank_account','2026-11-27',110000,'ﾔﾁﾝ ｶｸｳﾌﾄﾞｳｻﾝ');
 open(12,'credit_card','2026-11-15',1290,'ｶｸｳｼｮｳﾃﾝ');
 open(11,'bank_account','2026-11-25',250000,'ｷﾕｳﾖ ｶｸｳ');
 open(11,'bank_account','2026-11-20',33000,'ｱﾏｿﾞﾝ ﾃｽﾄ');
 open(12,'credit_card','2026-11-21',680,'ｶｸｳｺｰﾋｰ');
 open(11,'bank_account','2026-11-10',3300,'ｶｸｳﾂｳｼﾝ ｵﾌﾟｼｮﾝ');
 open(11,'bank_account','2026-11-18',44000,'ｶｸｳｾﾐﾅｰ ｻﾝｶﾋ');
 // 売掛金の入金（未決済の売上と消し込む案）と、源泉徴収後らしい入金
 deals.push({id:did++,company_id:CID,issue_date:'2026-10-31',due_date:'2026-11-30',amount:220000,due_amount:220000,type:'income',partner_id:304,partner_code:null,ref_number:'INV-0031',status:'unsettled',deal_origin_name:'手動',
  details:[{id:did*10,account_item_id:206,tax_code:129,partner_id:304,item_id:null,section_id:null,tag_ids:[],amount:220000,vat:20000,description:'',entry_side:'credit'}],payments:[],receipts:[]});
 open(11,'bank_account','2026-11-28',220000,'ﾌﾘｺﾐ ｶｸｳｼﾖｳｼﾞ','income');
 open(11,'bank_account','2026-11-26',89790,'ﾌﾘｺﾐ ｶｸｳﾃﾞｻﾞｲﾝ','income');
 return {
  walletables,txns,deals,
  account_items:[{id:201,name:'通信費',available:true},{id:202,name:'地代家賃',available:true},{id:203,name:'支払手数料',available:true},{id:204,name:'消耗品費',available:true},{id:205,name:'会議費',available:true},{id:206,name:'売上高',available:true}],
  taxes:[{code:136,name:'purchase_with_tax_10',name_ja:'課対仕入10%',available:true},{code:21,name:'non_taxable',name_ja:'対象外',available:true},{code:129,name:'sales_with_tax_10',name_ja:'課税売上10%',available:true}],
  partners:[{id:301,company_id:CID,name:'架空通信株式会社',shortcut1:'ｶｸｳﾂｳｼﾝ',available:true},{id:302,company_id:CID,name:'架空不動産',available:true},{id:303,company_id:CID,name:'架空商店',available:true},{id:304,company_id:CID,name:'架空商事株式会社',available:true}],
  items:[],sections:[{id:401,company_id:CID,name:'架空部門',available:true}],
  user_matchers:[{id:501,description:'ｱﾏｿﾞﾝ',condition:0,entry_side_str:'expense',act:1,account_item_name:'消耗品費',tax_name:'課対仕入10%'}],
 };
}
let DATA=null;
const page=(list,q,max)=>{const limit=Math.min(+(q.get('limit')||20),max),offset=+(q.get('offset')||0);return list.slice(offset,offset+limit);};
/** path（/api/1/… 以降）と URLSearchParams から、応答の JSON を返す。対象外なら null */
function respond(path,q){
 const D=DATA||(DATA=build());
 const known=['/api/1/walletables','/api/1/wallet_txns','/api/1/deals','/api/1/account_items','/api/1/partners','/api/1/items','/api/1/sections','/api/1/user_matchers'].includes(path)||/^\/api\/1\/taxes\/companies\/\d+$/.test(path);
 if(!known)return null;   // ほかの窓口（事業所・仕訳帳・試算表）は呼び出し元に任せる
 if(+q.get('company_id')!==CID)return {status:400,body:{status_code:400,errors:[{type:'status',messages:['事業所IDが違います']}]}};
 const ok=body=>({status:200,body});
 switch(path){
  case '/api/1/walletables':return ok({walletables:D.walletables,meta:{up_to_date:true}});
  case '/api/1/wallet_txns':{
   const t=q.get('walletable_type'),w=+q.get('walletable_id'),s=q.get('start_date'),e=q.get('end_date');
   return ok({wallet_txns:page(D.txns.filter(x=>(!t||x.walletable_type===t&&x.walletable_id===w)&&(!s||x.date>=s)&&(!e||x.date<=e)),q,100)});}
  case '/api/1/deals':{const s=q.get('start_issue_date'),e=q.get('end_issue_date');const l=D.deals.filter(x=>(!s||x.issue_date>=s)&&(!e||x.issue_date<=e));return ok({deals:page(l,q,100),meta:{total_count:l.length}});}
  case '/api/1/account_items':return ok({account_items:D.account_items});
  case '/api/1/partners':return ok({partners:page(D.partners,q,3000)});
  case '/api/1/items':return ok({items:page(D.items,q,3000)});
  case '/api/1/sections':return ok({sections:D.sections});
  case '/api/1/user_matchers':return ok({data:page(D.user_matchers,q,100)});
 }
 const m=path.match(/^\/api\/1\/taxes\/companies\/(\d+)$/);if(m)return +m[1]===CID?ok({taxes:D.taxes}):{status:404,body:{}};
 return null;
}
/** v4.6 段階2のテスト用：書き込み（段階0で確かめた動きをまねる）。create_deal で明細は消込済み・取引ができる／reset で明細は未処理に戻り取引は消える。
 *  状態は respond と同じ DATA に持つ（一覧の読み取りにも反映される）。対象外なら null */
function write(method,path,q,body){
 const D=DATA||(DATA=build());let m;
 const cid=method==='GET'?+q.get('company_id'):body?.company_id;
 if(method==='GET'&&(m=path.match(/^\/api\/1\/wallet_txns\/(\d+)$/))){if(cid!==CID)return {status:400,body:{}};const t=D.txns.find(x=>x.id===+m[1]);return t?{status:200,body:{wallet_txn:t}}:{status:404,body:{}};}
 if(method==='GET'&&(m=path.match(/^\/api\/1\/deals\/(\d+)$/))){if(cid!==CID)return {status:400,body:{}};const d=D.deals.find(x=>x.id===+m[1]);return d?{status:200,body:{deal:d}}:{status:404,body:{}};}
 if(method==='POST'&&(m=path.match(/^\/api\/1\/wallet_txns\/(\d+)\/(create_deal|reset)$/))){
  if(cid!==CID)return {status:400,body:{errors:[{messages:['事業所IDが違います']}]}};
  const t=D.txns.find(x=>x.id===+m[1]);if(!t)return {status:404,body:{}};
  if(m[2]==='reset'){D.deals=D.deals.filter(d=>d.fromTxn!==t.id);t.status=1;t.due_amount=t.amount;return {status:200,body:null};}
  if(t.status!==1)return {status:400,body:{errors:[{messages:['明細は既に消込済みです']}]}};
  const sum=body.deal_lines.reduce((a,l)=>a+l.amount,0);if(sum!==t.amount)return {status:400,body:{errors:[{messages:['金額が明細と一致しません']}]}};
  const id=Math.max(0,...D.deals.map(d=>d.id))+1,l=body.deal_lines[0];
  D.deals.push({id,company_id:CID,issue_date:t.date,amount:t.amount,due_amount:0,type:t.entry_side,partner_id:body.partner_id??null,ref_number:body.ref,status:'settled',deal_origin_name:'自動で経理',fromTxn:t.id,
   details:body.deal_lines.map((x,i)=>({id:id*10+i,account_item_id:x.account_item_id,tax_code:x.tax_code,amount:x.amount,item_id:x.item_id??null,section_id:x.section_id??null,partner_id:body.partner_id??null,entry_side:'debit'})),
   payments:[{id:id*10+9,date:t.date,from_walletable_type:t.walletable_type,from_walletable_id:t.walletable_id,amount:t.amount}],receipts:[]});
  t.status=2;t.due_amount=0;return {status:200,body:{deal_ids:[id]}};
 }
 // v4.6 段階3：証憑（C・B）。receipts は multipart（company_id と receipt のファイル部分だけ見る）、deals は未決済か立替の決済、reconcile で明細と消し込む、DELETE で取引を消す（C の明細は未処理に戻る：段階0）
 if(method==='POST'&&path==='/api/1/receipts'){
  const txt=Buffer.isBuffer(body)?body.toString('latin1'):String(body||'');
  const c=txt.match(/name="company_id"\r\n\r\n(\d+)\r\n/);if(!c||+c[1]!==CID)return {status:400,body:{errors:[{messages:['事業所IDが違います']}]}};
  if(!/name="receipt"; filename=/.test(txt))return {status:400,body:{errors:[{messages:['ファイルがありません']}]}};
  D.receipts=D.receipts||[];const id=7000+D.receipts.length+1,fn=(txt.match(/name="receipt"; filename="([^"]*)"/)||[])[1],desc=Buffer.from((txt.match(/name="description"\r\n\r\n([^\r]*)\r\n/)||[])[1]||'','latin1').toString('utf8');D.receipts.push({id,filename:fn,bytes:txt.length,description:desc});
  return {status:201,body:{receipt:{id,status:'unconfirmed'}}};
 }
 if(method==='GET'&&path==='/api/1/receipts'){if(cid!==CID)return {status:400,body:{}};return {status:200,body:{receipts:(D.receipts||[]).map(r=>({id:r.id,description:r.description||''}))}};}
 if(method==='POST'&&path==='/api/1/deals'){
  if(cid!==CID)return {status:400,body:{errors:[{messages:['事業所IDが違います']}]}};
  const id=Math.max(0,...D.deals.map(d=>d.id))+1,sum=body.details.reduce((a,l)=>a+l.amount,0);
  D.deals.push({id,company_id:CID,issue_date:body.issue_date,amount:sum,due_amount:body.payments?0:sum,type:body.type,partner_id:body.partner_id??null,ref_number:body.ref_number??null,status:body.payments?'settled':'unsettled',deal_origin_name:'手動',
   details:body.details.map((x,i)=>({id:id*10+i,account_item_id:x.account_item_id,tax_code:x.tax_code,amount:x.amount,item_id:x.item_id??null,section_id:x.section_id??null,entry_side:'debit'})),
   payments:(body.payments||[]).map((x,i)=>({id:id*10+5+i,...x})),receipts:(body.receipt_ids||[]).map(r=>({id:r}))});
  return {status:201,body:{deal:D.deals.at(-1)}};
 }
 if(method==='POST'&&(m=path.match(/^\/api\/1\/wallet_txns\/(\d+)\/reconcile$/))){
  if(cid!==CID)return {status:400,body:{}};
  const t=D.txns.find(x=>x.id===+m[1]),d=D.deals.find(x=>x.id===body.deals?.[0]?.deal_id);if(!t||!d)return {status:404,body:{}};
  if(t.status!==1&&d.reconciledTxn!==t.id||d.status==='settled'&&d.reconciledTxn!==t.id)return {status:409,body:{errors:[{messages:['消込処理に失敗しました。 取引は既に決済済みです。']}]}};
  t.status=2;t.due_amount=0;d.status='settled';d.due_amount=0;d.reconciledTxn=t.id;d.payments=[{id:d.id*10+5,date:t.date,from_walletable_type:t.walletable_type,from_walletable_id:t.walletable_id,amount:t.amount}];
  return {status:200,body:{wallet_txn_id:t.id,deal_ids:[d.id],new_deal_id:null}};
 }
 if(method==='DELETE'&&(m=path.match(/^\/api\/1\/deals\/(\d+)$/))){
  if(+q.get('company_id')!==CID)return {status:400,body:{}};
  const d=D.deals.find(x=>x.id===+m[1]);if(!d)return {status:404,body:{}};
  D.deals=D.deals.filter(x=>x!==d);const t=d.reconciledTxn&&D.txns.find(x=>x.id===d.reconciledTxn);if(t){t.status=1;t.due_amount=t.amount;}
  return {status:204,body:null};
 }
 return null;
}
const state=()=>DATA||(DATA=build());
module.exports={respond,write,state,build,CID};
