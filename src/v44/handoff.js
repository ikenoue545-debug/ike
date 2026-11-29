/* v4.6 U2：記帳レビューの「決算への引継ぎ」を書き出す（決算・申告の全自動化 hojinzei/docs/07 §2.2・Codex 設計会議①#7・8）。
 *
 * 書き出す JSON（schema ike-review-handoff/1）：
 *   company        … 会社名・対象期間（対象期間の最初の月の1日〜最後の月の末日）
 *   final_review   … 最終確認が有効か（アプリ自身の判定 ReviewResponseWorkflow.build の readiness.finalComplete）・確認者・日時
 *   open           … 未完了の対応の件数・チェックシートの未完了の項目数
 *   journal_digest … 当期の仕訳帳の集計（account-month-v2）：科目×月の借方・貸方の合計（仕訳帳 CSV の金額列そのまま）、
 *                    行数、行ごとのハッシュ（日付・借貸・科目・金額・税区分・税額）を並べ替えてつないだもののハッシュ、
 *                    税区分・税額の入った行の数（片方に列がないときに「照合不能」と分かるように）
 * 取引先・摘要・品目・部門・メモは入れない。通信はしない（ファイルを保存するだけ）。
 * 決算側（hojinzei/backend/autopilot/handoff.py）は同じ方法で集計して比べる。正規化の決まりは両方で同じ：
 *   科目名・税区分 … NFKC のあと空白を除く。会社名 … それに加えて「（架空）」を除く
 *   税額 … 空欄・「-」は null、それ以外は整数円（カンマ・円・¥を除く。△・▲・-・かっこは負）
 * 共通のテストベクトル tests/fixtures/handoff/norm_vectors.json を JS と Python の両方のテストで確かめる。
 */
(function(root){
'use strict';
const SCHEMA='ike-review-handoff/1',METHOD='account-month-v2';
const normAccount=s=>String(s||'').normalize('NFKC').replace(/\s+/gu,'');
const normTax=normAccount;
const normCompany=s=>normAccount(s).replace(/[（(]架空[）)]/gu,'');
/** 税額（決算側の parse_amount と同じ）。空欄は null。読めない値は止める */
function taxAmount(v){
 if(v===null||v===undefined)return null;
 if(typeof v==='number'){if(!Number.isSafeInteger(v))throw Error('税額が整数ではない行があります');return v;}
 let t=String(v).normalize('NFKC').trim().replace(/[¥円 ]/gu,'');
 if(['','-','—','―'].includes(t))return null;
 let neg=false;
 if('-−▲△'.includes(t[0])){neg=true;t=t.slice(1);}
 if(t.startsWith('(')&&t.endsWith(')')){neg=true;t=t.slice(1,-1);}
 t=t.replace(/[,，]/gu,'');
 if(!/^\d+$/.test(t))throw Error('税額を読めない行があります（'+v+'）');
 const n=Number(t);if(!Number.isSafeInteger(n))throw Error('税額が大きすぎます');
 return neg?-n:n;
}
const hex=buf=>[...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('');
async function sha256(text){
 if(!root.crypto?.subtle)throw Error('この画面ではハッシュを計算できません（ブラウザの暗号の機能が使えない）');
 return hex(await root.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)));
}
const lastDay=ym=>{const [y,m]=ym.split('-').map(Number);return `${ym}-${String(new Date(Date.UTC(y,m,0)).getUTCDate()).padStart(2,'0')}`;};
const cmp=(a,b)=>a<b?-1:a>b?1:0;

/** 当期の仕訳帳の行から、借方・貸方の行を作る（金額0・科目なしの行は外す。決算側と同じ） */
function lines(rows){
 const out=[];
 for(const r of rows||[]){
  const date=String(r.date||'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(date))continue;
  for(const [side,acc,amt,tax,tamt] of [['debit',r.debit,r.debitAmount,r.debitTax,r.debitTaxAmount],['credit',r.credit,r.creditAmount,r.creditTax,r.creditTaxAmount]]){
   const a=normAccount(acc),n=Number(amt);
   if(!a||!Number.isFinite(n)||n===0)continue;
   if(!Number.isSafeInteger(n))throw Error('金額が整数ではない行があります（'+date+' '+a+'）');
   out.push([date,side,a,n,normTax(tax),taxAmount(tamt)]);
  }
 }
 return out;
}
async function digest(rows){
 const ls=lines(rows),sums=new Map();
 const tax_lines={category:ls.filter(l=>l[4]).length,amount:ls.filter(l=>l[5]!==null).length};
 for(const [date,side,acc,n] of ls){const k=acc+'\u0000'+date.slice(0,7),v=sums.get(k)||[0,0];v[side==='debit'?0:1]+=n;sums.set(k,v);}
 const cells=[...sums.entries()].map(([k,v])=>{const [a,m]=k.split('\u0000');return [a,m,v[0],v[1]];}).sort((x,y)=>cmp(x[0],y[0])||cmp(x[1],y[1]));
 const hs=[];for(const l of ls)hs.push(await sha256(JSON.stringify(l)));hs.sort(cmp);
 return {method:METHOD,rows:ls.length,cells,sha256:await sha256(JSON.stringify(cells)),lines_sha256:await sha256(hs.join('\n')),tax_lines};
}
/** 今の会社・集計結果から引継ぎを作る。集計中・集計結果がないときは作らない（古い判定で書き出さない） */
async function build(){
 const app=root.LedgerApp;if(!app)throw Error('アプリの準備ができていません');
 if(app.isAnalyzing())throw Error('集計中です。集計が終わってから書き出してください');
 const session=app.getSession(),result=app.getResult();
 if(!session||!result)throw Error('資料を読み込んで集計してから書き出してください');
 const W=root.ReviewResponseWorkflow;if(!W?.build)throw Error('レビューの進み具合を確かめられません');
 const plan=W.build(session,result),r=plan.readiness||{},final=session.responseWorkflow?.finalReview||{};
 const p=session.project||{};
 if(!/^\d{4}-\d{2}$/.test(p.start||'')||!/^\d{4}-\d{2}$/.test(p.end||''))throw Error('対象期間が設定されていません');
 const complete=!!r.finalComplete;
 return {schema:SCHEMA,app:'自計化レビュー '+(root.ReviewHandoffVersion||'4.4b'),exported_at:new Date().toISOString(),
  company:{name:String(p.name||''),period_start:p.start+'-01',period_end:lastDay(p.end)},
  final_review:{complete,reviewer:complete?String(final.reviewer||''):'',at:complete?String(final.at||''):'',token:complete?String(plan.finalToken||''):''},
  open:{tasks:Number(plan.summary?.open||0),manual:Number((plan.manualOpen||[]).length)},
  journal_digest:await digest(session.datasets?.current||[])};
}
const fileName=obj=>'決算への引継ぎ_'+(obj.company.name||'会社').replace(/[\\/:*?"<>|]/g,'_')+'_'+obj.company.period_end.slice(0,7)+'.json';
function save(obj){
 const blob=new Blob([JSON.stringify(obj,null,1)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');
 a.href=url;a.download=fileName(obj);
 a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function buttonHTML(readiness){
 const done=!!readiness?.finalComplete;
 return `<div class="review-handoff"><button type="button" class="btn${done?' primary':''}" data-review-handoff="1">決算への引継ぎを書き出す</button>`+
  `<p class="small">${done?'最終確認の記録と、当期の仕訳帳の集計（科目×月の合計と行ごとのハッシュ。取引先・摘要は入れません）を書き出します。決算・申告の全自動化の置き場所に入れてください。':'最終確認がまだです。書き出すと「未完了」として決算側で要確認になります。'}</p></div>`;
}
document.addEventListener('click',async e=>{
 const b=e.target.closest?.('[data-review-handoff]');if(!b)return;
 e.preventDefault();b.disabled=true;
 try{const obj=await build();save(obj);root.ReviewAppBridge?.toast?.(obj.final_review.complete?'決算への引継ぎを書き出しました':'最終確認が未完了のまま、決算への引継ぎを書き出しました');}
 catch(err){root.ReviewAppBridge?.toast?.(String(err.message||err));}
 finally{b.disabled=false;}
});
root.ReviewHandoff=Object.freeze({build,fileName,digest,lines,normAccount,normTax,normCompany,taxAmount,buttonHTML,SCHEMA,METHOD});
})(window);
