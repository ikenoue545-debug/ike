/* v4.5（試作）証憑照合の中身：ZIP の読み取りと、証憑（Claude が読んだ事実）と仕訳の突き合わせ。画面は evidence-ui.js。
 *
 * - ZIP はブラウザの中だけで開く（外部のライブラリなし。DecompressionStream の deflate-raw）。暗号化・ZIP64 は断る。
 *   日本語のファイル名は、UTF-8 の印がなければ Shift_JIS（Windows の「送る→圧縮」）として読む。
 * - 突き合わせはアプリの中で行い、Claude には仕訳帳を渡さない。Claude が読んだ値は「読み取り」であって確定ではないので、
 *   判定は「一致」「要確認」「金額違い」「帳簿に見当たらない」と、仕訳の側の「証憑が見当たらない」に分け、断定しない文にする。
 * - 仕訳は「伝票（仕訳番号）」単位にまとめる（複合仕訳・税率ごとの行を1つの取引として見る）。
 */
(function(root,factory){const X=factory();if(typeof module==='object'&&module.exports)module.exports=X;else root.ReviewEvidenceCore=X;})(typeof self!=='undefined'?self:this,function(){
'use strict';

// ---------- ZIP ----------
const LIMIT={files:500,fileBytes:30*1024*1024,totalBytes:300*1024*1024};
const DOC_EXT={pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif'};
const SKIP=/(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$|\._)/i;
const extOf=name=>(String(name).toLowerCase().match(/\.([a-z0-9]+)$/)||[])[1]||'';

function decodeName(bytes,utf8){
 if(utf8)return new TextDecoder('utf-8').decode(bytes);
 // 7bit だけなら ASCII。そうでなければ UTF-8 として正しければ UTF-8、ダメなら Shift_JIS
 if(bytes.every(b=>b<0x80))return new TextDecoder('ascii').decode(bytes);
 try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch(e){}
 try{return new TextDecoder('shift_jis').decode(bytes);}catch(e){return new TextDecoder('latin1').decode(bytes);}
}

async function inflateRaw(data,max){
 const ds=new DecompressionStream('deflate-raw');
 const reader=new Blob([data]).stream().pipeThrough(ds).getReader();
 const parts=[];let n=0;
 for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>max){await reader.cancel();throw Error('展開すると大きすぎるファイルがあります（1ファイル30MBまで）');}parts.push(value);}
 const out=new Uint8Array(n);let o=0;for(const p of parts){out.set(p,o);o+=p.length;}return out;
}

// ZIP の中身を [{name, ext, mime, bytes}] にする。証憑として読めない形式は skipped に入れる
async function readZip(buffer,lim){
 const LIM={...LIMIT,...(lim||{})};   // 呼ぶ側で上限を小さくできる（展開する前・展開しながら止める）
 const u8=buffer instanceof Uint8Array?buffer:new Uint8Array(buffer),dv=new DataView(u8.buffer,u8.byteOffset,u8.byteLength);
 let eocd=-1;for(let i=u8.length-22;i>=Math.max(0,u8.length-22-65535);i--){if(dv.getUint32(i,true)===0x06054b50){eocd=i;break;}}
 if(eocd<0)throw Error('ZIP ファイルとして読めませんでした');
 const count=dv.getUint16(eocd+10,true),cdSize=dv.getUint32(eocd+12,true),cdOff=dv.getUint32(eocd+16,true);
 if(count===0xffff||cdOff===0xffffffff)throw Error('ZIP64 形式には対応していません。フォルダを分けて圧縮してください');
 if(count>LIM.files)throw Error(`ZIP の中のファイルが多すぎます（${LIM.files}件まで）`);
 if(cdOff+cdSize>u8.length)throw Error('ZIP ファイルが壊れています');
 const files=[],skipped=[];let p=cdOff,total=0;
 for(let k=0;k<count;k++){
  if(dv.getUint32(p,true)!==0x02014b50)throw Error('ZIP ファイルが壊れています');
  const flag=dv.getUint16(p+8,true),method=dv.getUint16(p+10,true),csize=dv.getUint32(p+20,true),usize=dv.getUint32(p+24,true);
  const nlen=dv.getUint16(p+28,true),xlen=dv.getUint16(p+30,true),clen=dv.getUint16(p+32,true),lho=dv.getUint32(p+42,true);
  const name=decodeName(u8.subarray(p+46,p+46+nlen),!!(flag&0x800)).replace(/\\/g,'/');
  p+=46+nlen+xlen+clen;
  if(name.endsWith('/')||SKIP.test(name))continue;
  const base=name.split('/').pop(),ext=extOf(base);
  if(flag&1){skipped.push({name,reason:'パスワード付き'});continue;}
  if(!DOC_EXT[ext]){skipped.push({name,reason:'証憑として読めない形式'});continue;}
  if(usize>LIM.fileBytes){skipped.push({name,reason:'30MBを超える'});continue;}
  if(dv.getUint32(lho,true)!==0x04034b50)throw Error('ZIP ファイルが壊れています');
  const start=lho+30+dv.getUint16(lho+26,true)+dv.getUint16(lho+28,true),raw=u8.subarray(start,start+csize);
  let bytes;
  if(method===0)bytes=raw.slice();
  else if(method===8)bytes=await inflateRaw(raw,LIM.fileBytes);
  else{skipped.push({name,reason:'対応していない圧縮方式'});continue;}
  total+=bytes.length;if(total>LIM.totalBytes)throw Error(`ZIP の中身が合計${Math.round(LIM.totalBytes/1048576)}MBを超えています。分けて読み込んでください`);
  files.push({name,base,ext,mime:DOC_EXT[ext],bytes});
 }
 files.sort((a,b)=>a.name.localeCompare(b.name,'ja',{numeric:true}));
 return {files,skipped};
}

// ---------- 仕訳を取引（伝票）単位に ----------
const norm=s=>String(s??'').normalize('NFKC').replace(/\s/g,'');
const SETTLE=/^(現金|小口現金|.*預金|.*口座|未払金|未払費用|買掛金|売掛金|未収入金|未収金|.*カード|立替金|事業主貸|事業主借|仮払金|仮受金|前払金|前受金|役員借入金|短期借入金)$/;
const NO_VOUCHER=/^(減価償却費|給料手当|役員報酬|賞与|法定福利費|貸倒|雑損失|雑収入|受取利息|支払利息|租税公課|事業主貸|事業主借|元入金|繰越)/;
const dateOf=v=>{const m=String(v??'').normalize('NFKC').match(/(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/);return m?`${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`:null;};
const dayNum=d=>d?Math.round(Date.UTC(+d.slice(0,4),+d.slice(5,7)-1,+d.slice(8,10))/864e5):NaN;
const num=v=>{if(typeof v==='number')return v;const n=Number(String(v??'').replace(/[,円\s]/g,''));return Number.isFinite(n)?n:0;};
function rateOf(tax){const t=norm(tax);if(!t)return null;if(/対象外|不課税|非課税|免税/.test(t))return 0;if(/8%|8％|軽/.test(t))return 8;if(/10%|10％/.test(t))return 10;return null;}
// 税区分の「仕入の控除の割合」：80%・50%（経過措置）なら登録番号のない請求書の扱い、なければ通常（適格請求書が前提）
const partial=tax=>/控80|控除80|80%控除|控50|控除50|50%控除|経過/.test(norm(tax));

function entries(rows){
 const map=new Map();
 for(const r of rows||[]){
  const key=String(r.journalId??r.id??r.exportNo??'')||('row:'+map.size);
  if(!map.has(key))map.set(key,{id:key,rows:[]});map.get(key).rows.push(r);
 }
 const out=[];
 for(const e of map.values()){
  const date=dateOf(e.rows[0].date);if(!date)continue;
  const debitTotal=e.rows.reduce((s,r)=>s+(r.debit?num(r.debitAmount):0),0),creditTotal=e.rows.reduce((s,r)=>s+(r.credit?num(r.creditAmount):0),0);
  const debitMain=e.rows.filter(r=>r.debit&&!SETTLE.test(norm(r.debit))),creditMain=e.rows.filter(r=>r.credit&&!SETTLE.test(norm(r.credit)));
  // 費用・資産の取得（借方が決済科目以外）か、売上（貸方が決済科目以外）か
  const side=debitMain.length?'debit':creditMain.length?'credit':null;
  const main=side==='debit'?debitMain:side==='credit'?creditMain:[];
  const accounts=[...new Set(main.map(r=>norm(r[side])))];
  const party=e.rows.map(r=>r.debitParty||r.creditParty||r.party).find(Boolean)||'';
  const byRate=new Map();let anyPartial=false;
  for(const r of main){const tax=side==='debit'?r.debitTax:r.creditTax,rate=rateOf(tax);if(partial(tax))anyPartial=true;if(rate!==null)byRate.set(rate,(byRate.get(rate)||0)+num(side==='debit'?r.debitAmount:r.creditAmount));}
  out.push({id:e.id,date,day:dayNum(date),total:Math.max(debitTotal,creditTotal),side,accounts,party,description:e.rows.map(r=>r.description).find(Boolean)||'',
   taxes:[...new Set(main.map(r=>side==='debit'?r.debitTax:r.creditTax).filter(Boolean))],byRate,partial:anyPartial,rows:e.rows,
   needsVoucher:side==='debit'&&accounts.length>0&&!accounts.every(a=>NO_VOUCHER.test(a))});
 }
 return out;
}

// ---------- 名前の近さ ----------
const CORP=/株式会社|\(株\)|㈱|有限会社|\(有\)|㈲|合同会社|一般社団法人|一般財団法人|合資会社|合名会社|G\.?K\.?|K\.?K\.?|Inc\.?|Co\.?,?Ltd\.?|Ltd\.?|LLC|Corporation|Corp\.?|御中|様|殿/gi;
const nameKey=s=>norm(s).replace(CORP,'').replace(/[・･.,、。\-ー―()（）「」]/g,'').toLowerCase();
function similar(a,b){
 const x=nameKey(a),y=nameKey(b);if(!x||!y)return null;
 if(x===y||x.includes(y)||y.includes(x))return true;
 // 2文字ずつの重なり（表記ゆれ・支店名の有無）
 const grams=s=>{const g=new Set();for(let i=0;i<s.length-1;i++)g.add(s.slice(i,i+2));return g;};
 const gx=grams(x),gy=grams(y);if(!gx.size||!gy.size)return false;let hit=0;for(const g of gx)if(gy.has(g))hit++;
 return hit/Math.min(gx.size,gy.size)>=0.6;
}

// ---------- 突き合わせ ----------
const yen=v=>Math.round(v).toLocaleString('ja-JP')+'円';
const WINDOW=45,NEAR_DAYS=7;

/**
 * docs: [{id, name, facts:{kind,date,total,counterparty,registration_no,tax_lines,suggested_account,confidence,notes,...}}]
 * rows: 当期の仕訳帳の行（ReviewEngine の行）
 * 返り値: {items:[{doc, entry, status, findings:[{level, text}]}], unmatched:[entry...], range}
 *   status: ok（一致）/ check（要確認）/ amount（金額違い）/ missing（帳簿に見当たらない）/ unreadable（読めない）
 */
function match(docs,rows,opt={}){
 const threshold=opt.threshold??30000;
 const all=entries(rows);
 const items=docs.map(d=>({doc:d,entry:null,status:null,findings:[]}));
 // 1) 金額が同じで日付が近い組み合わせを、近い順に1対1で決める
 const pairs=[];
 items.forEach((it,i)=>{const f=it.doc.facts||{};if(!usable(f))return;const dd=dayNum(f.date);
  for(const e of all){if(e.total!==f.total)continue;const gap=Number.isFinite(dd)?Math.abs(e.day-dd):WINDOW;if(gap>WINDOW)continue;
   const sim=similar(f.counterparty,e.party||e.description);pairs.push({i,e,score:gap*10+(sim===true?0:sim===false?60:20)+(e.needsVoucher||e.side==='credit'?0:5)});}});
 pairs.sort((a,b)=>a.score-b.score||a.e.day-b.e.day||String(a.e.id).localeCompare(String(b.e.id)));
 const used=new Set();
 for(const p of pairs){if(items[p.i].entry||used.has(p.e.id))continue;items[p.i].entry=p.e;used.add(p.e.id);}
 // 2) 決まった組の中身を見る。決まらなかった証憑は、取引先と日付の近い仕訳を「金額違い」の候補にする
 for(const it of items){
  const f=it.doc.facts||{};
  if(!usable(f)){it.status='unreadable';it.findings.push({level:'warn',text:f.kind==='other'?'証憑ではない資料のようです（Claude の読み取り）':'日付か金額が読み取れませんでした。現物を目で確認してください'});continue;}
  if(it.entry){inspect(it,f);continue;}
  const dd=dayNum(f.date);
  const near=all.filter(e=>!used.has(e.id)&&Number.isFinite(dd)&&Math.abs(e.day-dd)<=NEAR_DAYS&&similar(f.counterparty,e.party||e.description)===true)
   .sort((a,b)=>Math.abs(a.day-dd)-Math.abs(b.day-dd)||Math.abs(a.total-f.total)-Math.abs(b.total-f.total))[0];
  if(near){it.entry=near;used.add(near.id);it.status='amount';
   it.findings.push({level:'bad',text:`金額が違います：証憑 ${yen(f.total)}・帳簿 ${yen(near.total)}（差 ${yen(Math.abs(f.total-near.total))}）`});
   inspect(it,f,true);continue;}
  it.status='missing';it.findings.push({level:'bad',text:`この証憑（${f.date||'日付不明'}・${yen(f.total)}）に合う仕訳が見当たりません。記帳漏れか、日付・金額の入力違いの可能性があります`});
 }
 // 3) 証憑の期間の中で、証憑が見当たらない仕訳（決済科目以外の費用・資産で、金額が基準以上）
 const days=items.map(it=>dayNum(it.doc.facts?.date)).filter(Number.isFinite);
 const range=days.length?{from:Math.min(...days),to:Math.max(...days)}:null;
 const unmatched=range?all.filter(e=>!used.has(e.id)&&e.needsVoucher&&e.total>=threshold&&e.day>=range.from&&e.day<=range.to).sort((a,b)=>a.day-b.day):[];
 return {items,unmatched,range:range&&{from:fromDay(range.from),to:fromDay(range.to)},threshold};
}
const usable=f=>f&&f.kind!=='unreadable'&&f.kind!=='other'&&Number.isFinite(f.total)&&f.total!==0;
const fromDay=n=>new Date(n*864e5).toISOString().slice(0,10);

function inspect(it,f,amountKnown){
 const e=it.entry,out=it.findings;let warn=amountKnown;
 const gap=Number.isFinite(dayNum(f.date))?e.day-dayNum(f.date):null;
 if(gap===null)out.push({level:'info',text:'証憑の日付が読み取れませんでした'});
 else if(Math.abs(gap)>NEAR_DAYS){warn=true;out.push({level:'warn',text:`日付が${Math.abs(gap)}日ずれています（証憑 ${f.date}・帳簿 ${e.date}）`});}
 else if(gap!==0)out.push({level:'info',text:`日付が${Math.abs(gap)}日ずれています（支払日と取引日の違いなら問題ありません）`});
 const sim=similar(f.counterparty,e.party||e.description);
 if(sim===false){warn=true;out.push({level:'warn',text:`取引先が違うようです：証憑「${f.counterparty}」・帳簿「${e.party||e.description||'（なし）'}」`});}
 else if(sim===null&&f.counterparty&&!e.party)out.push({level:'info',text:`帳簿に取引先がありません（証憑は「${f.counterparty}」）`});
 // 税率：証憑にある税率が帳簿にない、または税率ごとの金額が違う
 const lines=(f.tax_lines||[]).filter(t=>t.rate===8||t.rate===10);
 if(lines.length&&e.byRate.size){
  for(const t of lines){const have=e.byRate.get(t.rate);
   if(have===undefined){warn=true;out.push({level:'warn',text:`証憑に${t.rate}%の対象（${yen(t.amount)}）がありますが、帳簿の税区分に${t.rate}%がありません`});}
   else if(lines.length>1&&have!==t.amount){warn=true;out.push({level:'warn',text:`${t.rate}%の金額が違います：証憑 ${yen(t.amount)}・帳簿 ${yen(have)}`});}}
  for(const [rate,amt] of e.byRate){if(rate&&!lines.some(t=>t.rate===rate)&&amt){warn=true;out.push({level:'warn',text:`帳簿は${rate}%（${yen(amt)}）ですが、証憑に${rate}%の記載が見当たりません`});}}
 }
 // インボイス：仕入で、登録番号がないのに控除の割合が通常（80%・50%の区分でない）
 if(e.side==='debit'&&e.byRate.size&&[...e.byRate.keys()].some(r=>r>0)){
  if(!f.registration_no&&!e.partial){warn=true;out.push({level:'warn',text:'証憑に登録番号（T＋13桁）が見当たりません。適格請求書でなければ、税区分（80%控除など）の見直しが必要です'+(f.total<30000?'（3万円未満の公共交通機関などの特例に当たるかも確認）':'')});}
  else if(f.registration_no&&e.partial)out.push({level:'info',text:`証憑に登録番号（${f.registration_no}）があります。帳簿は80%・50%控除の区分です`});
 }
 // 科目：Claude の見立てと帳簿が違うとき（判断の違いがありえるので「参考」）
 if(f.suggested_account&&e.accounts.length&&!e.accounts.some(a=>norm(a)===norm(f.suggested_account)))
  out.push({level:'info',text:`内容から見た科目の参考：Claude は「${f.suggested_account}」と見ました（帳簿は「${e.accounts.join('・')}」）${f.items_summary?`／内容：${f.items_summary}`:''}`});
 if(f.confidence==='low')out.push({level:'info',text:'読み取りが不確かです（かすれ・手書きなど）。現物を目で確認してください'});
 if(f.notes)out.push({level:'info',text:'Claude のメモ：'+f.notes});
 if(!amountKnown)it.status=warn?'check':'ok';
}

// 結果をCSVにする（Excel で開けるよう BOM 付き）
function toCSV(result){
 const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
 const L={ok:'一致',check:'要確認',amount:'金額違い',missing:'帳簿に見当たらない',unreadable:'読めない'};
 const head=['判定','ファイル','証憑の日付','証憑の金額','証憑の取引先','登録番号','仕訳番号','帳簿の日付','帳簿の金額','帳簿の科目','帳簿の取引先','気づいた点'];
 const lines=[head.map(q).join(',')];
 for(const it of result.items){const f=it.doc.facts||{},e=it.entry;
  lines.push([L[it.status],it.doc.name,f.date,f.total,f.counterparty,f.registration_no,e?.id,e?.date,e?.total,e?.accounts.join('・'),e?.party,it.findings.map(x=>x.text).join(' ／ ')].map(q).join(','));}
 for(const e of result.unmatched)lines.push(['証憑が見当たらない','','','','','',e.id,e.date,e.total,e.accounts.join('・'),e.party,e.description].map(q).join(','));
 return '﻿'+lines.join('\r\n')+'\r\n';
}

return {readZip,entries,match,similar,rateOf,toCSV,dateOf,DOC_EXT,LIMIT};
});
