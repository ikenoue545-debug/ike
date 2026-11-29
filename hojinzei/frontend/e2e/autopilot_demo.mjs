// 全自動化のデモ（架空の会社 あおば商会だけを使う）。動画を E2E_OUT に保存する。
//   担当者：freee CSV → 全自動で作成 → 確認リスト → 出力 ／ TKC CSV でも同じ結果 ／ 年末調整
//   レビュー担当者：要確認をすべて確認して承認
import { createRequire } from "module";
import { mkdirSync } from "fs";
import { resolve } from "path";

const require = createRequire(import.meta.url);
let chromium;
for (const p of ["playwright", "/opt/node-tools/node_modules/playwright"]) {
  try { ({ chromium } = require(p)); break; } catch { /* 次 */ }
}
const BASE = process.env.E2E_BASE ?? "http://127.0.0.1:3000";
const OUT = resolve(process.env.E2E_OUT ?? "e2e-demo");
const PW = process.env.HOJINZEI_DEMO_PASSWORD ?? "demo-pass-2026";
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: OUT, size: { width: 1440, height: 900 } } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const wait = (ms) => page.waitForTimeout(ms);
const step = (s) => console.log(`- ${s}`);
const kpi = async () => (await page.locator('[data-testid="kpis"]').innerText()).replace(/\s+/g, " ");

async function login(email) {
  await page.goto(`${BASE}/login`);
  await page.fill("input[type=email]", email);
  await page.fill("input[type=password]", PW);
  await page.click('button:has-text("ログイン")');
  await page.locator('h1:has-text("顧問先一覧")').waitFor();
}
async function scrollTo(sel) { await page.locator(sel).first().scrollIntoViewIfNeeded(); await wait(1200); }

try {
  await login("staff@example.com");
  await wait(800);
  await page.click('a:has-text("全自動")');
  await page.locator('h1:has-text("決算・申告の全自動化")').waitFor();
  await wait(1500);
  step("freee の CSV（架空データ）を読み込む");
  await page.click('[data-testid="sample"]');
  await wait(1500);
  await page.click('[data-testid="run"]');
  await page.locator('[data-testid="kpis"]').waitFor();
  await wait(1500);
  const freeeKpi = await kpi();
  step(`freee：${freeeKpi}`);
  await page.screenshot({ path: `${OUT}/01_freee_result.png`, fullPage: true });
  await scrollTo('[data-testid="findings"]');
  await scrollTo('text=決算整理の候補');
  await scrollTo('[data-testid="approve"]');
  await page.evaluate(() => window.scrollTo(0, 0));
  await wait(800);

  step("TKC の CSV（架空データ）でも同じ結果になる");
  await page.selectOption("select", "tkc_csv");
  await wait(800);
  await page.click('[data-testid="sample"]');
  await wait(1200);
  await page.click('[data-testid="run"]');
  await page.locator('text=TKC').first().waitFor();
  await wait(2000);
  const tkcKpi = await kpi();
  if (tkcKpi !== freeeKpi) throw new Error(`freee と TKC で結果が違う: ${tkcKpi}`);
  await page.screenshot({ path: `${OUT}/02_tkc_result.png`, fullPage: true });

  step("担当者は承認できない（ボタンが押せない）");
  await scrollTo('[data-testid="approve"]');
  if (await page.locator('[data-testid="approve"]').isEnabled()) throw new Error("担当者が承認できてしまう");

  step("年末調整（架空の4名）");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.click('button:has-text("年末調整")');
  await wait(1500);
  await page.click('[data-testid="nencho-run"]');
  await page.locator('[data-testid="nencho-table"]').waitFor();
  await page.locator('[data-testid="nencho-table"]').scrollIntoViewIfNeeded();
  await wait(2500);
  await page.screenshot({ path: `${OUT}/03_nencho.png`, fullPage: true });
  await scrollTo('text=要判断リスト');
  await wait(1500);

  step("レビュー担当者が、担当者の作ったパッケージを開いて確認・承認");
  const link = page.url().includes("?id=") ? page.url() : null;
  await page.click('button:has-text("決算・申告")');
  const pkgUrl = await page.evaluate(() => window.location.href);
  await page.evaluate(() => window.sessionStorage.clear());
  await login("reviewer@example.com");
  await page.goto(pkgUrl);
  await page.locator('[data-testid="findings"]').waitFor();
  await wait(1500);
  await scrollTo('[data-testid="findings"]');
  for (const cb of await page.locator('[data-testid="findings"] input[type=checkbox]').all()) { await cb.check(); await wait(600); }
  await scrollTo('[data-testid="approve"]');
  await page.click('[data-testid="approve"]');
  await page.locator('text=承認済み：').waitFor();
  await wait(2500);
  await page.screenshot({ path: `${OUT}/04_approved.png`, fullPage: true });
  void link;
  if (errors.length) throw new Error(errors.join("\n"));
  console.log("OK");
} finally {
  await ctx.close();
  await browser.close();
}
