// sheet.gs を、メモリ上の簡易スプレッドシートで動かす（Google には接続しない）。
'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');

function fakeSheet(name) {
  const data = [];
  const width = () => data.reduce((m, r) => Math.max(m, r.length), 0);
  const cell = (r, c) => (data[r] && data[r][c] !== undefined ? data[r][c] : '');
  const sh = {
    name, data,
    getLastRow: () => { for (let i = data.length - 1; i >= 0; i--) if ((data[i] || []).some(v => v !== '')) return i + 1; return 0; },
    getLastColumn: () => width(),
    getDataRange: () => sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), Math.max(width(), 1)),
    setFrozenRows() {},
    getRange(row, col, nr = 1, nc = 1) {
      const rg = {
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => cell(row - 1 + i, col - 1 + j))),
        setValues(v) { v.forEach((line, i) => line.forEach((x, j) => { (data[row - 1 + i] ||= [])[col - 1 + j] = x; })); return rg; },
        setFontWeight: () => rg
      };
      return rg;
    }
  };
  return sh;
}

function load() {
  const sheets = {}, toasts = [];
  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = fakeSheet(n)),
    toast: (m, t) => toasts.push(t + '：' + m)
  };
  const ctx = {
    console, Date,
    SpreadsheetApp: { getActive: () => ss, getUi: () => ({}) },
    LockService: { getDocumentLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Session: { getActiveUser: () => ({ getEmail: () => 'tester@example.invalid' }) }
  };
  vm.createContext(ctx);
  for (const f of ['matching.gs', 'sample.gs', 'sheet.gs']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'gas', f), 'utf8'), ctx, { filename: f });
  }
  return { ctx, sheets, toasts };
}
const col = (sh, h) => sh.data[0].indexOf(h);
const rowOf = (sh, id, idHeader) => sh.data.findIndex(r => r[col(sh, idHeader)] === id);

test('架空データを入れて照合すると、状態と候補がシートに書かれる', () => {
  const { ctx, sheets, toasts } = load();
  ctx.kichoMenuSample();
  ctx.kichoMenuRun();
  const st = sheets['明細・確認'];
  assert.equal(st.getLastRow(), 21);
  const r = rowOf(st, 'C-07', '明細ID');
  assert.equal(st.data[r][col(st, '状態')], '要確認');
  assert.equal(st.data[r][col(st, '照合候補')], 'R-06、R-07');
  const rc = sheets['証憑'];
  assert.match(rc.data[rowOf(rc, 'R-19', '証憑ID')][col(rc, '照合メモ')], /明細なし/);
  assert.equal(sheets['処理ログ'].getLastRow(), 21);
  assert.match(toasts.at(-1), /確認待ち 10件/);
});

test('再実行：人が書いた列は消さず、確認済を反映し、同じ入力なら同じ結果', () => {
  const { ctx, sheets } = load();
  ctx.kichoMenuSample();
  ctx.kichoMenuRun();
  const st = sheets['明細・確認'];
  const first = JSON.stringify(st.data);
  ctx.kichoMenuRun();
  assert.equal(JSON.stringify(st.data), first);

  const r5 = rowOf(st, 'C-05', '明細ID');
  st.data[r5][col(st, '確認した証憑ID')] = 'R-05';
  st.data[r5][col(st, 'メモ')] = '打合せ';
  ctx.kichoMenuRun();
  assert.equal(st.data[r5][col(st, '状態')], '確認済');
  assert.equal(st.data[r5][col(st, 'メモ')], '打合せ');
  assert.equal(st.data[r5][col(st, '確認した証憑ID')], 'R-05');
  assert.match(st.data[rowOf(st, 'C-06', '明細ID')][col(st, '理由')], /確認済のため除外/);
});

test('架空でない事業所IDがあれば止める（段階0は実データを扱わない）', () => {
  const { ctx, sheets } = load();
  ctx.kichoMenuSample();
  const st = sheets['明細・確認'];
  st.data[1][col(st, '事業所')] = '1234567';
  const before = JSON.stringify(st.data);
  assert.throws(() => ctx.kichoMenuRun(), /架空データ/);
  assert.equal(JSON.stringify(st.data), before);
  assert.equal(sheets['処理ログ'].getLastRow(), 1);
});

test('データがあるシートに架空データを重ねて入れない', () => {
  const { ctx } = load();
  ctx.kichoMenuSample();
  assert.throws(() => ctx.kichoMenuSample(), /データがあるため/);
});
