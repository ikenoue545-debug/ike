// 記帳照合（段階0）：スプレッドシートとのやりとり。
// 外部への通信（Drive・freee・AI）はしない。読むのも書くのも、このスプレッドシートの中だけ。
// 判定は matching.gs、架空データは sample.gs。

// 段階0は架空データだけで動かす。事業所IDがこの文字で始まらない行があれば、何もせず止める。
var KICHO_TEST_OFFICE_PREFIX = 'TEST-';

var KICHO_SHEETS = {
  receipts: { name: '証憑', header: ['事業所', '証憑ID', '発行日', '税込総額', '店名', '確認用リンク', '状態', '照合メモ'] },
  statements: { name: '明細・確認', header: ['事業所', '口座', '明細ID', '利用日', '金額', '摘要',
    '照合候補', '理由', '科目候補', '科目の根拠', '状態',
    '確認した証憑ID', '確認した科目', 'メモ', 'freee取引ID'] },
  rules: { name: '科目ルール', header: ['事業所', '店名・摘要の条件', '勘定科目候補', '適用／無効', '更新日'] },
  log: { name: '処理ログ', header: ['日時', '操作した人', '事業所ID', '明細ID', '証憑ID', 'freee取引ID', '操作結果', 'エラー理由', 'ルールの版'] }
};
// ツールが書き換えるのはこの列だけ。人が書く列（確認した証憑ID・確認した科目・メモ・freee取引ID）には触れない。
var KICHO_OUTPUT_COLUMNS = {
  statements: ['照合候補', '理由', '科目候補', '科目の根拠', '状態'],
  receipts: ['状態', '照合メモ']
};

function onOpen() {
  SpreadsheetApp.getUi().createMenu('記帳照合（試作）')
    .addItem('照合と科目候補を出す', 'kichoMenuRun')
    .addSeparator()
    .addItem('シートを用意する', 'kichoMenuSetup')
    .addItem('架空データを入れる（空のときだけ）', 'kichoMenuSample')
    .addToUi();
}

function kichoMenuSetup() {
  kichoWithLock_(function () {
    kichoEnsureSheets_(SpreadsheetApp.getActive(), true);
    SpreadsheetApp.getActive().toast('シートを用意しました', '記帳照合', 5);
  });
}

function kichoMenuSample() {
  kichoWithLock_(kichoLoadSample_);
}

function kichoLoadSample_() {
  var ss = SpreadsheetApp.getActive();
  kichoEnsureSheets_(ss, true);
  ['receipts', 'statements', 'rules'].forEach(function (k) {
    if (ss.getSheetByName(KICHO_SHEETS[k].name).getLastRow() > 1) {
      throw new Error('「' + KICHO_SHEETS[k].name + '」にデータがあるため、架空データを入れませんでした');
    }
  });
  var d = kichoSampleData();
  kichoAppend_(ss, 'receipts', d.receipts.map(function (r) { return [r.office, r.id, r.date, r.amount, r.store, '', '', '']; }));
  kichoAppend_(ss, 'statements', d.statements.map(function (s) {
    return [s.office, s.account, s.id, s.date, s.amount, s.memo, '', '', '', '', '', '', '', '', ''];
  }));
  kichoAppend_(ss, 'rules', d.rules.map(function (r) { return [r.office, r.pattern, r.account, r.enabled, r.updated]; }));
  ss.toast('架空データを入れました', '記帳照合', 5);
}

function kichoMenuRun() {
  kichoWithLock_(kichoRun_);
}

function kichoRun_() {
    var ss = SpreadsheetApp.getActive();
    kichoEnsureSheets_(ss, false); // 実行ではシートを作らない（足りなければ、何も書かずに止める）
    var tz = ss.getSpreadsheetTimeZone();
    var st = kichoReadTable_(ss, 'statements', tz), rc = kichoReadTable_(ss, 'receipts', tz), ru = kichoReadTable_(ss, 'rules', tz);

    // 書き込む前に、すべての行の事業所IDを確かめる（空欄も止める）
    var notTest = [];
    st.rows.concat(rc.rows, ru.rows).forEach(function (r) {
      var o = String(r['事業所']).trim();
      if (o.indexOf(KICHO_TEST_OFFICE_PREFIX) !== 0 || o.length === KICHO_TEST_OFFICE_PREFIX.length) {
        var label = (o || '（空欄）') + '：' + r._sheet + ' ' + r._row + '行目';
        if (notTest.indexOf(label) < 0) notTest.push(label);
      }
    });
    if (notTest.length) {
      throw new Error('段階0は架空データ（事業所IDが ' + KICHO_TEST_OFFICE_PREFIX + ' で始まるもの）だけで動きます。対象外：' + notTest.slice(0, 10).join('、'));
    }

    var input = {
      statements: st.rows.map(function (r) {
        return { office: String(r['事業所']), account: r['口座'], id: String(r['明細ID']), date: r['利用日'],
          amount: r['金額'], memo: r['摘要'], confirmedReceiptId: String(r['確認した証憑ID'] || '') };
      }),
      receipts: rc.rows.map(function (r) {
        return { office: String(r['事業所']), id: String(r['証憑ID']), date: r['発行日'], amount: r['税込総額'], store: r['店名'] };
      }),
      rules: ru.rows.map(function (r) {
        return { office: String(r['事業所']), pattern: r['店名・摘要の条件'], account: r['勘定科目候補'], enabled: r['適用／無効'] };
      })
    };
    var out = kichoRun(input);

    var byStatement = {};
    out.rows.forEach(function (r) { byStatement[r.office + '|' + r.id] = r; });
    kichoWriteOutputs_(st, 'statements', function (r) {
      var o = byStatement[String(r['事業所']) + '|' + String(r['明細ID'])];
      return o ? { '照合候補': o.candidates, '理由': o.reasons, '科目候補': o.account, '科目の根拠': o.accountBasis, '状態': o.status } : null;
    });
    kichoWriteOutputs_(rc, 'receipts', function (r) {
      var o = out.receipts[String(r['事業所']) + '|' + String(r['証憑ID'])];
      return o ? { '状態': o.status, '照合メモ': o.note } : null;
    });

    // 処理ログ：明細ごとに1行。認証情報や証憑の本文は書かない。
    var now = new Date(), who = Session.getActiveUser().getEmail() || '（不明）';
    var log = out.rows.map(function (o) {
      var check = o.status === KICHO_STATUS.CHECK;
      return [now, who, o.office, o.id, o.candidates, '', '候補表示：' + o.status, check ? o.reasons.split('\n')[0] : '', out.ruleVersion].map(kichoCellText_);
    });
    out.problems.forEach(function (p) { log.push([now, who, '', '', '', '', '入力の問題', p, out.ruleVersion].map(kichoCellText_)); });
    kichoAppend_(ss, 'log', log);

    var count = {};
    out.rows.forEach(function (o) { count[o.status] = (count[o.status] || 0) + 1; });
    ss.toast(Object.keys(count).map(function (k) { return k + ' ' + count[k] + '件'; }).join('　'), '照合しました（ルールの版 ' + out.ruleVersion + '）', 10);
}

function kichoWithLock_(fn) {
  var lock = LockService.getDocumentLock();
  if (!lock.tryLock(10000)) throw new Error('ほかの人が実行中です。少し待ってからやり直してください');
  try {
    fn();
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

// ---------- 下回り ----------

function kichoEnsureSheets_(ss, create) {
  Object.keys(KICHO_SHEETS).forEach(function (k) {
    var def = KICHO_SHEETS[k], sh = ss.getSheetByName(def.name);
    if (!sh && !create) throw new Error('「' + def.name + '」シートがありません。メニューの「シートを用意する」を先に実行してください');
    if (!sh) {
      sh = ss.insertSheet(def.name);
      sh.getRange(1, 1, 1, def.header.length).setValues([def.header]).setFontWeight('bold');
      sh.setFrozenRows(1);
      return;
    }
    var have = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(String);
    var missing = def.header.filter(function (h) { return have.indexOf(h) < 0; });
    if (missing.length) throw new Error('「' + def.name + '」の見出しに ' + missing.join('、') + ' がありません');
  });
}

// 見出しの名前で列を探す（列の並べ替えに強くする）
// 日付のセルは、スプレッドシートの時間帯で 'yyyy-MM-dd' の文字にしてから判定に渡す
// （GAS とスプレッドシートの時間帯が違っても、日付が1日ずれないようにする）。
// ツールが書く列だけが残っている行（元のデータを消した行）は、入力として読まない。
function kichoReadTable_(ss, key, tz) {
  var def = KICHO_SHEETS[key], sh = ss.getSheetByName(def.name), outputs = KICHO_OUTPUT_COLUMNS[key] || [];
  var values = sh.getDataRange().getValues(), header = values[0].map(String), rows = [];
  for (var i = 1; i < values.length; i++) {
    var o = { _row: i + 1, _sheet: def.name }, hasInput = false;
    header.forEach(function (h, j) {
      if (!h) return;
      var v = values[i][j];
      if (Object.prototype.toString.call(v) === '[object Date]') v = Utilities.formatDate(v, tz, 'yyyy-MM-dd');
      o[h] = v;
      if (outputs.indexOf(h) < 0 && v !== '') hasInput = true;
    });
    if (hasInput) rows.push(o);
  }
  return { sheet: sh, header: header, rows: rows, lastRow: sh.getLastRow(), idHeader: key === 'receipts' ? '証憑ID' : key === 'statements' ? '明細ID' : '' };
}

// 出力の列だけを、列ごとにまとめて書く。表にない行（空行など）は空にする。
function kichoWriteOutputs_(table, key, pick) {
  var last = table.sheet.getLastRow();
  if (last < 2) return;
  // 読んだ後に行の並べ替え・挿入があれば、結果が別の行に付いてしまうので書かずに止める
  var header = table.sheet.getRange(1, 1, 1, table.sheet.getLastColumn()).getValues()[0].map(String);
  if (header.join('\t') !== table.header.join('\t')) throw new Error('「' + table.sheet.getName() + '」の列が実行中に変わりました。もう一度実行してください');
  var oCol = header.indexOf('事業所'), iCol = header.indexOf(table.idHeader);
  var now = table.sheet.getRange(1, 1, last, header.length).getValues();
  var byRow = {};
  table.rows.forEach(function (r) {
    var cur = now[r._row - 1] || [];
    if (String(cur[oCol]) !== String(r['事業所']) || String(cur[iCol]) !== String(r[table.idHeader])) {
      throw new Error('「' + table.sheet.getName() + '」の行が実行中に動きました（' + r._row + '行目）。もう一度実行してください');
    }
    byRow[r._row] = pick(r);
  });
  if (last !== table.lastRow) throw new Error('「' + table.sheet.getName() + '」の行数が実行中に変わりました。もう一度実行してください');
  KICHO_OUTPUT_COLUMNS[key].forEach(function (h) {
    var col = header.indexOf(h) + 1, vals = [];
    for (var row = 2; row <= last; row++) {
      var o = byRow[row];
      vals.push([kichoCellText_(o && o[h] != null ? o[h] : '')]);
    }
    table.sheet.getRange(2, col, vals.length, 1).setValues(vals);
  });
}

// = + - @ で始まる文字は、数式として解釈されないように先頭に ' を付ける
function kichoCellText_(v) {
  return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v;
}

function kichoAppend_(ss, key, rows) {
  if (!rows.length) return;
  var sh = ss.getSheetByName(KICHO_SHEETS[key].name);
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

