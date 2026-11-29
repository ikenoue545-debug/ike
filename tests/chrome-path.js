// テストで使う Chromium の場所を探す（環境ごとに版の番号が違うため直書きしない）
// 優先順：環境変数 CHROME → 既知の場所 → undefined（Playwright の既定に任せる）
const fs=require('fs');
const CANDIDATES=['/opt/pw-browsers/chromium','/opt/pw-browsers/chromium-1243/chrome-linux64/chrome','/opt/pw-browsers/chromium-1194/chrome-linux/chrome'];
function chromePath(){
 if(process.env.CHROME)return process.env.CHROME;
 return CANDIDATES.find(p=>{try{return fs.existsSync(p);}catch(e){return false;}});
}
module.exports={chromePath};
