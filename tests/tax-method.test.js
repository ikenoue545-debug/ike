const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { infer, compare } = require('../src/v44/tax-method');

function purchase(fields = {}) {
  return {
    date: '2026-02-03',
    journalId: '1',
    debit: '消耗品費',
    debitAmount: 1000,
    debitTax: '課対仕入１０％',
    credit: '普通預金',
    creditAmount: 1100,
    creditTax: '対象外',
    ...fields
  };
}

function taxLine(fields = {}) {
  return {
    date: '2026-02-03',
    journalId: '1',
    debit: '仮払消費税',
    debitAmount: 100,
    debitTax: '対象外',
    ...fields
  };
}

test('元CSVの方式列と行順の代替配列から税込・税抜を読む', () => {
  for (const [value, method] of [
    ['税込', 'inclusive'], ['内税', 'inclusive'],
    ['税抜', 'exclusive'], ['外税', 'exclusive']
  ]) {
    const sourceFields = [{ header: '消費税経理処理方法', value }];
    const row = purchase({ sourceFields, debitTax: '' });
    for (const result of [
      infer([row]),
      infer([purchase()], { methodColumnValues: [value] })
    ]) {
      assert.equal(result.method, method);
      assert.equal(result.confidence, 'high');
      assert.equal(result.pending, false);
      assert.equal(result.pendingReason, '');
      assert.equal(result.evidence.find(entry => entry.kind === 'explicit-' + method).examples[0].tax, value);
    }
  }
});

test('同じ仕訳の課税仕入と仮払消費税から税抜を推定する', () => {
  const result = infer([purchase(), taxLine()]);
  assert.equal(result.method, 'exclusive');
  assert.equal(result.confidence, 'medium');
  assert.equal(result.pending, false);
  assert.deepEqual(result.evidence.find(entry => entry.kind === 'paired-tax-line'), {
    kind: 'paired-tax-line',
    count: 1,
    examples: [{ date: '2026-02-03', account: '仮払消費税', tax: '対象外', amount: 100 }]
  });
});

test('仮払・仮受消費税の明細がないだけでは税込と判定しない（判定保留）', () => {
  // freee の仕訳帳は税抜経理でも消費税を税額の列に出し、別の明細にしないことがあるため
  const result = infer([purchase({ debitAmount: 1100 })]);
  assert.equal(result.method, 'unknown');
  assert.equal(result.pending, true);
  assert.match(result.pendingReason, /方式は判定しません/);
  const withColumn = infer([purchase({ debitAmount: 1100, sourceFields: [{ column: 5, header: '借方税金額', value: '100' }] })]);
  assert.equal(withColumn.method, 'unknown');
  assert.equal(withColumn.evidence.find(entry => entry.kind === 'tax-amount-column').count, 1);
  assert.match(withColumn.pendingReason, /税額の列はありますが/);
});

test('根拠が競合する場合は混在として判定を保留する', () => {
  for (const result of [
    infer([purchase(), taxLine(), purchase({ journalId: '2', debitAmount: 1100 })]),
    infer([purchase(), purchase()], { methodColumnValues: ['税込', '税抜'] }),
    infer([purchase(), taxLine()], { methodColumnValues: ['税込'] })
  ]) {
    assert.equal(result.method, 'mixed');
    assert.equal(result.pending, true);
    assert.ok(result.pendingReason);
  }
});

test('非課税等しかなければ判定を保留する', () => {
  const result = infer(['非課税仕入', '不課税'].map(debitTax => purchase({ debitTax })));
  assert.equal(result.method, 'unknown');
  assert.equal(result.confidence, 'low');
  assert.equal(result.pending, true);
  assert.ok(result.pendingReason);
  assert.equal(result.evidence.find(entry => entry.kind === 'non-taxable').count, 4);
});

test('空欄の税区分や金額は方式の根拠に数えない', () => {
  const rows = [purchase({ debitTax: ' ', creditTax: '' }),
    purchase({ debitAmount: '', creditTax: undefined })];
  const result = infer(rows, { methodColumnValues: ['', '税込・税抜'] });
  assert.equal(result.method, 'unknown');
  assert.equal(result.pending, true);
  assert.deepEqual(result.evidence, []);
});

test('仕訳番号と日付が一致しても、異なる読込元の明細は対応付けない', () => {
  const result = infer([purchase({ importSource: 'a' }), taxLine({ importSource: 'b' })]);
  assert.equal(result.method, 'unknown');
  assert.equal(result.pending, true);
  assert.equal(result.evidence.find(entry => entry.kind === 'unpaired-tax-line').count, 1);
});

test('根拠の件数を保持し、例は種類ごとに5件に収める', () => {
  const rows = Array.from({ length: 7 }, (_, index) => purchase({ journalId: String(index) }));
  const evidence = infer(rows).evidence.find(entry => entry.kind === 'taxable-without-tax-line');
  assert.equal(evidence.count, 7);
  assert.equal(evidence.examples.length, 5);
});

test('同じ仕訳かどうかあいまいな行（journalAmbiguous）は、明細の組み合わせで税抜と推定しない', () => {
  const result = infer([purchase({ journalAmbiguous: true }), taxLine({ journalAmbiguous: true })]);
  assert.equal(result.method, 'unknown');
  assert.equal(result.pending, true);
  assert.match(result.pendingReason, /あいまい/);
});

test('仮払消費税の明細がある仕訳に、税額の列だけの仕訳が加わっても「混在」にしない', () => {
  const column = [{ column: 5, header: '借方税金額', value: '100' }];
  const result = infer([purchase(), taxLine(), purchase({ journalId: '2', debitAmount: 1100, sourceFields: column })]);
  assert.equal(result.method, 'exclusive');
  assert.equal(result.pending, false);
  assert.match(result.reasons.join(''), /税額の列だけで方式を判定できない明細/);
});

test('会社設定との一致・差あり・判定保留を返す', () => {
  const inferred = infer([purchase()], { methodColumnValues: ['税込'] });
  assert.match(compare(inferred, 'inclusive').message, /一致/);
  assert.equal(compare(inferred, 'inclusive').status, 'agree');
  assert.equal(compare(inferred, 'exclusive').status, 'difference');
  for (const setting of [undefined, 'unknown']) {
    assert.equal(compare(inferred, setting).status, 'pending');
    assert.match(compare(inferred, setting).message, /未設定/);
  }
  for (const result of [infer([]), infer([purchase(), taxLine(), purchase({ journalId: '2' })])]) {
    assert.deepEqual(compare(result, 'inclusive'), { status: 'pending', message: result.pendingReason });
  }
});

test('実フィクスチャの仕訳帳では経理方式を判定保留にする', () => {
  const csv = readFileSync(join(__dirname, 'fixtures/journal-2026.csv'), 'utf8');
  // このフィクスチャには引用フィールドがないため、カンマで分割できる。
  assert.ok(!csv.includes('"'));
  const [header, ...lines] = csv.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  const columns = header.split(',');
  const rows = lines.map(line => {
    const cells = line.split(',');
    const get = name => cells[columns.indexOf(name)];
    const amount = name => get(name) === '' ? null : Number(get(name));
    return {
      date: get('取引日').replaceAll('/', '-'),
      journalId: get('伝票番号'),
      debit: get('借方勘定科目'),
      debitAmount: amount('借方金額'),
      debitTax: get('借方税区分'),
      credit: get('貸方勘定科目'),
      creditAmount: amount('貸方金額'),
      creditTax: get('貸方税区分')
    };
  });
  // 方式列がなく、全201行の借方・貸方税区分が空欄。未払消費税の計上だけでは方式を判定できない。
  assert.equal(rows.length, 201);
  const result = infer(rows);
  assert.equal(result.method, 'unknown');
  assert.equal(result.pending, true);
  assert.deepEqual(result.evidence, []);
});
