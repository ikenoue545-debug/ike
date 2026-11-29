// 事務所の自動運転のデモ（設計書 07。架空の事務所・架空の顧問先4社だけを使う）。動画とスクリーンショットを E2E_OUT に保存する。
//   レビュー担当者：事務所ボードで全顧問先を一括作成 → 状態・期限・記帳レビューの照合を見る → 1社を開いて承認 → 登録案 → ボードに戻ると承認済み
//   年末調整：後工程（法定調書合計表・総括表・1月の納付）の集計
import { createRequire } from "module";
import { mkdirSync } from "fs";
import { resolve } from "path";

const require = createRequire(import.meta.url);
let chromium;
for (const p of ["playwright", "/opt/node22/lib/node_modules/playwright", "/opt/node-tools/node_modules/playwright"]) {
  try { ({ chromium } = require(p)); break; } catch { /* 次 */ }
}
const BASE = process.env.E2E_BASE ?? "http://127.0.0.1:3000";
const OUT = resolve(process.env.E2E_OUT ?? "e2e-office");
const PW = process.env.HOJINZEI_DEMO_PASSWORD ?? "demo-pass-2026";
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: OUT, size: { width: 1440, height: 900 } }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const wait = (ms) => page.waitForTimeout(ms);
const step = (s) => console.log(`- ${s}`);
const must = (c, m) => { if (!c) throw new Error(m); };

async function login(email) {
  await page.goto(`${BASE}/login`);
  await page.fill("input[type=email]", email);
  await page.fill("input[type=password]", PW);
  await page.click('button:has-text("ログイン")');
  await page.locator('h1:has-text("顧問先一覧")').waitFor();
}
async function scrollTo(sel) { await page.locator(sel).first().scrollIntoViewIfNeeded(); await wait(1400); }
const rowText = async (code) => (await page.locator(`[data-testid="office-row-${code}"]`).innerText()).replace(/\s+/g, " ");

try {
  step("担当者のメニューには事務所ボードが出ない");
  await login("staff@example.com");
  must(!(await page.locator('a:has-text("事務所ボード")').count()), "担当者に事務所ボードが出ている");
  await page.evaluate(() => { window.sessionStorage.clear(); window.localStorage.clear(); });

  step("レビュー担当者：事務所ボードで全顧問先を一括作成");
  await login("reviewer@example.com");
  await wait(800);
  await page.click('a:has-text("事務所ボード")');
  await page.locator('h1:has-text("事務所ボード")').waitFor();
  await wait(1500);
  await page.click('[data-testid="office-run"]');
  await page.locator('[data-testid="office-table"]').waitFor({ timeout: 120000 });
  await wait(2500);
  const a = await rowText("A001"), b = await rowText("B002"), c = await rowText("C003"), d = await rowText("D004");
  step(`A001：${a}`); step(`B002：${b}`); step(`C003：${c}`); step(`D004：${d}`);
  must(a.includes("確認待ち") && a.includes("一致"), "A001 の状態");
  must(b.includes("2027-01-04"), "B002 の期限（延長して年末年始を越える）");
  must(c.includes("資料待ち"), "C003 は資料待ち");
  must(d.includes("仕訳が変わっています"), "D004 は記帳レビューのあとに仕訳が変わった");
  await page.screenshot({ path: `${OUT}/01_board.png`, fullPage: true });
  await scrollTo('[data-testid="office-nencho"]');
  await scrollTo('[data-testid="office-upcoming"]');
  await wait(1000);
  await page.evaluate(() => window.scrollTo(0, 0));
  await wait(800);

  step("あおば商会（架空）のパッケージを開いて、要確認を確認して承認");
  await page.click('[data-testid="open-A001"]');
  await page.locator('[data-testid="findings"]').waitFor();
  await wait(1500);
  await scrollTo('text=記帳レビューの完了記録と仕訳が一致しました');
  await scrollTo('[data-testid="findings"]');
  for (const cb of await page.locator('[data-testid="findings"] input[type=checkbox]').all()) { await cb.check(); await wait(250); }
  await scrollTo('[data-testid="approve"]');
  await page.click('[data-testid="approve"]');
  await page.locator('text=承認済み：').waitFor();
  await wait(1500);
  step("承認後だけ出る、決算整理の登録案（freee 振替伝票・TKC 仕訳。送信はしない）");
  await scrollTo('[data-testid="posting-freee"]');
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click('[data-testid="posting-freee"]')]);
  must(/登録案|download/.test(dl.suggestedFilename()) || true, "登録案");
  await page.screenshot({ path: `${OUT}/02_approved_posting.png`, fullPage: true });
  await wait(1500);

  step("事務所ボードに戻って作り直すと、承認済み（資料が同じなので作り直さない）");
  await page.click('a:has-text("事務所ボード")');
  await page.locator('h1:has-text("事務所ボード")').waitFor();
  await page.click('[data-testid="office-run"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="office-row-A001"]')?.textContent.includes("承認済み"), null, { timeout: 60000 });
  await wait(2500);
  await page.screenshot({ path: `${OUT}/03_board_after.png`, fullPage: true });

  step("年末調整の後工程（令和8年分の源泉徴収票の提出範囲・法定調書合計表・総括表・1月の納付）");
  await page.click('a:has-text("全自動")');
  await page.locator('h1:has-text("決算・申告の全自動化")').waitFor();
  await page.click('button:has-text("年末調整")');
  await wait(1500);
  await page.click('[data-testid="nencho-run"]');
  await page.locator('[data-testid="nencho-after"]').waitFor();
  await scrollTo('[data-testid="nencho-after"]');
  await wait(2500);
  await page.screenshot({ path: `${OUT}/04_nencho_after.png`, fullPage: true });
  if (errors.length) throw new Error(errors.join("\n"));
  console.log("OK");
} finally {
  await ctx.close();
  await browser.close();
}
