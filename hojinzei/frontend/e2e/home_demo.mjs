// 会計アプリの統合のデモ（設計書 09。架空データだけ）。動画とスクリーンショットを E2E_OUT に保存する。
//   ログイン → ホーム（月の流れの順のアプリ一覧）→ 記帳レビューを別のタブで開いてサンプルデータ → 自計化レビューを別のタブで開く
//   → Chrome 拡張の ZIP をダウンロード → 決算・年調・事務所ボードへ
import { createRequire } from "module";
import { mkdirSync } from "fs";
import { resolve } from "path";

const require = createRequire(import.meta.url);
let chromium;
for (const p of ["playwright", "/opt/node22/lib/node_modules/playwright", "/opt/node-tools/node_modules/playwright"]) {
  try { ({ chromium } = require(p)); break; } catch { /* 次 */ }
}
const BASE = process.env.E2E_BASE ?? "http://127.0.0.1:3000";
const OUT = resolve(process.env.E2E_OUT ?? "e2e-home");
const PW = process.env.HOJINZEI_DEMO_PASSWORD ?? "demo-pass-2026";
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: OUT, size: { width: 1440, height: 900 } }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const wait = (ms, p = page) => p.waitForTimeout(ms);
const step = (s) => console.log(`- ${s}`);
const must = (c, m) => { if (!c) throw new Error(m); };

try {
  step("ログインすると、最初にホームが出る");
  await page.goto(`${BASE}/login`);
  await page.fill("input[type=email]", "reviewer@example.com");
  await page.fill("input[type=password]", PW);
  await page.click('button:has-text("ログイン")');
  await page.locator('h1:has-text("ホーム")').waitFor();
  await page.locator('[data-testid="app-office"]').waitFor();
  await wait(2500);
  await page.screenshot({ path: `${OUT}/01_home.png`, fullPage: true });
  for (const id of ["review-link", "kicho-gas", "freee-fetch", "kicho-review", "jikeika-review", "claude-bridge", "kessan", "nencho", "office"])
    must(await page.locator(`[data-testid="app-${id}"]`).count(), `ホームに ${id} がない`);

  step("近未来の UI：カルーセル・数の増える表示・月の流れ・リングと棒");
  must(await page.locator('[data-testid="stat-apps"]').count(), "数の表示がない");
  await page.click('[data-testid="carousel-next"]');
  await wait(1200);
  await page.click('[data-testid="carousel-next"]');
  await wait(1200);

  step("引っ張って更新（マウスは一番上でホイールを上へ）");
  await page.mouse.move(400, 300);
  for (let k = 0; k < 6; k++) { await page.mouse.wheel(0, -120); await wait(40); }
  await page.locator('[data-testid="ptr"]:has-text("更新")').first().waitFor({ timeout: 3000 }).catch(() => undefined);
  await wait(1500);

  step("月の流れの番号で段を絞る");
  await page.locator('[data-testid="flow"] button').nth(4).click();
  await wait(1200);
  must((await page.locator('[data-testid^="app-"]').count()) < 9, "段で絞れていない");
  await page.screenshot({ path: `${OUT}/01b_flow.png` });
  await page.click('[data-testid="flow-clear"]');
  await wait(800);

  step("ラジオボタン（開き方）とプルダウン（並べ方）");
  await page.locator('[data-testid="radio-kind-download"]').scrollIntoViewIfNeeded();
  await page.locator('label:has([data-testid="radio-kind-download"])').click();
  await wait(1200);
  must(await page.locator('[data-testid="app-kicho-review"]').count() === 0, "ラジオで絞れていない");
  await page.locator('label:has([data-testid="radio-kind-all"])').click();
  await page.click('[data-testid="sort"] button');
  await wait(700);
  await page.screenshot({ path: `${OUT}/01c_dropdown.png` });
  await page.click('[data-testid="sort-opt-name"]');
  await wait(1200);

  step("オートコンプリート → モーダルとアコーディオン");
  await page.fill('[data-testid="app-search-input"]', "きちょう");
  await wait(900);
  await page.screenshot({ path: `${OUT}/01d_autocomplete.png` });
  await page.locator('[data-testid^="app-search-opt-"]').first().click();
  await page.locator('[data-testid="app-detail"]').waitFor();
  await wait(900);
  await page.click('[data-testid="acc-net"]');
  await wait(900);
  await page.screenshot({ path: `${OUT}/01e_modal.png` });
  await page.click('[data-testid="modal-close"]');
  await page.fill('[data-testid="app-search-input"]', "");
  await page.click('[data-testid="sort"] button');
  await page.click('[data-testid="sort-opt-flow"]');
  await wait(800);

  step("受け渡しのアコーディオン");
  await page.locator('[data-testid="acc-h0"]').scrollIntoViewIfNeeded();
  await page.click('[data-testid="acc-h0"]');
  await wait(1200);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  await wait(900);

  step("ハンバーガーメニュー");
  await page.click('[data-testid="hamburger"]');
  await wait(1200);
  await page.screenshot({ path: `${OUT}/01f_menu.png` });
  await page.keyboard.press("Escape").catch(() => undefined);
  await page.locator('[data-testid="drawer"] [data-testid="hamburger"]').click();
  await wait(700);

  step("記帳レビューを別のタブで開く（別のオリジン）");
  const [kr] = await Promise.all([ctx.waitForEvent("page"), page.click('[data-testid="open-kicho-review"]')]);
  kr.on("pageerror", (e) => errors.push("記帳レビュー：" + e.message));
  await kr.waitForLoadState("domcontentloaded");
  must(new URL(kr.url()).port === "8000", "記帳レビューが別のオリジンで開いていない：" + kr.url());
  must(await kr.evaluate(() => { try { return window.sessionStorage.getItem("hojinzei.token") === null; } catch { return true; } }), "トークンが読める");
  await wait(2000, kr);
  const sample = kr.locator('button:has-text("サンプルデータで試す")');
  must(await sample.count(), "記帳レビューに「サンプルデータで試す」がない");
  await sample.first().click();
  await wait(3000, kr);
  await kr.screenshot({ path: `${OUT}/02_kicho_review.png` });
  step("記帳レビューの保存（このオリジンの IndexedDB）が、読み込み直しても残る");
  await kr.reload();
  await wait(2500, kr);
  const dbs = await kr.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  must(dbs.length > 0, "記帳レビューの保存がない");
  await kr.close();

  step("自計化レビューを別のタブで開く");
  await page.bringToFront();
  await page.locator('[data-testid="open-jikeika-review"]').scrollIntoViewIfNeeded();
  await wait(1200);
  const [jr] = await Promise.all([ctx.waitForEvent("page"), page.click('[data-testid="open-jikeika-review"]')]);
  jr.on("pageerror", (e) => errors.push("自計化レビュー：" + e.message));
  await jr.waitForFunction(() => window.LedgerApp && window.ReviewHandoff, null, { timeout: 60000 });
  await wait(2500, jr);
  await jr.screenshot({ path: `${OUT}/03_jikeika_review.png` });
  await jr.close();

  step("Chrome 拡張（ボタン一つで記帳）の ZIP をダウンロード");
  await page.bringToFront();
  await page.locator('[data-testid="get-review-link"]').scrollIntoViewIfNeeded();
  await wait(1200);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click('[data-testid="get-review-link"]')]);
  must((await dl.path()) !== null, "ZIP が保存されない");
  await wait(1500);

  step("決算・年調・事務所ボードへ");
  await page.locator('[data-testid="open-office"]').scrollIntoViewIfNeeded();
  await wait(1200);
  await page.click('[data-testid="open-office"]');
  await page.locator('h1:has-text("事務所ボード")').waitFor();
  must(await page.locator('[data-testid="breadcrumbs"]').count(), "パンくずリストがない");
  await wait(2000);
  await page.screenshot({ path: `${OUT}/04_office.png` });

  step("全体の検索（Ctrl+K）で、ハンバーガーメニューから行ける画面へ");
  await page.keyboard.press("Control+k");
  await page.locator('[data-testid="search-input"]').waitFor();
  await page.keyboard.type("ねんちょう", { delay: 80 });
  await wait(900);
  await page.screenshot({ path: `${OUT}/05_search.png` });
  await page.keyboard.press("Enter");
  await page.waitForURL(/autopilot/);
  await wait(1500);
  await page.click('[data-testid="hamburger"]');
  await wait(900);
  await page.click('[data-testid="drawer-HOME"]');
  await page.locator('[data-testid="app-office"]').waitFor();
  await wait(1500);
  must(!errors.length, "画面のエラー：" + errors.join(" / "));
  console.log("OK");
} finally {
  await ctx.close();
  await browser.close();
}
