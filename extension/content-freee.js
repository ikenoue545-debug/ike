/* freee の画面に「拡張機能が動作中」を常に出す（見えない動作はしない）。画面の操作・読み取りはしない。 */
(async()=>{
 if(document.getElementById('jikeika-ext-badge'))return;
 const {consent}=await chrome.storage.local.get('consent');
 const d=document.createElement('div');d.id='jikeika-ext-badge';
 const dot=document.createElement('span'),txt=document.createElement('span');
 txt.textContent=consent?'Review Link 動作中 · CSVの出力を検知します':'Review Link · 了承が未記録のため停止中';
 const c=consent?'#72e4c0':'#ffcf8a';
 dot.style.cssText=`width:7px;height:7px;border-radius:50%;background:${c};box-shadow:0 0 8px ${c};display:inline-block`;
 d.style.cssText='position:fixed;left:14px;bottom:14px;z-index:2147483647;display:flex;gap:8px;align-items:center;background:rgba(7,13,26,.88);color:#eaf1fc;font:600 12px Inter,"Noto Sans JP",sans-serif;padding:7px 12px;border-radius:999px;border:1px solid rgba(107,228,239,.35);box-shadow:0 0 16px rgba(107,228,239,.25);backdrop-filter:blur(6px);pointer-events:none';
 d.append(dot,txt);document.documentElement.appendChild(d);
})();
