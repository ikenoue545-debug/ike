/* v4.4b S1（F00の第一段）：資料・条件を更新しても、候補の内容が同じ完了記録は完了のまま引き継ぐ。
 *
 * v4.3 は、資料・条件が1つでも変わると、すべての完了記録を「再確認」に戻す（ReviewResponseWorkflow.invalidate）。
 * v4.4b はその動きをそのまま使い、そのうえで、次の条件をすべて満たす記録だけを、更新後の集計が終わった時点で完了に戻す。
 *
 *   1. 更新の直前に、画面の組み立て（build）で「完了」と表示されていた（v4.3 の完了条件を満たしていた）
 *   2. 更新後の新しい集計結果に同じIDの候補があり、その内容の指紋（根拠の指紋）が更新前と同じ。
 *      指紋＝候補そのもの（種類・科目・月・金額・理由・対象行など。ファイル名・行番号・取込IDは除く）
 *            ＋画面に出る「過去の仕訳との照合（詳細）」の文（result.history から別に作られる）
 *            ＋画面に出る「月次変動の説明」の文（ReviewVariance が集計結果から別に作る）
 *   3. 会社の前提（会社名・区分・対象期間・重要性・期日一覧の基準日・科目の役割・過去資料の扱い）が更新前と同じ
 *   4. 無効化の後に、人がその記録を変えていない
 *   5. 戻した状態で、v4.3 の build がそのまま「完了」と判定する（候補の数値照合の条件なども含め、v4.3 の判定を変えない）
 *   6. アプリが今採用している会社と集計結果で判定する。会社を開き直したら（同じ会社でも）待ちは捨てる
 *
 * 判定できないとき（集計の失敗・ページを閉じた・会社の切替）は「再確認」のまま。誤って完了のまま残る方向には倒れない。
 * 完了に戻すときは保存データに確定する（表示だけの読み替えはしない）ので、保存と画面の段階は一致する。
 * 履歴には「無効化」と「引継ぎ（saved）」の両方を残す。旧版の確認メモ（decisions）も更新前の状態に戻す。
 * 保存データに足すのは session.v44 = {schema:1, settings:{legacyInvalidate}} だけ（v4.3 では無視される）。
 * settings.legacyInvalidate を true にすると、引継ぎをせず v4.3 と同じ動きになる。
 */
(function(root){
'use strict';
const E=root.ReviewEngine,R=root.ReviewResponseWorkflow;
if(!E||!R)throw Error('v4.4 S1: ReviewEngine / ReviewResponseWorkflow が読み込まれていません。');
const object=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
const fresh=()=>({schema:1,settings:{legacyInvalidate:false}});

function validateV44(x){
 if(x===undefined||x===null)return fresh();
 const bad=()=>{throw Error('v4.4 の設定（session.v44）が不正です。');};
 if(!object(x)||x.schema!==1||Object.keys(x).some(k=>!['schema','settings'].includes(k)))bad();
 const out=fresh();
 if(x.settings!==undefined){if(!object(x.settings)||Object.keys(x.settings).some(k=>k!=='legacyInvalidate')||typeof (x.settings.legacyInvalidate??false)!=='boolean')bad();out.settings.legacyInvalidate=!!x.settings.legacyInvalidate;}
 return out;
}
const oldNew=E.newSession,oldValidate=E.validateSession;
E.newSession=function(){const s=oldNew.apply(this,arguments);s.v44=fresh();return s;};
E.validateSession=function(x){const s=oldValidate.apply(this,arguments);s.v44=validateV44(x?.v44);return s;};
function v44(session){if(!object(session.v44))session.v44=fresh();return session.v44;}
const legacy=session=>!!v44(session).settings.legacyInvalidate;

// 会社の前提（網羅性・照合条件・期日一覧の「確認の状態」は入れない。それらは v4.3 の最終確認で止まる）
function premise(session){
 const p=session.project||{},f=session.financial||{};
 const name=String(p.name??'').normalize('NFKC').replace(/\s+/g,' ').trim();
 return 'premise:'+E.hash(JSON.stringify([name,p.type,p.start,p.end,p.large,p.variance,f.agingAsOf||'',f.accountRoles||{},session.history||{}]));
}
// 候補の内容の指紋。読込の識別子・ファイル名・行番号は入れない（同じ内容のCSVを入れ直しても変わらない）
const VOLATILE=new Set(['importSource','historySource','source','sourceName','name','line','sourceLine','row','rowIndex','index','at','importedAt','fingerprint','importErrors']);
function evidence(f,result,session){
 let ctx='';
 // 画面に出る「過去の仕訳との照合（詳細）」は候補とは別に result.history から作られる
 try{const H=E.History;if(H&&result?.history)ctx=String(H.contextText(H.contextFor(result.history,f))||'');}catch(_){ctx='(照合の詳細を作れない)';}
 // 画面に出る「月次変動の説明」も集計結果から別に作られる
 try{const V=root.ReviewVariance;if(V?.findingText)ctx+='\n'+String(V.findingText(f,session,result)||'');}catch(_){ctx+='\n(変動の説明を作れない)';}
 const seen=new WeakSet();
 const json=JSON.stringify(f,(k,v)=>{if(VOLATILE.has(k))return undefined;if(v&&typeof v==='object'){if(seen.has(v))return undefined;seen.add(v);}return v;});
 return 'evidence:'+E.hash(json)+':'+json.length+':'+E.hash(ctx)+':'+ctx.length;
}

const original={build:R.build,invalidate:R.invalidate};
const currentResult=()=>{try{return root.LedgerApp?.getResult?.()||null;}catch(_){return null;}};
const currentSession=()=>{try{return root.LedgerApp?.getSession?.()||null;}catch(_){return null;}};
const analyzing=()=>{try{return !!root.LedgerApp?.isAnalyzing?.();}catch(_){return false;}};
// アプリが今採用している会社と集計結果か（別の会社・別の集計結果では覚えない・判定しない）
const adopted=(session,result)=>!!root.LedgerApp&&currentSession()===session&&currentResult()===result;

const lastSeen=new WeakMap();     // session → {premise, complete: Map(id → {evidence, record, decision})}（メモリだけ）
const waiting=new WeakMap();      // session → {items: Map(id → {..., premise, afterInvalidate})}
const staleResults=new WeakSet(); // 無効化した時点までの集計結果（これらでは判定しない。古い結果をメモリに留めない）
const restored=new WeakMap();     // session → 引き継いだ件数（表示用）
let waitingFor=null;              // 待ちがある会社（1つだけ）

function dropWaiting(){if(waitingFor){waiting.delete(waitingFor);waitingFor=null;}}
// 会社を開く（ReviewWorkspace.activate）たびに待ちを捨てる。集計中に別の会社へ移って戻った場合も、再確認のまま
function hookWorkspace(){
 const W=root.ReviewWorkspace;if(!W||W.__v44Hooked||typeof W.activate!=='function')return;
 const activate=W.activate;W.activate=function(){dropWaiting();return activate.apply(this,arguments);};
 try{Object.defineProperty(W,'__v44Hooked',{value:true});}catch(_){}
}

// 画面の組み立てごとに、「今、完了と表示されている記録」と、その候補の指紋・前提を覚える（保存データは変えない）
function observe(session,result,plan){
 if(!result||!Array.isArray(result.findings)||analyzing()||!adopted(session,result))return;
 const byId=new Map(result.findings.map(f=>[f.id,f])),complete=new Map(),wf=session.responseWorkflow;
 for(const t of plan.tasks){
  if(t.stage!=='complete'||t.kind!=='finding')continue;
  const f=byId.get(t.id),r=wf?.tasks?.[t.id];if(!f||!r||r.stage!=='complete')continue;
  complete.set(t.id,{evidence:evidence(f,result,session),record:JSON.parse(JSON.stringify(r)),decision:session.decisions?.[t.id]?{...session.decisions[t.id]}:null});
 }
 lastSeen.set(session,{premise:premise(session),complete});
}

// 新しい集計結果で、待っている記録を完了に戻せるか確かめて戻す
function restore(session,result){
 if(waitingFor&&waitingFor!==currentSession())dropWaiting();
 const w=waiting.get(session);
 if(!w||!result||!Array.isArray(result.findings)||staleResults.has(result)||analyzing()||!adopted(session,result))return 0;
 waiting.delete(session);if(waitingFor===session)waitingFor=null;
 if(legacy(session))return 0;
 const wf=session.responseWorkflow;if(!wf)return 0;
 const now=premise(session),byId=new Map(result.findings.map(f=>[f.id,f])),{token}=R.tokens(session),at=new Date().toISOString();
 const candidates=[];
 for(const [id,x]of w.items){
  if(x.premise!==now)continue;
  const f=byId.get(id),r=wf.tasks?.[id];if(!f||!r||r.stage==='complete')continue;
  if(!x.afterInvalidate||JSON.stringify(r.history||[])!==x.afterInvalidate)continue;   // 無効化の後に人が記録を変えていない
  if(evidence(f,result,session)!==x.evidence)continue;
  candidates.push([id,x]);
 }
 if(!candidates.length)return 0;
 // 戻した状態で v4.3 の build がそのまま「完了」と判定するものだけを確定する
 const max=R.MAX_HISTORY||40;
 const trial={...session,responseWorkflow:{...wf,tasks:{...wf.tasks}},decisions:{...(session.decisions||{})}};
 for(const [id,x]of candidates){
  const old=x.record,next={...old,reviewToken:token,staleReason:'',history:(wf.tasks[id].history||[]).slice(),updatedAt:at};
  if(old.retest&&old.retest.token===old.reviewToken)next.retest={...old.retest,token};
  next.history.push({at,actor:'',from:'retest',to:'complete',event:'saved',summary:'資料・条件の更新後も、この候補の内容（根拠）と会社の前提が同じため、前回の完了を引き継ぎました。'});
  if(next.history.length>max)next.history=next.history.slice(-max);
  trial.responseWorkflow.tasks[id]=next;
  if(x.decision)trial.decisions[id]=x.decision;
 }
 let plan;try{plan=original.build(trial,result);}catch(_){return 0;}
 const ok=new Set(plan.tasks.filter(t=>t.stage==='complete').map(t=>t.id));let n=0;
 for(const [id]of candidates){
  if(!ok.has(id))continue;
  wf.tasks[id]=trial.responseWorkflow.tasks[id];
  if(trial.decisions[id])session.decisions[id]=trial.decisions[id];
  n++;
 }
 if(n){wf.updatedAt=at;restored.set(session,(restored.get(session)||0)+n);try{root.setTimeout?.(()=>root.ReviewAppBridge?.save?.(),0);}catch(_){}}
 return n;
}

R.build=function(session,result){
 hookWorkspace();
 if(session&&session.responseWorkflow&&result)restore(session,result);
 const plan=original.build.apply(this,arguments);
 if(session&&session.responseWorkflow)observe(session,result,plan);
 return plan;
};

R.invalidate=function(session,reason,stamp){
 hookWorkspace();
 const out=original.invalidate.apply(this,arguments);
 if(!session||legacy(session))return out;
 const seen=lastSeen.get(session),prev=waiting.get(session);
 const items=new Map(prev?prev.items:[]);
 if(seen)for(const [id,x]of seen.complete)if(!items.has(id))items.set(id,{...x,premise:seen.premise});
 const cur=currentResult();if(cur&&typeof cur==='object')staleResults.add(cur);
 if(items.size){
  // 無効化した直後の履歴を控える（v4.3 が古い履歴を切り詰めても、後から人が記録を変えたかを正しく判定する）
  const wf=session.responseWorkflow;for(const [id,x]of items){const r=wf?.tasks?.[id];if(!x.afterInvalidate&&r)x.afterInvalidate=JSON.stringify(r.history||[]);}
  if(waitingFor&&waitingFor!==session)dropWaiting();
  waiting.set(session,{items});waitingFor=session;
 }
 lastSeen.delete(session);
 return out;
};

function summary(session){return {legacy:legacy(session),waiting:waiting.get(session)?.items.size||0,restored:restored.get(session)||0};}
function setLegacy(session,on){v44(session).settings.legacyInvalidate=!!on;if(on&&waitingFor===session)dropWaiting();}
// 受信トレイなどから、最新の集計で引継ぎを確定させる（採用中の会社・集計結果でなければ何もしない）
function settle(session,result){return restore(session,result||currentResult());}

root.ReviewScopedReview=Object.freeze({validateV44,premise,evidence,summary,setLegacy,settle});
})(typeof window!=='undefined'?window:globalThis);
