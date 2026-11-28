/* freee のCSVの種類・事業所名・期間・件数を、本文から読み取る（表示用の事前判定。確定は受信トレイが行う）。
   ここは通信も保存もしない。拡張機能の background・popup の両方から使う。 */
(function(root){
'use strict';
function parseCSV(text,limit){
 const rows=[];let row=[],cell='',q=false;
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(q){if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else q=false;}else cell+=c;continue;}
  if(c==='"')q=true;else if(c===','){row.push(cell);cell='';}
  else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);rows.push(row);row=[];cell='';if(limit&&rows.length>=limit)return rows;}
  else cell+=c;
 }
 if(cell!==''||row.length){row.push(cell);rows.push(row);}
 return rows;
}
const compact=s=>String(s||'').normalize('NFKC').replace(/\s/g,'');
const TAG={'取引先':'取引先別','品目':'品目別','部門':'部門別'};
function classify(text){
 text=String(text||'').replace(/^﻿/,'');
 const head=parseCSV(text.slice(0,20000),3);
 const first=(head[0]||[])[0]||'';
 const m=first.match(/^月次推移[：:](貸借対照表|損益計算書)_(.+?)（期間[：:](\d{4})年(\d{2})月～(\d{4})年(\d{2})月/);
 if(m){
  const all=parseCSV(text);const tag=TAG[compact((head[1]||[])[2])]||'科目合計';
  return {kind:m[1]==='貸借対照表'?'monthlyBS':'monthlyPL',label:`月次${m[1]==='貸借対照表'?'BS':'PL'}（${tag}）`,company:m[2].trim(),period:`${m[3]}-${m[4]}〜${m[5]}-${m[6]}`,rows:Math.max(0,all.length-2)};
 }
 const h=(head[0]||[]).map(compact);
 if(h.includes('借方勘定科目')&&h.includes('貸方勘定科目')){
  const all=parseCSV(text).filter(r=>r.some(c=>c.trim()));
  const di=h.findIndex(x=>['取引日','日付','仕訳日'].includes(x)),ci=h.indexOf('事業所名');
  const dates=di<0?[]:all.slice(1).map(r=>(r[di]||'').trim().replace(/\//g,'-')).filter(d=>/^\d{4}-\d{1,2}-\d{1,2}/.test(d)).map(d=>d.replace(/-(\d)(?=-|$)/g,'-0$1')).sort();
  const names=ci<0?[]:[...new Set(all.slice(1).map(r=>(r[ci]||'').trim()).filter(Boolean))];
  return {kind:'journal',label:'仕訳帳',company:names.length===1?names[0]:'',companies:names.length,period:dates.length?`${dates[0]}〜${dates.at(-1)}`:'',rows:all.length-1};
 }
 return null;   // 仕訳帳・月次推移以外（請求書・領収書など）は扱わない
}
function decode(bytes){
 try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return new TextDecoder('shift_jis').decode(bytes);}
}
async function sha256(text){const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');}
root.JikeikaClassify=Object.freeze({classify,decode,sha256,parseCSV});
})(globalThis);
