/* freee の画面に「拡張機能が動作中」を常に出す（見えない動作はしない）。画面の操作・読み取りはしない。 */
(async()=>{
 if(document.getElementById('jikeika-ext-badge'))return;
 const {consent}=await chrome.storage.local.get('consent');
 const d=document.createElement('div');d.id='jikeika-ext-badge';
 d.textContent=consent?'自計化レビュー拡張：動作中（CSVを出力すると一覧に入ります）':'自計化レビュー拡張：了承が未記録のため、取り込みません';
 d.style.cssText='position:fixed;left:12px;bottom:12px;z-index:2147483647;background:'+(consent?'#2d6cdf':'#8a6d00')+';color:#fff;font:600 12px sans-serif;padding:6px 10px;border-radius:6px;opacity:.92;pointer-events:none';
 document.documentElement.appendChild(d);
})();
