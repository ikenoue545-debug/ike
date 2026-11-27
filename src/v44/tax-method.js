/* v4.4b S2（F01 ①(3)）：仕訳帳から消費税の経理方式（税込／税抜）を推定し、会社の設定と比べる。
 * 作成：Codex（OpenAI）。確認・修正：Claude。
 * 根拠の強さ：
 *   1. 方式の列（freee の「消費税経理処理方法」など）の明示値 … high
 *   2. 同じ仕訳の同じ側に、課税の明細と仮払・仮受消費税の明細がある … 税抜（medium）
 * 判定しないこと：課税の明細に仮払・仮受消費税の明細がないことだけで「税込」とはしない。
 *   freee の仕訳帳は、税抜経理でも消費税を「税金額」の列に出し、別の明細にしないことがあるため（誤って税込と判定しないよう、判定保留）。
 * 根拠がない・食い違うときは unknown／mixed で判定保留（pending）にし、理由を返す。空欄は根拠に数えない。
 */
(function(root){
'use strict';

const sides=['debit','credit'];
const labels={inclusive:'税込',exclusive:'税抜'};
const taxAccounts={debit:'仮払消費税',credit:'仮受消費税'};
const clean=value=>String(value??'').normalize('NFKC').trim();

function explicitMethod(value){
 const method=clean(value);
 if(/^(税込|内税)(み|経理|経理方式|方式)?$/.test(method))return 'inclusive';
 if(/^(税抜|外税)(き|経理|経理方式|方式)?$/.test(method))return 'exclusive';
 return null;
}

function example(row,side){
 return {
  date:row.date??'',
  account:row[side]??'',
  tax:row[side+'Tax']??'',
  amount:Number.isFinite(row[side+'Amount'])?row[side+'Amount']:null
 };
}

function infer(rows,options){
 const evidence=new Map();
 const journals=new Map();
 function record(kind,sample){
  if(!evidence.has(kind))evidence.set(kind,{kind,count:0,examples:[]});
  const entry=evidence.get(kind);
  entry.count++;
  if(entry.examples.length<5)entry.examples.push(sample);
 }
 const count=kind=>evidence.get(kind)?.count??0;
 function result(method,confidence,reasons,pendingReason=''){
  return {method,confidence,evidence:[...evidence.values()],reasons,pending:!!pendingReason,pendingReason};
 }

 for(const [index,row] of rows.entries()){
  const values=(row.sourceFields||[])
   .filter(field=>/^(消費税経理処理方法|税込\s*[/・]\s*税抜)$/.test(clean(field.header)))
   .map(field=>field.value);
  if(!values.some(explicitMethod))values.push(options?.methodColumnValues?.[index]);
  for(const value of values){
   const method=explicitMethod(value);
   if(method)record('explicit-'+method,{...example(row,row.debit?'debit':'credit'),tax:clean(value)});
  }

  const id=row.journalId||(row.hasId?row.id:null);
  const source=row.importSource||row.historySource||row.source||'';
  const key=id?JSON.stringify([row.date,source,row.journalIdKind||'legacy',id]):index;
  if(!journals.has(key))journals.set(key,{taxable:[],taxLines:[],ambiguous:false});
  const journal=journals.get(key);
  // v4.3 が「同じ仕訳かどうかあいまい」と印を付けた行は、明細の組み合わせの推定に使わない
  if(row.journalAmbiguous)journal.ambiguous=true;
  for(const side of sides){
   const sample=example(row,side);
   const account=clean(sample.account);
   if(!account)continue;
   if(/^仮[払受]消費税(?:等)?$/.test(account)){
    if(sample.amount!==0)journal.taxLines.push({side,sample,account});
    continue;
   }
   if(sample.amount===null||sample.amount===0)continue;
   const tax=clean(sample.tax);
   if(/^(対象外|非課税|不課税)/.test(tax))record('non-taxable',sample);
   else if(/^(課税売上|課対仕入|課税仕入|共対仕入)/.test(tax)){
    // 税額の列（借方税金額など）に値がある：方式の決め手にはしない（税込・税抜のどちらでも出るため）。根拠として示し、「明細がない」側にも数えない
    const column=(row.sourceFields||[]).some(f=>new RegExp('^'+(side==='debit'?'借方':'貸方')+'税(金)?額$').test(clean(f.header))&&clean(f.value)!==''&&Number(clean(f.value).replace(/[,円]/g,''))!==0);
    journal.taxable.push({side,sample,column});
    if(column)record('tax-amount-column',sample);
   }
  }
 }

 for(const {taxable,taxLines,ambiguous} of journals.values()){
  if(ambiguous){for(const line of taxLines)record('ambiguous-journal',line.sample);for(const entry of taxable)if(!taxLines.length)continue;else record('ambiguous-journal',entry.sample);if(taxLines.length)continue;}
  const paired=taxLines.filter(line=>line.sample.amount!==null
   &&[taxAccounts[line.side],taxAccounts[line.side]+'等'].includes(line.account)
   &&taxable.some(entry=>entry.side===line.side));
  for(const line of taxLines){
   record(paired.includes(line)?'paired-tax-line':'unpaired-tax-line',line.sample);
  }
  for(const entry of taxable){
   if(taxLines.length===0){if(!entry.column)record('taxable-without-tax-line',entry.sample);}
   else if(!paired.some(line=>line.side===entry.side))record('taxable-with-unmatched-tax-line',entry.sample);
  }
 }

 const explicitInclusive=count('explicit-inclusive');
 const explicitExclusive=count('explicit-exclusive');
 const paired=count('paired-tax-line');
 const withoutTaxLine=count('taxable-without-tax-line');
 const unmatched=count('unpaired-tax-line')||count('taxable-with-unmatched-tax-line')||count('ambiguous-journal');
 if(explicitInclusive&&explicitExclusive){
  const reason='方式列に税込と税抜の両方が記載されています。';
  return result('mixed','low',[reason],reason);
 }
 if(explicitInclusive&&paired){
  const reason='方式列は税込ですが、課税明細と同じ仕訳に仮払・仮受消費税の明細があります。';
  return result('mixed','low',[reason],reason);
 }
 if(explicitInclusive||explicitExclusive){
  const method=explicitInclusive?'inclusive':'exclusive';
  return result(method,'high',[`方式列に${labels[method]}を示す値があります。`]);
 }
 if(paired&&withoutTaxLine){
  const reason='課税明細のある仕訳に、仮払・仮受消費税の明細を伴うものと伴わないものがあります。';
  return result('mixed','low',[reason],reason);
 }
 if(unmatched){
  const reason='仮払・仮受消費税の明細と課税明細の対応を確認できない仕訳があります'+(count('ambiguous-journal')?'（同じ仕訳かどうかあいまいな行を含む）':'')+'。';
  return result('unknown','low',[reason],reason);
 }
 if(paired)return result('exclusive','medium',['同じ仕訳の同じ借方または貸方に、課税明細と仮払・仮受消費税の明細があります。'+(count('tax-amount-column')?'税額の列だけで方式を判定できない明細もあります。':'')]);
 if(withoutTaxLine){
  // 明細がないことだけでは税込と言えない（freee の仕訳帳は税抜でも税額を列に出すことがある）
  const reason='課税の明細はありますが、方式の列も仮払・仮受消費税の明細もないため、方式は判定しません'+(count('tax-amount-column')?'（税額の列はありますが、税込・税抜のどちらでも出るため決め手になりません）':'')+'。会社の設定（消費税の経理方式）で確認してください。';
  return result('unknown','low',[reason],reason);
 }
 if(count('tax-amount-column')){
  const reason='課税の明細はありますが、方式の列も仮払・仮受消費税の明細もないため、方式は判定しません（税額の列はありますが、税込・税抜のどちらでも出るため決め手になりません）。会社の設定（消費税の経理方式）で確認してください。';
  return result('unknown','low',[reason],reason);
 }
 const reason='方式列に有効な値がなく、方式の推定に使える課税明細もありません。';
 return result('unknown','low',[reason],reason);
}

function compare(inferred,setting){
 if(!inferred||inferred.pending||!Object.hasOwn(labels,inferred.method)){
  return {status:'pending',message:inferred?.pendingReason||'仕訳から経理方式を確認できません。'};
 }
 if(!Object.hasOwn(labels,setting)){
  return {status:'pending',message:'会社の消費税経理方式が未設定です。'};
 }
 const method=labels[inferred.method];
 if(inferred.method===setting){
  return {status:'agree',message:`仕訳から推定した方式は会社設定と一致します（${method}）。`};
 }
 return {status:'difference',message:`仕訳から推定した方式は${method}、会社設定は${labels[setting]}です。`};
}

root.ReviewTaxMethod={infer,compare,VERSION:1};
if(typeof module!=='undefined')module.exports=root.ReviewTaxMethod;
})(typeof window!=='undefined'?window:globalThis);
