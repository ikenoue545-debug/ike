// 記帳照合（段階0）：照合と科目候補の判定。シート・Drive・freee には触れない。
// GAS と Node（テスト）の両方で同じコードを動かすため、入出力はただの値だけにする。
// 同じ入力（行の順番が違っても）なら、必ず同じ結果を返す。現在時刻や乱数は使わない。

var KICHO_DEFAULTS = {
  dateWindowDays: 3,   // 利用日と発行日の差の上限（前後）
  nameThreshold: 0.5   // 店名・摘要の似ている度合い（0〜1）がこれ未満なら「店名が違う」
};

var KICHO_STATUS = {
  WAITING: '確認待ち',   // 候補が1件。初期版では必ず人が確認する
  CHECK: '要確認',       // 人が判断する（候補なし・複数・競合・店名違い・対象外）
  DONE: '確認済'         // 人が証憑を選んだ行
};

// ---------- 値の整え方 ----------

function kichoNormalizeName(s) {
  var t = String(s == null ? '' : s).normalize('NFKC').toUpperCase();
  t = t.replace(/株式会社|有限会社|合同会社|\(株\)|\(有\)|\(同\)|CO\.?,?\s*LTD\.?|INC\.?/g, '');
  return t.replace(/[\s\-‐−–—_.,:;*'"\/\\()\[\]{}「」『』【】・、。]/g, '');
}

function kichoBigrams(s) {
  var out = [];
  for (var i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
  return out;
}

// 0〜1。片方がもう片方を含めば1、それ以外は2文字ずつの一致率（Dice係数）。
function kichoNameScore(a, b) {
  var x = kichoNormalizeName(a), y = kichoNormalizeName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  var shorter = x.length <= y.length ? x : y, longer = shorter === x ? y : x;
  if (shorter.length >= 2 && longer.indexOf(shorter) >= 0) return 1;
  var bx = kichoBigrams(x), by = kichoBigrams(y);
  if (!bx.length || !by.length) return 0;
  var pool = {}, hit = 0;
  by.forEach(function (g) { pool[g] = (pool[g] || 0) + 1; });
  bx.forEach(function (g) { if (pool[g]) { pool[g]--; hit++; } });
  return Math.round((2 * hit / (bx.length + by.length)) * 100) / 100;
}

// 'YYYY-MM-DD'／'YYYY/MM/DD'／Date を、日付だけの通し番号（日）にする。読めなければ null。
function kichoDayNumber(v) {
  if (v == null || v === '') return null;
  if (Object.prototype.toString.call(v) === '[object Date]') {
    if (isNaN(v.getTime())) return null;
    return Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()) / 86400000;
  }
  var m = String(v).trim().match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})$/);
  if (!m) return null;
  var y = +m[1], mo = +m[2], d = +m[3], t = Date.UTC(y, mo - 1, d), dt = new Date(t);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return t / 86400000;
}

// 数値、または '12,800' '¥12,800' '△3,520' のような文字。読めなければ null。
function kichoAmount(v) {
  // 円未満と、正確に扱えない大きな数は読めない扱い
  if (typeof v === 'number') return Number.isSafeInteger(v) ? v : null;
  var s = String(v == null ? '' : v).normalize('NFKC').replace(/[,\s円¥\\]/g, '');
  if (/^[△▲]/.test(s)) s = '-' + s.slice(1);
  if (!/^-?\d+$/.test(s)) return null;
  var n = parseInt(s, 10);
  return Number.isSafeInteger(n) ? n : null;
}

function kichoYen(n) {
  return String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '円';
}

function kichoCompareId(a, b) {
  a = String(a); b = String(b);
  return a < b ? -1 : a > b ? 1 : 0;
}

// 事業所 → ID → 行の中身 の順に並べる（IDが重複していても、入力の順番に左右されない）
function kichoCompareRow(a, b) {
  return kichoCompareId(a.office, b.office) || kichoCompareId(a.id, b.id) ||
    kichoCompareId(JSON.stringify(kichoRowKey(a)), JSON.stringify(kichoRowKey(b)));
}

function kichoRowKey(r) {
  return [r.account, Object.prototype.toString.call(r.date) === '[object Date]' ? r.date.getTime() : r.date, r.amount, r.memo, r.store, r.confirmedReceiptId].map(function (v) { return v == null ? '' : String(v); });
}

// ---------- 照合 ----------
// statements: [{office, account, id, date, amount, memo, confirmedReceiptId?}]
// receipts:   [{office, id, date, amount, store}]
// 戻り値：{statements: {'事業所|明細ID': 結果}, receipts: {'事業所|証憑ID': 結果}, problems: [...]}
function kichoMatch(statements, receipts, options) {
  var opt = {};
  Object.keys(KICHO_DEFAULTS).forEach(function (k) { opt[k] = KICHO_DEFAULTS[k]; });
  Object.keys(options || {}).forEach(function (k) { opt[k] = options[k]; });

  var problems = [];
  // 内部では「事業所|ID」を鍵にするので、| を含む事業所・IDは受け付けない（別の組み合わせと同じ鍵になるため）
  statements.concat(receipts).forEach(function (r) {
    if (/\|/.test(String(r.office)) || /\|/.test(String(r.id)) || /\|/.test(String(r.confirmedReceiptId == null ? '' : r.confirmedReceiptId))) {
      throw new Error('事業所ID・明細ID・証憑IDに「|」は使えません：' + r.office + ' ' + r.id);
    }
  });
  var st = statements.slice().sort(kichoCompareRow);
  var rc = receipts.slice().sort(kichoCompareRow);

  // 証憑を読み込む。同じ事業所で同じIDが2回あれば、その証憑は使わない。
  var rcByKey = {}, rcSeen = {}, rcResult = {};
  rc.forEach(function (r) {
    var key = r.office + '|' + r.id;
    if (rcSeen[key]) { rcSeen[key].dup = true; return; }
    rcSeen[key] = { r: r, dup: false };
  });
  Object.keys(rcSeen).sort().forEach(function (key) {
    var e = rcSeen[key], r = e.r, day = kichoDayNumber(r.date), amt = kichoAmount(r.amount);
    var bad = e.dup ? '証憑IDが重複しています' : day == null ? '発行日が読めません' : amt == null ? '税込総額が読めません（円未満を含む）' : amt <= 0 ? '税込総額が0円以下' : '';
    rcResult[key] = { id: r.id, office: r.office, status: bad ? KICHO_STATUS.CHECK : '', note: bad, claimedBy: [], confirmedBy: [] };
    if (bad) { problems.push('証憑 ' + r.id + '：' + bad); return; }
    rcByKey[key] = { id: r.id, office: r.office, day: day, amount: amt, store: r.store || '' };
  });

  // 人が確認済の組み合わせ（これは変えない）
  var stResult = {}, stIdSeen = {};
  st.forEach(function (s) {
    var key = s.office + '|' + s.id;
    if (stIdSeen[key]) { stIdSeen[key].dup = true; } else { stIdSeen[key] = { dup: false }; }
  });
  st.forEach(function (s) {
    var c = s.confirmedReceiptId == null ? '' : String(s.confirmedReceiptId).trim();
    if (!c) return;
    var r = rcResult[s.office + '|' + c];
    if (r) r.confirmedBy.push(s.id);
  });

  var pending = [];
  st.forEach(function (s) {
    var key = s.office + '|' + s.id;
    var res = { id: s.id, office: s.office, status: '', candidates: [], reasons: [], candidateText: '', excluded: false };
    if (stResult[key]) { return; }
    stResult[key] = res;
    if (stIdSeen[key].dup) { res.status = KICHO_STATUS.CHECK; res.excluded = true; res.reasons.push('明細IDが重複しています'); problems.push('明細 ' + s.id + '：明細IDが重複しています'); return; }

    var confirmed = s.confirmedReceiptId == null ? '' : String(s.confirmedReceiptId).trim();
    var day = kichoDayNumber(s.date), amt = kichoAmount(s.amount);
    var invalid = day == null ? '利用日が読めません' : amt == null ? '金額が読めません（円未満を含む）' : amt <= 0 ? '返金・マイナス・0円は自動判定の対象外' : '';
    if (invalid) {
      // 確認済の証憑があっても、明細そのものが対象外・読めないなら確認済にしない
      res.status = KICHO_STATUS.CHECK; res.excluded = true; res.reasons.push(invalid);
      if (confirmed) res.reasons.push('確認した証憑 ' + confirmed + ' は、この明細が対象外のため確認済にしていません');
      return;
    }
    if (confirmed) {
      var cr = rcResult[s.office + '|' + confirmed];
      if (!cr) {
        res.status = KICHO_STATUS.CHECK; res.reasons.push('確認した証憑 ' + confirmed + ' が見つかりません（事業所が違う・削除された可能性）');
      } else if (!rcByKey[s.office + '|' + confirmed]) {
        res.status = KICHO_STATUS.CHECK; res.reasons.push('確認した証憑 ' + confirmed + ' に問題があります（' + cr.note + '）');
      } else if (cr.confirmedBy.length > 1) {
        res.status = KICHO_STATUS.CHECK; res.reasons.push('証憑 ' + confirmed + ' が複数の明細で確認済です（' + cr.confirmedBy.join('、') + '）');
      } else {
        res.status = KICHO_STATUS.DONE; res.candidateText = confirmed; res.reasons.push('人が確認した証憑');
      }
      return;
    }


    var excluded = [];
    Object.keys(rcByKey).sort().forEach(function (k) {
      var r = rcByKey[k];
      if (r.office !== s.office || r.amount !== amt) return;
      var diff = Math.abs(r.day - day);
      if (diff > opt.dateWindowDays) return;
      if (rcResult[k].confirmedBy.length) { excluded.push(r.id + '（' + rcResult[k].confirmedBy.join('、') + 'で確認済）'); return; }
      res.candidates.push({ receiptId: r.id, dayDiff: diff, nameScore: kichoNameScore(s.memo, r.store), store: r.store });
    });
    // 並べ方：日付が近い → 店名が似ている → 証憑ID
    res.candidates.sort(function (a, b) {
      return a.dayDiff - b.dayDiff || b.nameScore - a.nameScore || kichoCompareId(a.receiptId, b.receiptId);
    });
    res.candidates.forEach(function (c) { rcResult[s.office + '|' + c.receiptId].claimedBy.push(s.id); });
    if (excluded.length) res.reasons.push('確認済のため除外：' + excluded.join('、'));
    res._amount = amt;
    pending.push(res);
  });

  // 状態を決める（すべての明細の候補が出そろってから、競合を見る）
  pending.forEach(function (res) {
    var cs = res.candidates;
    res.candidateText = cs.map(function (c) { return c.receiptId; }).join('、');
    cs.forEach(function (c) {
      var why = '金額一致 ' + kichoYen(res._amount) + '・日付差 ' + c.dayDiff + '日・店名 ' +
        (c.nameScore >= opt.nameThreshold ? '一致' : '不一致') + '（' + c.nameScore.toFixed(2) + '：' + c.store + '）';
      var rivals = rcResult[res.office + '|' + c.receiptId].claimedBy.filter(function (x) { return x !== res.id; });
      if (rivals.length) why += '・' + rivals.join('、') + ' と競合';
      res.reasons.push(c.receiptId + '：' + why);
    });
    if (!cs.length) {
      res.status = KICHO_STATUS.CHECK;
      res.reasons.unshift('証憑なし（同額で前後' + opt.dateWindowDays + '日以内の証憑がない）');
    } else if (cs.length > 1) {
      res.status = KICHO_STATUS.CHECK; res.reasons.unshift('候補が複数（' + cs.length + '件）');
    } else if (rcResult[res.office + '|' + cs[0].receiptId].claimedBy.length > 1) {
      res.status = KICHO_STATUS.CHECK; res.reasons.unshift('証憑が他の明細と競合');
    } else if (cs[0].nameScore < opt.nameThreshold) {
      res.status = KICHO_STATUS.CHECK; res.reasons.unshift('金額と日付は合うが店名が違う');
    } else {
      res.status = KICHO_STATUS.WAITING; res.reasons.unshift('候補1件（人の確認が必要）');
    }
    delete res._amount;
  });

  // 証憑側の状態
  Object.keys(rcResult).forEach(function (id) {
    var r = rcResult[id];
    if (r.status) return;
    if (r.confirmedBy.length === 1) { r.status = KICHO_STATUS.DONE; r.note = r.confirmedBy[0] + ' で確認済'; }
    else if (r.confirmedBy.length > 1) { r.status = KICHO_STATUS.CHECK; r.note = '複数の明細で確認済（' + r.confirmedBy.join('、') + '）'; }
    else if (!r.claimedBy.length) { r.status = KICHO_STATUS.CHECK; r.note = '明細なし（同額で前後' + opt.dateWindowDays + '日以内の明細がない）'; }
    else if (r.claimedBy.length > 1) { r.status = KICHO_STATUS.CHECK; r.note = '複数の明細の候補（' + r.claimedBy.join('、') + '）'; }
    else { r.status = KICHO_STATUS.WAITING; r.note = r.claimedBy[0] + ' の候補'; }
  });

  return { statements: stResult, receipts: rcResult, problems: problems };
}

// ---------- 科目候補 ----------
// rules: [{office, pattern, account, enabled, updated}]
// 明細の摘要と、照合候補の証憑の店名を、ルールの条件（部分一致）と比べる。
// 合うルールの科目が1種類なら候補、2種類以上なら要確認、なければルールなし。
function kichoSuggestAccount(statement, candidateStores, rules) {
  var texts = [statement.memo].concat(candidateStores || []).map(kichoNormalizeName).filter(String);
  var hits = [];
  rules.forEach(function (r) {
    if (r.office !== statement.office || !kichoRuleEnabled(r.enabled)) return;
    var p = kichoNormalizeName(r.pattern);
    if (!p) return;
    if (texts.some(function (t) { return t.indexOf(p) >= 0; })) hits.push(r);
  });
  var accounts = [];
  hits.forEach(function (r) { if (accounts.indexOf(r.account) < 0) accounts.push(r.account); });
  accounts.sort();
  var basis = hits.map(function (r) { return '「' + r.pattern + '」→' + r.account; }).sort().join('、');
  if (!accounts.length) return { account: '', status: KICHO_STATUS.CHECK, basis: 'ルールなし' };
  if (accounts.length > 1) return { account: accounts.join('／'), status: KICHO_STATUS.CHECK, basis: '科目が複数：' + basis };
  return { account: accounts[0], status: '', basis: basis };
}

function kichoRuleEnabled(v) {
  return v === true || String(v).trim() === '適用' || String(v).trim().toUpperCase() === 'TRUE';
}

// 有効なルールの中身から版（短い指紋）を作る。順番が違っても同じ版になる。
function kichoRuleVersion(rules) {
  var lines = rules.filter(function (r) { return kichoRuleEnabled(r.enabled); })
    .map(function (r) { return [r.office, r.pattern, r.account].join('\t'); }).sort();
  var h = 0x811c9dc5, s = lines.join('\n');
  for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return 'r-' + ('0000000' + h.toString(16)).slice(-8);
}

// ---------- まとめ ----------
// 明細ごとに、照合結果と科目候補を合わせた1行分を返す（シートにそのまま書ける形）。
function kichoRun(input, options) {
  var m = kichoMatch(input.statements, input.receipts, options);
  var storeById = {};
  input.receipts.forEach(function (r) { storeById[r.office + '|' + r.id] = r.store || ''; });
  var rows = input.statements.slice().sort(kichoCompareRow).map(function (s) {
    var r = m.statements[s.office + '|' + s.id];
    var ids = r.status === KICHO_STATUS.DONE ? [r.candidateText] : r.candidates.map(function (c) { return c.receiptId; });
    // 対象外（返金・読めない値・重複ID）には科目候補も出さない。重複IDの行どうしで結果が食い違わないようにするため
    var acc = r.excluded ? { account: '', status: KICHO_STATUS.CHECK, basis: '対象外のため科目候補なし' }
      : kichoSuggestAccount(s, ids.map(function (id) { return storeById[s.office + '|' + id]; }), input.rules || []);
    var status = r.status, reasons = r.reasons.slice();
    if (status === KICHO_STATUS.WAITING && acc.status === KICHO_STATUS.CHECK) {
      status = KICHO_STATUS.CHECK;
      reasons.unshift('科目は人が決める（' + acc.basis + '）');
    }
    return {
      id: s.id, office: s.office, status: status, matchStatus: r.status,
      candidates: r.candidateText, reasons: reasons.join('\n'),
      account: acc.account, accountBasis: acc.basis
    };
  });
  return { rows: rows, receipts: m.receipts, problems: m.problems, ruleVersion: kichoRuleVersion(input.rules || []) };
}

if (typeof module !== 'undefined') {
  module.exports = {
    KICHO_DEFAULTS: KICHO_DEFAULTS, KICHO_STATUS: KICHO_STATUS,
    kichoNormalizeName: kichoNormalizeName, kichoNameScore: kichoNameScore, kichoDayNumber: kichoDayNumber,
    kichoAmount: kichoAmount, kichoMatch: kichoMatch, kichoSuggestAccount: kichoSuggestAccount,
    kichoRuleVersion: kichoRuleVersion, kichoRun: kichoRun
  };
}
