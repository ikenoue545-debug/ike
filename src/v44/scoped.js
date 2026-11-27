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
 * 候補IDの付け替え（S1 第二段）：仕訳帳を入れ直すと、内容が同じ候補でもIDが変わる（IDに読込の識別子が入るため）。
 * 更新前に記録があった候補が新しい集計で見つからず、内容の指紋が同じ新しい候補が「1対1」で決まり、新しいIDにまだ記録がないときは、
 * 記録を新しいIDへ付け替える（候補の写し findingSnapshot は新しい候補で作り直し、履歴に旧IDを残す）。
 *   - 完了していた記録：上の 3〜5 も満たすときだけ、完了のまま付け替える
 *   - 作業途中の記録：段階を変えずに付け替える（完了扱いにはしない）
 * 1対1に決まらない（同じ指紋の候補が複数など）ときは付け替えず、v4.3 と同じく旧IDの記録は「過去の候補」になる。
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
const fresh=()=>({schema:1,settings:{legacyInvalidate:false},facts:{}});
const TAX_METHODS=['inclusive','exclusive','unknown'];

function validateV44(x){
 if(x===undefined||x===null)return fresh();
 const bad=()=>{throw Error('v4.4 の設定（session.v44）が不正です。');};
 if(!object(x)||x.schema!==1||Object.keys(x).some(k=>!['schema','settings','facts'].includes(k)))bad();
 const out=fresh();
 if(x.settings!==undefined){if(!object(x.settings)||Object.keys(x.settings).some(k=>k!=='legacyInvalidate')||typeof (x.settings.legacyInvalidate??false)!=='boolean')bad();out.settings.legacyInvalidate=!!x.settings.legacyInvalidate;}
 // 会社の確認済みの事実（S2：消費税の経理方式）
 if(x.facts!==undefined){if(!object(x.facts)||Object.keys(x.facts).some(k=>k!=='taxInclusive'))bad();if(x.facts.taxInclusive!==undefined){if(!TAX_METHODS.includes(x.facts.taxInclusive))bad();out.facts.taxInclusive=x.facts.taxInclusive;}}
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
 // ハッシュ（32ビット）は別の内容でも一致しうるため、比較は全文で行う
 return 'premise:'+JSON.stringify([name,p.type,p.start,p.end,p.large,p.variance,f.agingAsOf||'',f.accountRoles||{},session.history||{}]);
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
 // 候補そのもののID（読込の識別子から作られ、入れ直すと変わる）は入れない。対象行の中の id（仕訳番号）は内容なので入れる
 const json=JSON.stringify({...f,id:undefined},(k,v)=>{if(VOLATILE.has(k))return undefined;if(v&&typeof v==='object'){if(seen.has(v))return undefined;seen.add(v);}return v;});
 return 'evidence:'+json+'\u0000'+ctx;   // 全文（ハッシュにしない）
}

const original={build:R.build,invalidate:R.invalidate};
const currentResult=()=>{try{return root.LedgerApp?.getResult?.()||null;}catch(_){return null;}};
const currentSession=()=>{try{return root.LedgerApp?.getSession?.()||null;}catch(_){return null;}};
const analyzing=()=>{try{return !!root.LedgerApp?.isAnalyzing?.();}catch(_){return false;}};
// アプリが今採用している会社と集計結果か（別の会社・別の集計結果では覚えない・判定しない）
const adopted=(session,result)=>!!root.LedgerApp&&currentSession()===session&&currentResult()===result;

const lastSeen=new WeakMap();     // session → {premise, records: Map(id → {evidence, record, decision, complete})}（メモリだけ）
const waiting=new WeakMap();      // session → {items: Map(id → {..., premise, afterInvalidate})}
const staleResults=new WeakSet(); // 無効化した時点までの集計結果（これらでは判定しない。古い結果をメモリに留めない）
const restored=new WeakMap();     // session → 引き継いだ件数（表示用）
const resultTag=new WeakMap();let tagSeq=0;const tagOf=r=>{if(!r||typeof r!=='object')return 0;if(!resultTag.has(r))resultTag.set(r,++tagSeq);return resultTag.get(r);};
let holdSave=false;               // 受信トレイの反映中は自動保存しない（反映の最後にまとめて保存し、取り消しの基準をずらさない）
const moves=new WeakMap();        // session → Map(旧ID → 新ID)（直近の付け替え。受信トレイの件数に使う）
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
 const byId=new Map(result.findings.map(f=>[f.id,f])),records=new Map(),wf=session.responseWorkflow;
 for(const t of plan.tasks){
  if(t.kind!=='finding')continue;
  const f=byId.get(t.id),r=wf?.tasks?.[t.id];if(!f||!r)continue;
  const complete=t.stage==='complete'&&r.stage==='complete';
  records.set(t.id,{evidence:evidence(f,result,session),record:JSON.parse(JSON.stringify(r)),decision:session.decisions?.[t.id]?{...session.decisions[t.id]}:null,complete});
 }
 lastSeen.set(session,{premise:premise(session),records,tag:tagOf(result)});
}

// 新しい集計結果で、待っている記録を完了に戻す・新しいIDへ付け替える
function restore(session,result){
 if(waitingFor&&waitingFor!==currentSession())dropWaiting();
 const w=waiting.get(session);
 if(!w||!result||!Array.isArray(result.findings)||staleResults.has(result)||analyzing()||!adopted(session,result))return 0;
 waiting.delete(session);if(waitingFor===session)waitingFor=null;
 if(legacy(session))return 0;
 const wf=session.responseWorkflow;if(!wf)return 0;
 const now=premise(session),byId=new Map(result.findings.map(f=>[f.id,f])),{token}=R.tokens(session),at=new Date().toISOString(),max=R.MAX_HISTORY||40;
 const untouched=(id,x)=>{const r=wf.tasks?.[id];return !!r&&!!x.afterInvalidate&&JSON.stringify(r.history||[])===x.afterInvalidate;};   // 無効化の後に人が記録を変えていない
 const push=(rec,summary,from,to)=>{rec.history.push({at,actor:'',from,to,event:'saved',summary});if(rec.history.length>max)rec.history=rec.history.slice(-max);};
 // (a) 同じIDのまま：完了していた記録だけを戻す
 const same=[];
 for(const [id,x]of w.items){
  if(!x.complete||x.premise!==now)continue;
  const f=byId.get(id),r=wf.tasks?.[id];if(!f||!r||r.stage==='complete'||!untouched(id,x))continue;
  if(evidence(f,result,session)!==x.evidence)continue;
  same.push([id,x]);
 }
 // (b) IDが変わった：更新前・更新後の「すべての候補」で指紋が1つに決まり、移動先に記録も確認メモもないものだけを付け替える
 const lost=[...w.items].filter(([id,x])=>!byId.has(id)&&x.premise===now&&untouched(id,x));
 const moved=[];
 if(lost.length&&w.oldCounts){
  const newEv=new Map(),newCounts=new Map();
  for(const f of result.findings){const ev=evidence(f,result,session),k=E.hash(ev);newEv.set(f.id,[ev,k]);newCounts.set(k,(newCounts.get(k)||0)+1);}
  const target=new Map();
  for(const [fid,[ev,k]]of newEv){if(newCounts.get(k)!==1||w.oldCounts.get(k)!==1)continue;if(wf.tasks?.[fid]||session.decisions?.[fid]||w.items.has(fid))continue;target.set(ev,fid);}   // 行き先の決定は全文の一致
  let plan0=null;try{plan0=target.size?original.build(session,result):null;}catch(_){plan0=null;}
  const snaps=new Map((plan0?.tasks||[]).filter(t=>t.kind==='finding').map(t=>[t.id,t.record?.findingSnapshot]));
  for(const [oldId,x]of lost){const newId=target.get(x.evidence);if(!newId)continue;const snap=snaps.get(newId);if(!snap||snap.id!==newId)continue;moved.push([oldId,newId,x,snap]);}
 }
 if(!same.length&&!moved.length)return 0;
 const trial={...session,responseWorkflow:{...wf,tasks:{...wf.tasks}},decisions:{...(session.decisions||{})}};
 for(const [id,x]of same){
  const old=x.record,next={...old,reviewToken:token,staleReason:'',history:(wf.tasks[id].history||[]).slice(),updatedAt:at};
  if(old.retest&&old.retest.token===old.reviewToken)next.retest={...old.retest,token};
  push(next,'資料・条件の更新後も、この候補の内容（根拠）と会社の前提が同じため、前回の完了を引き継ぎました。','retest','complete');
  trial.responseWorkflow.tasks[id]=next;if(x.decision)trial.decisions[id]=x.decision;
 }
 for(const [oldId,newId,x,snap]of moved){
  const cur=wf.tasks[oldId],base=x.complete?x.record:cur;
  const next={...base,findingSnapshot:JSON.parse(JSON.stringify(snap)),history:(cur.history||[]).slice(),updatedAt:at};
  if(x.complete){next.reviewToken=token;next.staleReason='';if(base.retest&&base.retest.token===base.reviewToken)next.retest={...base.retest,token};}
  push(next,`資料の再読込で候補のID（旧 ${oldId}）が変わりましたが、内容（根拠）と会社の前提が同じため、この候補に記録を引き継ぎました。`,cur.stage,next.stage);
  delete trial.responseWorkflow.tasks[oldId];trial.responseWorkflow.tasks[newId]=next;
  const d=x.complete?x.decision:session.decisions?.[oldId];if(d){trial.decisions[newId]={...d};}delete trial.decisions[oldId];
 }
 // 戻した状態で v4.3 の build がそのまま「完了」と判定するものだけを確定する（作業途中の付け替えは段階を変えない）
 let plan;try{plan=original.build(trial,result);}catch(_){return 0;}
 const stage=new Map(plan.tasks.map(t=>[t.id,t.stage]));let n=0;const mv=new Map();
 for(const [id]of same){if(stage.get(id)!=='complete')continue;wf.tasks[id]=trial.responseWorkflow.tasks[id];if(trial.decisions[id])session.decisions[id]=trial.decisions[id];n++;}
 for(const [oldId,newId,x]of moved){
  if(x.complete&&stage.get(newId)!=='complete')continue;
  if(!x.complete&&!stage.has(newId))continue;
  wf.tasks[newId]=trial.responseWorkflow.tasks[newId];delete wf.tasks[oldId];
  if(trial.decisions[newId])session.decisions[newId]=trial.decisions[newId];if(session.decisions)delete session.decisions[oldId];
  mv.set(oldId,newId);if(x.complete)n++;
 }
 // 付け替えは「起点のID → 今のID」で積み上げる（受信トレイが反映の前に clearMoves で空にする）。
 // 途中で旧IDが別の記録の行き先に再利用されても、各回の時点の行き先だけを更新する
 const m=moves.get(session)||{current:new Map(),originOf:new Map()};
 for(const [a,b]of mv){const origin=m.originOf.has(a)?m.originOf.get(a):a;m.current.set(origin,b);m.originOf.delete(a);m.originOf.set(b,origin);}
 moves.set(session,m);
 if(n||mv.size){wf.updatedAt=at;restored.set(session,(restored.get(session)||0)+n);if(!holdSave){try{root.setTimeout?.(()=>root.ReviewAppBridge?.save?.(),0);}catch(_){}}}
 return n;
}

R.build=function(session,result){
 hookWorkspace();hookUI();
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
 if(seen)for(const [id,x]of seen.records)if(!items.has(id))items.set(id,{...x,premise:seen.premise});
 const cur=currentResult();if(cur&&typeof cur==='object')staleResults.add(cur);
 // 付け替えの一意性のため、更新前の「すべての候補」の指紋の数を数える（覚えていた集計結果と同じときだけ）
 let oldCounts=prev?.oldCounts||null;
 // 数はハッシュで数える（別の内容が同じハッシュになっても、数が増えて付け替えをしないだけ＝安全側）。記録がなければ数えない
 if(!oldCounts&&seen&&seen.records.size&&cur&&tagOf(cur)===seen.tag&&Array.isArray(cur.findings)){oldCounts=new Map();for(const f of cur.findings){const k=E.hash(evidence(f,cur,session));oldCounts.set(k,(oldCounts.get(k)||0)+1);}}
 if(items.size){
  // 無効化した直後の履歴を控える（v4.3 が古い履歴を切り詰めても、後から人が記録を変えたかを正しく判定する）
  const wf=session.responseWorkflow;for(const [id,x]of items){const r=wf?.tasks?.[id];if(!x.afterInvalidate&&r)x.afterInvalidate=JSON.stringify(r.history||[]);}
  if(waitingFor&&waitingFor!==session)dropWaiting();
  waiting.set(session,{items,oldCounts});waitingFor=session;
 }
 lastSeen.delete(session);
 return out;
};

/* ---------- 前回の判断の参照（S1 第三段・表示だけ） ----------
 * 内容が変わって付け替えできなかった記録（「過去の候補」になった記録）を、科目・月・種類が同じ今回の候補の詳細に「前回の判断（参考）」として出す。
 * 対応は、論点の鍵＝[種類, 科目, 月, 数字を除いたタイトル] が、過去の候補の記録と今回の候補の両方で1つに決まるときだけ。
 * 保存データは変えない（完了にもしない）。今回の資料で確かめて記録するのは人。
 */
const issueKey=x=>JSON.stringify([String(x?.check||''),String(x?.account||'').normalize('NFKC').replace(/\s/g,''),(x?.months||[]).join(','),String(x?.title||'').normalize('NFKC').replace(/[0-9０-９,，.．円¥￥%％+\-−△▲\s]/g,'')]);
function previousFor(session,result,id){
 const wf=session?.responseWorkflow;if(!wf||!result||!Array.isArray(result.findings)||wf.tasks?.[id])return null;
 const f=result.findings.find(x=>x.id===id);if(!f)return null;
 const key=issueKey(f),current=new Set(result.findings.map(x=>x.id));
 if(result.findings.filter(x=>issueKey(x)===key).length!==1)return null;
 const old=Object.entries(wf.tasks||{}).filter(([oid,r])=>!current.has(oid)&&r?.findingSnapshot&&issueKey(r.findingSnapshot)===key);
 if(old.length!==1)return null;
 const [oid,r]=old[0];return {id:oid,record:r,finding:f};
}
const escHTML=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const OUTCOME={no_change:'資料と一致・変更不要',corrected:'修正して再確認'};
function previousHTML(session,result,id){
 const x=previousFor(session,result,id);if(!x)return '';
 const r=x.record,snap=r.findingSnapshot||{},yen=v=>Number.isSafeInteger(v)?v.toLocaleString('ja-JP')+'円':'金額なし',cut=(v,n=300)=>{const t=String(v||'').replace(/\s+/g,' ').trim();return t.length>n?t.slice(0,n)+'…':t;};
 // 自動整理の長い文より、人の判断（【人の判断】以降）を先に見せる。なければ全文の冒頭
 const human=t=>{const v=String(t||''),i=v.indexOf('【人の判断】');return i>=0?v.slice(i+'【人の判断】'.length):v;};
 const rows=[['以前の候補',`${snap.title||x.id}（${yen(snap.amount)} → 今回 ${yen(x.finding.amount)}）`],['前回の段階',(R.stageLabels?.[r.stage]||r.stage||'')+(r.outcome?'／'+(OUTCOME[r.outcome]||r.outcome):'')],['確認者・日時',[r.reviewer,r.updatedAt?String(r.updatedAt).slice(0,16).replace('T',' '):''].filter(Boolean).join('／')],['確認した事実（人の判断）',cut(human(r.facts))],['結論',cut(r.resolution)],['次の対応（前回）',r.stage==='complete'?'':cut(r.nextAction,200)]].filter(([,v])=>v);
 return `<section class="notice small v44-previous" data-v44-previous="${escHTML(x.id)}"><strong>前回の判断（参考）</strong><p>この候補と種類・科目・月が同じ以前の候補に、次の記録があります。内容（金額など）が変わっているため、そのままは引き継いでいません。今回の資料で確かめてから記録してください。</p><dl>${rows.map(([k,v])=>`<dt>${escHTML(k)}</dt><dd>${escHTML(v)}</dd>`).join('')}</dl></section>`;
}
// 対応の詳細（ReviewResponseUI.detail）の先頭に差し込む（後から読み込まれるため、初回の組み立て・無効化のときに包む）
function hookUI(){
 const U=root.ReviewResponseUI;if(!U||U.__v44Hooked||typeof U.detail!=='function')return;
 const detail=U.detail;U.detail=function(session,result,idOrFinding){const html=detail.apply(this,arguments);try{const id=typeof idOrFinding==='object'?idOrFinding?.id:idOrFinding;const prev=previousHTML(session,result,id);return prev?prev+html:html;}catch(_){return html;}};
 try{Object.defineProperty(U,'__v44Hooked',{value:true});}catch(_){}
}

function summary(session){return {legacy:legacy(session),waiting:waiting.get(session)?.items.size||0,restored:restored.get(session)||0,moved:moves.get(session)?.current.size||0};}
function setHoldSave(on){holdSave=!!on;}
// 引継ぎの待ちを捨てる（受信トレイが集計を待ちきれなかったとき。後から引き継いで保存すると「反映前に戻す」の基準がずれるため、再確認のままにする）
function abandon(session){if(waitingFor===session)dropWaiting();else waiting.delete(session);}
function movesOf(session){return new Map(moves.get(session)?.current||[]);}
function clearMoves(session){moves.delete(session);}
function setLegacy(session,on){v44(session).settings.legacyInvalidate=!!on;if(on&&waitingFor===session)dropWaiting();}
// 受信トレイなどから、最新の集計で引継ぎを確定させる（採用中の会社・集計結果でなければ何もしない）
function settle(session,result){return restore(session,result||currentResult());}

root.ReviewScopedReview=Object.freeze({validateV44,premise,evidence,summary,setLegacy,settle,moves:movesOf,clearMoves,setHoldSave,abandon,previousFor,issueKey});
})(typeof window!=='undefined'?window:globalThis);
