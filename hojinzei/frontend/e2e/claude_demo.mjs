// 「Claude で記帳」のデモ（架空データ。中継役は偽の claude コマンドで動かす：tools/claude_bridge/tests/fake_claude.py）。
//   ログイン → Claude で記帳 → ペアリングコード → Opus 5.5 に頼む → 気になる点 → 登録案を確かめて承認 → 登録済み
import { createRequire } from "module";
import { mkdirSync } from "fs";
import { resolve } from "path";

const require = createRequire(import.meta.url);
let chromium;
for (const p of ["playwright", "/opt/node22/lib/node_modules/playwright", "/opt/node-tools/node_modules/playwright"]) {
  try { ({ chromium } = require(p)); break; } catch { /* 次 */ }
}
const BASE = process.env.E2E_BASE ?? "http://127.0.0.1:3000";
const OUT = resolve(process.env.E2E_OUT ?? "e2e-claude");
const PW = process.env.HOJINZEI_DEMO_PASSWORD ?? "demo-pass-2026";
const CODE = process.env.BRIDGE_CODE ?? "demo-pairing-code-0123456789";
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: OUT, size: { width: 1440, height: 900 } } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const wait = (ms) => page.waitForTimeout(ms);
const step = (s) => console.log(`- ${s}`);
const must = (c, m) => { if (!c) throw new Error(m); };

try {
  step("ログイン → ハンバーガーメニューから「Claude で記帳」");
  await page.goto(`${BASE}/login`);
  await page.fill("input[type=email]", "reviewer@example.com");
  await page.fill("input[type=password]", PW);
  await page.click('button:has-text("ログイン")');
  await page.locator('h1:has-text("ホーム")').waitFor();
  await wait(1200);
  await page.click('[data-testid="hamburger"]');
  await wait(900);
  await page.click('[data-testid="drawer-OPUS"]');
  await page.locator('h1:has-text("Claude で記帳")').waitFor();
  await wait(1200);

  step("中継役につなぐ（ペアリングコード）");
  await page.fill('[data-testid="bridge-code"]', CODE);
  await page.click('[data-testid="bridge-connect-btn"]');
  await page.locator('text=freee の事業所 999001').waitFor();
  await wait(1200);
  await page.screenshot({ path: `${OUT}/01_connect.png` });

  step("Opus 5.5 に頼む（freee は読むだけ）");
  await page.click('[data-testid="ask"]');
  await page.locator('[data-testid="answer"]').waitFor({ timeout: 60000 });
  await wait(1800);
  await page.click('[data-testid="acc-f0"]');
  await wait(1000);
  await page.locator('[data-testid="proposal-0"]').scrollIntoViewIfNeeded();
  await wait(1200);
  await page.screenshot({ path: `${OUT}/02_answer.png`, fullPage: true });
  must(await page.locator('[data-testid="approve-1"]').count() === 0, "貸借が合わない案に承認ボタンがある");

  step("登録案を確かめて承認 → Opus 5.5 が登録");
  await page.click('[data-testid="approve-0"]');
  await page.locator('[data-testid="approve-json"]').waitFor();
  must(await page.locator('[data-testid="register"]').isDisabled(), "確かめる前に登録できる");
  await wait(1500);
  await page.click('[data-testid="approve-check"]');
  await wait(800);
  await page.screenshot({ path: `${OUT}/03_approve.png` });
  await page.click('[data-testid="register"]');
  await page.locator('[data-testid="proposal-0"] >> text=登録済み').waitFor({ timeout: 60000 });
  await wait(2000);
  await page.screenshot({ path: `${OUT}/04_registered.png` });
  must(!errors.length, "画面のエラー：" + errors.join(" / "));
  console.log("OK");
} finally {
  await ctx.close();
  await browser.close();
}
