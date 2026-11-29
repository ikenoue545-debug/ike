// sheet.gs を、メモリ上の簡易スプレッドシートで動かす（Google には接続しない）。
'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');

function fakeSheet(name) {
  const data = [];
  const width = () => data.reduce((m, r) => Math.max(m, r.length), 0);
  const cell = (r, c) => (data[r] && data[r][c] !== undefined ? data[r][c] : '');
  const sh = {
    name, data, getName: () => name,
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

function load(tz = 'Asia/Tokyo') {
  const sheets = {}, toasts = [];
  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = fakeSheet(n)),
    toast: (m, t) => toasts.push(t + '：' + m),
    getSpreadsheetTimeZone: () => tz
  };
  const ctx = {
    console, Date,
    SpreadsheetApp: { getActive: () => ss, getUi: () => ({}), flush() {} },
    // 本物と同じく、指定した時間帯での日付にする
    Utilities: { formatDate: (d, zone, fmt) => { assert.equal(fmt, 'yyyy-MM-dd'); return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d); } },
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

// ---------- Codex のレビューで足したテスト ----------
const snapshot = sheets => JSON.stringify(Object.keys(sheets).sort().map(k => [k, sheets[k].data]));

for (const [label, bad] of [['空欄', ''], ['__proto__', '__proto__'], ['TEST- だけ', 'TEST-'], ['実在しそうなID', 'REAL-001']]) {
  test('事業所IDが「' + label + '」の行があれば、何も書かずに止める', () => {
    const { ctx, sheets } = load();
    ctx.kichoMenuSample();
    const rc = sheets['証憑'];
    rc.data[3][col(rc, '事業所')] = bad;
    const before = snapshot(sheets);
    assert.throws(() => ctx.kichoMenuRun(), /架空データ/);
    assert.equal(snapshot(sheets), before);
  });
}

test('シートが足りなければ、実行ではシートを作らずに止める', () => {
  const { ctx, sheets } = load();
  ctx.kichoMenuSample();
  delete sheets['処理ログ'];
  const st = sheets['明細・確認'];
  st.data[1][col(st, '事業所')] = 'REAL-001';
  const before = snapshot(sheets);
  assert.throws(() => ctx.kichoMenuRun(), /処理ログ」シートがありません/);
  assert.equal(snapshot(sheets), before);
  assert.equal(sheets['処理ログ'], undefined);
});

test('元のデータを消した行は、古い結果を消し、ログにも出さない', () => {
  const { ctx, sheets } = load();
  ctx.kichoMenuSample();
  ctx.kichoMenuRun();
  const st = sheets['明細・確認'], r = rowOf(st, 'C-20', '明細ID');
  ['事業所', '口座', '明細ID', '利用日', '金額', '摘要'].forEach(h => { st.data[r][col(st, h)] = ''; });
  const logBefore = sheets['処理ログ'].getLastRow();
  ctx.kichoMenuRun();
  ['照合候補', '理由', '科目候補', '科目の根拠', '状態'].forEach(h => assert.equal(st.data[r][col(st, h)], '', h));
  assert.equal(sheets['処理ログ'].getLastRow() - logBefore, 19);
});

test('列と行を並べ替えても、人が書いた4列は残り、結果は事業所＋IDで正しい行に付く', () => {
  const { ctx, sheets } = load();
  ctx.kichoMenuSample();
  const st = sheets['明細・確認'];
  const r5 = rowOf(st, 'C-05', '明細ID');
  const human = { '確認した証憑ID': 'R-05', '確認した科目': '会議費', 'メモ': '打合せ', 'freee取引ID': '' };
  Object.entries(human).forEach(([h, v]) => { st.data[r5][col(st, h)] = v; });
  // 列を逆順に、行も逆順にする
  const n = st.data[0].length;
  for (let i = 0; i < st.data.length; i++) st.data[i] = Array.from({ length: n }, (_, j) => (st.data[i][n - 1 - j] ?? ''));
  const body = st.data.splice(1).reverse(); st.data.push(...body);
  ctx.kichoMenuRun();
  const r = rowOf(st, 'C-05', '明細ID');
  Object.entries(human).forEach(([h, v]) => assert.equal(st.data[r][col(st, h)], v, h));
  assert.equal(st.data[r][col(st, '状態')], '確認済');
  assert.equal(st.data[rowOf(st, 'C-07', '明細ID')][col(st, '照合候補')], 'R-06、R-07');
});

test('日付のセル：GAS と時間帯が違っても、スプレッドシートの時間帯の日付で照合する', () => {
  for (const tz of ['Asia/Tokyo', 'America/Los_Angeles']) {
    const { ctx, sheets } = load(tz);
    ctx.kichoMenuSample();
    const st = sheets['明細・確認'], r = rowOf(st, 'C-13', '明細ID');
    // スプレッドシートの時間帯で 2026-10-16 0:00 の日付セル（C-13 は R-11 と3日差の境界）
    const midnight = { 'Asia/Tokyo': '2026-10-15T15:00:00Z', 'America/Los_Angeles': '2026-10-16T07:00:00Z' }[tz];
    st.data[r][col(st, '利用日')] = new Date(midnight);
    ctx.kichoMenuRun();
    assert.equal(st.data[r][col(st, '照合候補')], 'R-11', tz);
  }
});

test('= で始まる文字は数式にならないよう、先頭に \' を付けて書く', () => {
  const { ctx, sheets } = load();
  ctx.kichoMenuSample();
  const ru = sheets['科目ルール'];
  ru.data[1][col(ru, '勘定科目候補')] = '=1+1'; // AMAZON のルール
  ctx.kichoMenuRun();
  const st = sheets['明細・確認'];
  assert.equal(st.data[rowOf(st, 'C-01', '明細ID')][col(st, '科目候補')], "'=1+1");
});

test('読んだ後に行が動いたら、結果を書かずに止める', () => {
  const { ctx, sheets } = load();
  ctx.kichoMenuSample();
  const st = sheets['明細・確認'], orig = ctx.kichoRun;
  ctx.kichoRun = input => { const t = st.data[1]; st.data[1] = st.data[2]; st.data[2] = t; return orig(input); };
  assert.throws(() => ctx.kichoMenuRun(), /実行中に変更されました/);
  assert.ok(st.data.slice(1).every(r => r[col(st, '状態')] === ''));
  assert.equal(sheets['処理ログ'].getLastRow(), 1);
});

// ---------- Codex の再レビューで足したテスト ----------
test('実行中に金額が書き換わったら、何も書かずに止める', () => {
  const { ctx, sheets } = load();
  ctx.kichoMenuSample();
  const st = sheets['明細・確認'], orig = ctx.kichoRun;
  ctx.kichoRun = input => { st.data[rowOf(st, 'C-01', '明細ID')][col(st, '金額')] = 200; return orig(input); };
  assert.throws(() => ctx.kichoMenuRun(), /実行中に変更されました/);
  assert.ok(st.data.slice(1).every(r => r[col(st, '状態')] === ''));
});

test('実行中に証憑の行が入れ替わったら、明細の結果も書かずに止める（書きかけを残さない）', () => {
  const { ctx, sheets } = load();
  ctx.kichoMenuSample();
  const st = sheets['明細・確認'], rc = sheets['証憑'], orig = ctx.kichoRun;
  ctx.kichoRun = input => { const t = rc.data[1]; rc.data[1] = rc.data[2]; rc.data[2] = t; return orig(input); };
  assert.throws(() => ctx.kichoMenuRun(), /「証憑」が実行中に変更されました/);
  assert.ok(st.data.slice(1).every(r => r[col(st, '状態')] === ''));
  assert.ok(rc.data.slice(1).every(r => r[col(rc, '状態')] === ''));
});

test('確認した証憑IDが数値の 0 でも、確認として扱う', () => {
  const { ctx, sheets } = load();
  ctx.kichoMenuSample();
  const st = sheets['明細・確認'], rc = sheets['証憑'];
  rc.data[rowOf(rc, 'R-05', '証憑ID')][col(rc, '証憑ID')] = 0;
  st.data[rowOf(st, 'C-05', '明細ID')][col(st, '確認した証憑ID')] = 0;
  ctx.kichoMenuRun();
  assert.equal(st.data[rowOf(st, 'C-05', '明細ID')][col(st, '状態')], '確認済');
  assert.match(st.data[rowOf(st, 'C-06', '明細ID')][col(st, '理由')], /確認済のため除外：0/);
});

test('準備：あるシートの見出しが足りなければ、ほかのシートも作らずに止める', () => {
  const { ctx, sheets } = load();
  const ss = ctx.SpreadsheetApp.getActive();
  const st = ss.insertSheet('明細・確認');
  st.getRange(1, 1, 1, 2).setValues([['事業所', '口座']]);
  assert.throws(() => ctx.kichoMenuSetup(), /見出しに/);
  assert.deepEqual(Object.keys(sheets), ['明細・確認']);
});

test('列の順番を変えた空のシートにも、架空データは正しい列に入り、ログも見出しどおりに書く', () => {
  const { ctx, sheets } = load();
  const ss = ctx.SpreadsheetApp.getActive();
  const rc = ss.insertSheet('証憑'), lg = ss.insertSheet('処理ログ');
  const rh = ['証憑ID', '事業所', '発行日', '税込総額', '店名', '確認用リンク', '状態', '照合メモ'];
  const lh = ['ルールの版', '明細ID', '日時', '操作した人', '事業所ID', '証憑ID', 'freee取引ID', '操作結果', 'エラー理由'];
  rc.getRange(1, 1, 1, rh.length).setValues([rh]);
  lg.getRange(1, 1, 1, lh.length).setValues([lh]);
  ctx.kichoMenuSample();
  ctx.kichoMenuRun();
  assert.equal(rc.data[1][col(rc, '事業所')], 'TEST-001');
  assert.equal(rc.data[1][col(rc, '証憑ID')], 'R-01');
  assert.equal(lg.data[1][col(lg, '明細ID')], 'C-01');
  assert.match(lg.data[1][col(lg, 'ルールの版')], /^r-/);
});
