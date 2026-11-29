// 音声付きの使い方動画の録画（架空データだけ）。場面ごとに操作し、ナレーションの長さだけ待つ。
//   1) 各場面のナレーション音声を作る（tts_windows.ps1 など）→ <AUDIO_DIR>/<id>.wav と durations.json（{"01_login": 6.2, ...} 秒）
//   2) バックエンド・フロントエンド・偽の中継役（tools/claude_bridge/tests/demo_bridge.py）を起動（中継役は録画のたびに起動し直す：登録済みの記録が残るため）
//   3) E2E_OUT=out AUDIO_DIR=audio node e2e/tutorial/tutorial.mjs   → out/*.webm と out/scenes.json（各場面の開始秒）
//   4) python e2e/tutorial/mux.py out audio 会計アプリ_使い方.mp4
import { createRequire } from "module";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "fs";
import { resolve } from "path";

const require = createRequire(import.meta.url);
let chromium;
for (const p of ["playwright", "/opt/node22/lib/node_modules/playwright", "/opt/node-tools/node_modules/playwright"]) {
  try { ({ chromium } = require(p)); break; } catch { /* 次 */ }
}
const BASE = process.env.E2E_BASE ?? "http://127.0.0.1:3000";
const OUT = resolve(process.env.E2E_OUT ?? "tutorial-out");
const AUDIO = process.env.AUDIO_DIR ? resolve(process.env.AUDIO_DIR) : null;
const PW = process.env.HOJINZEI_DEMO_PASSWORD ?? "demo-pass-2026";
const CODE = process.env.BRIDGE_CODE ?? "demo-pairing-code-0123456789";
const DUR = AUDIO && existsSync(`${AUDIO}/durations.json`) ? JSON.parse(readFileSync(`${AUDIO}/durations.json`, "utf8")) : {};
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: OUT, size: { width: 1440, height: 900 } } });
const page = await ctx.newPage();
const t0 = Date.now();
const scenes = [];
const wait = (ms) => page.waitForTimeout(ms);
const slowType = (sel, text) => page.locator(sel).pressSequentially(text, { delay: 70 });

/** 場面：始まりの時刻を記録し、操作を行い、ナレーションの長さ（＋0.6秒）になるまで待つ */
async function scene(id, act) {
  const start = Date.now();
  scenes.push({ id, start: (start - t0) / 1000 });
  console.log(`- ${id}`);
  await act();
  const need = ((DUR[id] ?? 5) + 0.6) * 1000 - (Date.now() - start);
  if (need > 0) await wait(need);
}

try {
  await page.goto(`${BASE}/login`);
  await wait(800);
  await scene("01_login", async () => {
    await slowType("input[type=email]", "reviewer@example.com");
    await slowType("input[type=password]", PW);
    await wait(400);
    await page.click('button:has-text("ログイン")');
    await page.locator('h1:has-text("ホーム")').waitFor();
  });
  await scene("02_home", async () => {
    await wait(1500);
    await page.click('[data-testid="carousel-next"]');
  });
  await scene("03_flow", async () => {
    await page.locator('[data-testid="flow"]').scrollIntoViewIfNeeded();
    await wait(1800);
    await page.locator('[data-testid="flow"] button').nth(0).click();
    await wait(2200);
    await page.click('[data-testid="flow-clear"]');
  });
  await scene("04_search", async () => {
    await page.locator('[data-testid="app-search-input"]').scrollIntoViewIfNeeded();
    await slowType('[data-testid="app-search-input"]', "きちょう");
    await wait(1800);
    await page.keyboard.press("Escape");
    await page.fill('[data-testid="app-search-input"]', "");
    await page.locator('label:has([data-testid="radio-kind-download"])').click();
    await wait(1800);
    await page.locator('label:has([data-testid="radio-kind-all"])').click();
  });
  await scene("05_detail", async () => {
    await page.locator('[data-testid="detail-claude-kicho"]').scrollIntoViewIfNeeded();
    await wait(600);
    await page.click('[data-testid="detail-claude-kicho"]');
    await page.locator('[data-testid="app-detail"]').waitFor();
    await wait(1500);
    await page.click('[data-testid="acc-net"]');
  });
  await page.click('[data-testid="modal-close"]');
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  await wait(700);
  await scene("06_menu", async () => {
    await page.click('[data-testid="hamburger"]');
    await wait(2600);
    await page.locator('[data-testid="drawer"] [data-testid="hamburger"]').click();
    await wait(600);
    await page.keyboard.press("Control+k");
    await page.locator('[data-testid="search-input"]').waitFor();
    await page.keyboard.type("きちょう", { delay: 90 });
  });
  await scene("07_connect", async () => {
    await wait(800);
    await page.keyboard.press("Escape");
    await page.goto(`${BASE}/claude`);
    await page.locator('h1:has-text("Claude で記帳")').waitFor();
    await wait(1500);
    await slowType('[data-testid="bridge-code"]', CODE.slice(0, 12));
    await page.fill('[data-testid="bridge-code"]', CODE);
    await page.click('[data-testid="bridge-connect-btn"]');
    await page.locator("text=freee の事業所 999001").waitFor();
  });
  await scene("08_ask", async () => {
    await page.click('[data-testid="model"] button');
    await wait(1600);
    await page.click('[data-testid="model-opt-claude-opus-5-5"]');
    await wait(700);
    await page.click('[data-testid="ask"]');
    await page.locator('[data-testid="answer"]').waitFor({ timeout: 60000 });
  });
  await scene("09_result", async () => {
    await page.click('[data-testid="acc-f0"]');
    await wait(1200);
    await page.locator('[data-testid="proposal-0"]').scrollIntoViewIfNeeded();
  });
  await scene("10_approve", async () => {
    await page.click('[data-testid="approve-0"]');
    await page.locator('[data-testid="approve-json"]').waitFor();
    await wait(3500);
    await page.click('[data-testid="approve-check"]');
    await wait(900);
  });
  await scene("11_done", async () => {
    await page.click('[data-testid="register"]');
    await page.locator('[data-testid="proposal-0"] >> text=登録済み').waitFor({ timeout: 60000 });
  });
  await scene("12_outro", async () => {
    await page.goto(`${BASE}/home`);
    await page.locator('[data-testid="app-office"]').waitFor();
  });
  await wait(1200);
  writeFileSync(`${OUT}/scenes.json`, JSON.stringify({ total: (Date.now() - t0) / 1000, scenes }, null, 2));
  console.log("OK");
} finally {
  await ctx.close();
  await browser.close();
}
