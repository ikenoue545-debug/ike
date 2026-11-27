// node --test kicho/tests/
// 段階0：架空データで、照合候補・要確認・科目候補・再実行を確かめる。
'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');

// GAS と同じく、.gs ファイルを1つの場所にまとめて読み込む（module.exports には頼らない）
function load() {
  const ctx = { console }; vm.createContext(ctx);
  for (const f of ['matching.gs', 'sample.gs']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'gas', f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}
const G = load();
const sample = () => JSON.parse(JSON.stringify(G.kichoSampleData()));
const run = (data, opt) => JSON.parse(JSON.stringify(G.kichoRun(data, opt)));
const row = (out, id) => out.rows.find(r => r.id === id);
const rc = (out, id) => out.receipts['TEST-001|' + id];
const WAIT = '確認待ち', CHECK = '要確認', DONE = '確認済';

test('架空データ20件：状態の内訳', () => {
  const out = run(sample());
  assert.equal(out.rows.length, 20);
  const by = {};
  out.rows.forEach(r => { by[r.status] = (by[r.status] || []).concat(r.id); });
  assert.deepEqual(by[WAIT], ['C-01', 'C-02', 'C-03', 'C-12', 'C-14', 'C-16', 'C-17', 'C-18', 'C-19', 'C-20']);
  assert.deepEqual(by[CHECK], ['C-04', 'C-05', 'C-06', 'C-07', 'C-08', 'C-09', 'C-10', 'C-11', 'C-13', 'C-15']);
  assert.equal(by[DONE], undefined);
  assert.deepEqual(out.problems, []);
});

test('自動で確定しない：どの行も「確認済」にならず、候補1件でも確認待ち', () => {
  const out = run(sample());
  assert.ok(out.rows.every(r => r.status !== DONE));
  const c01 = row(out, 'C-01');
  assert.equal(c01.status, WAIT);
  assert.equal(c01.candidates, 'R-01');
  assert.match(c01.reasons, /候補1件（人の確認が必要）/);
  assert.match(c01.reasons, /金額一致 3,520円・日付差 0日・店名 一致/);
  assert.equal(c01.account, '消耗品費');
});

test('正常：半角カナの摘要と、店名の「株式会社」の有無を同じ店とみなす', () => {
  const out = run(sample());
  assert.equal(row(out, 'C-02').status, WAIT);
  assert.equal(row(out, 'C-02').candidates, 'R-02');
  assert.equal(row(out, 'C-14').candidates, 'R-12');
  assert.equal(G.kichoNameScore('さくらインターネット', 'さくらインターネット株式会社'), 1);
  assert.ok(G.kichoNameScore('ｽﾀｰﾊﾞｯｸｽ ｼﾌﾞﾔ', 'スターバックス 渋谷店') >= 0.5);
});

test('同額複数：同じ金額の証憑が2枚あれば要確認、日付の近い順に並べる', () => {
  const r = row(run(sample()), 'C-07');
  assert.equal(r.status, CHECK);
  assert.equal(r.candidates, 'R-06、R-07');
  assert.match(r.reasons, /^候補が複数（2件）/);
});

test('日付ずれ：2日は候補、3日は境界で候補、6日は候補なし', () => {
  const out = run(sample());
  assert.equal(row(out, 'C-04').candidates, 'R-04');
  assert.match(row(out, 'C-04').reasons, /日付差 2日/);
  assert.equal(row(out, 'C-13').candidates, 'R-11');
  assert.match(row(out, 'C-13').reasons, /日付差 3日/);
  const c08 = row(out, 'C-08');
  assert.equal(c08.status, CHECK);
  assert.equal(c08.candidates, '');
  assert.match(c08.reasons, /証憑なし/);
  assert.match(rc(out, 'R-08').note, /明細なし/);
});

test('日付ずれ：前後の幅は変えられる（7日にすれば C-08 も候補になる）', () => {
  const out = run(sample(), { dateWindowDays: 7 });
  assert.equal(row(out, 'C-08').candidates, 'R-08');
  assert.equal(row(out, 'C-08').status, WAIT);
});

test('日付ずれ：月またぎ・年またぎでも日数を正しく数える', () => {
  assert.equal(G.kichoDayNumber('2026-11-01') - G.kichoDayNumber('2026-10-31'), 1);
  assert.equal(G.kichoDayNumber('2027-01-01') - G.kichoDayNumber('2026/12/30'), 2);
  assert.equal(G.kichoDayNumber('2026-02-30'), null);
});

test('証憑競合：1枚の証憑を2つの明細が取り合えば、両方とも要確認', () => {
  const out = run(sample());
  for (const id of ['C-05', 'C-06']) {
    const r = row(out, id);
    assert.equal(r.status, CHECK);
    assert.equal(r.candidates, 'R-05');
    assert.match(r.reasons, /^証憑が他の明細と競合/);
  }
  assert.match(row(out, 'C-05').reasons, /C-06 と競合/);
  assert.equal(rc(out, 'R-05').status, CHECK);
  assert.match(rc(out, 'R-05').note, /複数の明細の候補（C-05、C-06）/);
});

test('証憑の使い回し：人が C-05 に R-05 を確認したら、C-06 の候補から外す', () => {
  const d = sample();
  d.statements.find(s => s.id === 'C-05').confirmedReceiptId = 'R-05';
  const out = run(d);
  assert.equal(row(out, 'C-05').status, DONE);
  const c06 = row(out, 'C-06');
  assert.equal(c06.status, CHECK);
  assert.equal(c06.candidates, '');
  assert.match(c06.reasons, /証憑なし/);
  assert.match(c06.reasons, /確認済のため除外：R-05（C-05で確認済）/);
  assert.equal(rc(out, 'R-05').status, DONE);
});

test('証憑の使い回し：同じ証憑を2つの明細で確認済にしたら、両方とも要確認', () => {
  const d = sample();
  d.statements.find(s => s.id === 'C-05').confirmedReceiptId = 'R-05';
  d.statements.find(s => s.id === 'C-06').confirmedReceiptId = 'R-05';
  const out = run(d);
  assert.equal(row(out, 'C-05').status, CHECK);
  assert.equal(row(out, 'C-06').status, CHECK);
  assert.match(row(out, 'C-06').reasons, /複数の明細で確認済/);
  assert.equal(rc(out, 'R-05').status, CHECK);
});

test('確認した証憑が見つからない（別事業所・削除）ときは要確認', () => {
  const d = sample();
  d.statements.find(s => s.id === 'C-09').confirmedReceiptId = 'R-99';
  assert.equal(row(run(d), 'C-09').status, CHECK);
});

test('金額だけでは確定しない：金額と日付が合っても店名が違えば要確認', () => {
  const r = row(run(sample()), 'C-10');
  assert.equal(r.status, CHECK);
  assert.equal(r.candidates, 'R-09');
  assert.match(r.reasons, /^金額と日付は合うが店名が違う/);
});

test('証憑なし・明細なし', () => {
  const out = run(sample());
  assert.equal(row(out, 'C-09').status, CHECK);
  assert.match(row(out, 'C-09').reasons, /証憑なし/);
  assert.equal(rc(out, 'R-19').status, CHECK);
  assert.match(rc(out, 'R-19').note, /明細なし/);
});

test('返金・マイナスは自動判定の対象外（同額の証憑があっても候補にしない）', () => {
  const r = row(run(sample()), 'C-11');
  assert.equal(r.status, CHECK);
  assert.equal(r.candidates, '');
  assert.match(r.reasons, /返金・マイナス・0円は自動判定の対象外/);
});

test('別の事業所の証憑は候補にしない', () => {
  const d = sample();
  d.receipts.push({ office: 'TEST-002', id: 'R-90', date: '2026-10-11', amount: 33000, store: 'ADOBE' });
  assert.equal(row(run(d), 'C-09').candidates, '');
});

test('科目：ルールが1つなら候補、同じ店で科目が2つなら要確認、なければルールなし', () => {
  const out = run(sample());
  assert.equal(row(out, 'C-18').account, '荷造運賃'); // TEST-002 の「外注費」は使わない
  const c04 = row(out, 'C-04');
  assert.equal(c04.status, CHECK);
  assert.equal(c04.account, '工具器具備品／消耗品費');
  assert.match(c04.reasons, /^科目は人が決める（科目が複数/);
  const c15 = row(out, 'C-15');
  assert.equal(c15.status, CHECK);
  assert.equal(c15.account, '');
  assert.equal(c15.accountBasis, 'ルールなし');
});

test('科目：無効のルールは使わない', () => {
  const r = row(run(sample()), 'C-01');
  assert.equal(r.account, '消耗品費');
  assert.doesNotMatch(r.accountBasis, /工具器具備品/);
});

test('再実行：同じ入力なら、同じ結果（2回目も、行の順番を変えても）', () => {
  const a = run(sample()), b = run(sample());
  assert.deepEqual(a, b);
  const d = sample();
  d.statements.reverse(); d.receipts.reverse(); d.rules.reverse();
  assert.deepEqual(run(d), a);
});

test('再実行：入力を書き換えない', () => {
  const d = sample(), before = JSON.stringify(d);
  G.kichoRun(d);
  assert.equal(JSON.stringify(d), before);
});

test('ルールの版：有効なルールの中身で決まり、無効なルールや順番では変わらない', () => {
  const d = sample(), v = G.kichoRuleVersion(d.rules);
  assert.match(v, /^r-[0-9a-f]{8}$/);
  assert.equal(G.kichoRuleVersion(d.rules.slice().reverse()), v);
  d.rules.find(r => r.enabled === '無効').account = '別の科目';
  assert.equal(G.kichoRuleVersion(d.rules), v);
  d.rules[0].account = '雑費';
  assert.notEqual(G.kichoRuleVersion(d.rules), v);
});

test('読めない値・重複IDは要確認にして、成功扱いにしない', () => {
  const d = sample();
  d.statements.find(s => s.id === 'C-01').date = '10月1日';
  d.statements.find(s => s.id === 'C-02').amount = 'abc';
  d.receipts.push({ office: 'TEST-001', id: 'R-03', date: '2026-10-03', amount: 15400, store: 'JR東日本' });
  const out = run(d);
  assert.match(row(out, 'C-01').reasons, /利用日が読めません/);
  assert.match(row(out, 'C-02').reasons, /金額が読めません/);
  assert.equal(row(out, 'C-03').status, CHECK); // 重複した証憑IDは使わない
  assert.ok(out.problems.some(p => /R-03：証憑IDが重複/.test(p)));
});

test('値の読み方：日付オブジェクト・カンマ付き金額・全角', () => {
  assert.equal(G.kichoDayNumber(new Date(2026, 9, 1)), G.kichoDayNumber('2026-10-01'));
  assert.equal(G.kichoAmount('¥12,800'), 12800);
  assert.equal(G.kichoAmount('１２，８００円'), 12800);
  assert.equal(G.kichoAmount('△3,520'), -3520);
  assert.equal(G.kichoAmount(''), null);
});

// ---------- Codex のレビューで足したテスト ----------
const O = 'TEST-001';
const S = (id, date, amount, memo, extra) => Object.assign({ office: O, account: 'カード', id, date, amount, memo }, extra || {});
const R = (id, date, amount, store, office) => ({ office: office || O, id, date, amount, store });
const mini = (statements, receipts, rules) => ({ statements, receipts, rules: rules || [] });
const perms = a => a.length <= 1 ? [a] : a.flatMap((x, i) => perms(a.slice(0, i).concat(a.slice(i + 1))).map(p => [x].concat(p)));

test('同額複数：同じ日・同じ金額の証憑3枚（店名の点数が同じもの2枚と違う店1枚）', () => {
  const st = [S('S1', '2026-10-10', 1000, 'カフェA')];
  const rcs = [R('R3', '2026-10-10', 1000, 'カフェA'), R('R1', '2026-10-10', 1000, 'カフェA'), R('R2', '2026-10-10', 1000, '書店B')];
  const outs = perms(rcs).map(p => run(mini(st, p)));
  outs.forEach(o => assert.deepEqual(o, outs[0]));
  const r = outs[0].rows[0];
  assert.equal(r.status, CHECK);
  assert.equal(r.candidates, 'R1、R3、R2'); // 店名の点数が同じなら証憑ID順、点数の低いものは後
  assert.match(r.reasons, /^候補が複数（3件）/);
});

test('日付の境界：年をまたいで前後3日は候補、4日は候補外', () => {
  const out = run(mini([S('S1', '2027-01-01', 500, '店')], [
    R('M4', '2026-12-28', 500, '店'), R('M3', '2026-12-29', 500, '店'), R('P3', '2027-01-04', 500, '店'), R('P4', '2027-01-05', 500, '店')]));
  assert.equal(out.rows[0].candidates, 'M3、P3');
  assert.match(out.receipts[O + '|M4'].note, /明細なし/);
  assert.match(out.receipts[O + '|P4'].note, /明細なし/);
});

test('競合と使い回し：S1→{R1,R2}、S2→{R1}。S1 に R1 を確認したら R2 は明細なしになる', () => {
  const st = [S('S1', '2026-10-10', 800, '店'), S('S2', '2026-10-11', 800, '店')];
  const rcs = [R('R1', '2026-10-10', 800, '店'), R('R2', '2026-10-08', 800, '店')];
  let out = run(mini(st, rcs));
  assert.equal(row(out, 'S1').status, CHECK);
  assert.equal(row(out, 'S2').status, CHECK);
  assert.equal(out.receipts[O + '|R1'].status, CHECK);
  assert.match(out.receipts[O + '|R1'].note, /S1、S2/);
  st[0].confirmedReceiptId = 'R1';
  out = run(mini(st, rcs));
  assert.equal(row(out, 'S1').status, DONE);
  assert.equal(out.receipts[O + '|R1'].status, DONE);
  // S2 は R2（日付差3日）だけが残る
  assert.equal(row(out, 'S2').candidates, 'R2');
  assert.equal(row(out, 'S2').matchStatus, WAIT); // 照合は確認待ち（科目ルールがないので行の状態は要確認）
  assert.equal(row(out, 'S2').status, CHECK);
});

test('事業所の分離：2つの事業所で同じ明細ID・証憑IDでも、確認・ルールが混ざらず順番にも左右されない', () => {
  const T2 = 'TEST-002';
  const st = [S('S', '2026-10-10', 700, 'アマゾン', { confirmedReceiptId: 'R' }), Object.assign(S('S', '2026-10-10', 700, 'アマゾン'), { office: T2 })];
  const rcs = [R('R', '2026-10-10', 700, 'アマゾン'), R('R', '2026-10-10', 700, 'アマゾン', T2)];
  const rules = [{ office: O, pattern: 'アマゾン', account: '消耗品費', enabled: '適用' }, { office: T2, pattern: 'アマゾン', account: '事務用品費', enabled: '適用' }];
  const a = run(mini(st, rcs, rules)), b = run(mini(st.slice().reverse(), rcs.slice().reverse(), rules.slice().reverse()));
  assert.deepEqual(a, b);
  assert.deepEqual(a.rows.map(r => [r.office, r.status, r.account]), [[O, DONE, '消耗品費'], [T2, WAIT, '事務用品費']]);
  assert.equal(a.receipts[T2 + '|R'].status, WAIT);
});

test('同じ事業所で明細IDが重複：両方要確認、科目候補も出さず、順番で結果が変わらない', () => {
  const st = [S('S', '2026-10-10', 300, 'Amazon'), S('S', '2026-10-12', 300, 'JR')];
  const rules = [{ office: O, pattern: 'AMAZON', account: '消耗品費', enabled: '適用' }, { office: O, pattern: 'JR', account: '旅費交通費', enabled: '適用' }];
  const a = run(mini(st, [], rules)), b = run(mini(st.slice().reverse(), [], rules));
  assert.deepEqual(a, b);
  a.rows.forEach(r => { assert.equal(r.status, CHECK); assert.equal(r.account, ''); assert.match(r.reasons, /明細IDが重複/); });
});

test('確認した証憑が重複IDなど問題のある証憑なら、確認済にせず要確認', () => {
  const out = run(mini([S('S', '2026-10-10', 300, '店', { confirmedReceiptId: 'R' })],
    [R('R', '2026-10-10', 300, '店'), R('R', '2026-10-10', 300, '店')]));
  assert.equal(out.rows[0].status, CHECK);
  assert.match(out.rows[0].reasons, /確認した証憑 R に問題があります（証憑IDが重複/);
});

test('円未満を含む金額は一致とみなさず、読めない値にする', () => {
  const out = run(mini([S('S', '2026-10-10', 100, '店')], [R('R', '2026-10-10', 100.4, '店')]));
  assert.equal(out.rows[0].candidates, '');
  assert.equal(out.receipts[O + '|R'].status, CHECK);
  assert.match(out.receipts[O + '|R'].note, /円未満/);
  assert.equal(G.kichoAmount(100.4), null);
  assert.equal(G.kichoAmount('100.4'), null);
});

test('返金：マイナスの証憑があっても候補にせず、科目候補も出さない', () => {
  const rules = [{ office: O, pattern: 'AMAZON', account: '消耗品費', enabled: '適用' }];
  const out = run(mini([S('S', '2026-10-10', -100, 'Amazon 返品')], [R('R', '2026-10-10', -100, 'Amazon')], rules));
  const r = out.rows[0];
  assert.equal(r.status, CHECK);
  assert.equal(r.candidates, '');
  assert.equal(r.account, '');
  assert.equal(r.accountBasis, '対象外のため科目候補なし');
  assert.match(out.receipts[O + '|R'].note, /0円以下/);
  assert.deepEqual(out.receipts[O + '|R'].claimedBy, []);
  assert.equal(row(run(sample()), 'C-11').account, ''); // 架空データの返金行も同じ
});

// ---------- Codex の再レビューで足したテスト ----------
test('返金の明細に証憑を確認しても、確認済にせず科目候補も出さない', () => {
  const rules = [{ office: O, pattern: 'SHOP', account: '消耗品費', enabled: '適用' }];
  const out = run(mini([S('S', '2026-10-10', -100, 'Shop', { confirmedReceiptId: 'R' })], [R('R', '2026-10-10', 100, 'Shop')], rules));
  const r = out.rows[0];
  assert.equal(r.status, CHECK);
  assert.equal(r.account, '');
  assert.match(r.reasons, /この明細が対象外のため確認済にしていません/);
});

test('事業所ID・明細ID・証憑IDに「|」があれば、取り違えないよう止める', () => {
  assert.throws(() => G.kichoRun(mini([S('S', '2026-10-10', 100, '店', { office: 'TEST-A|B', confirmedReceiptId: 'R' })],
    [R('B|R', '2026-10-10', 100, '店', 'TEST-A')])), /「\|」は使えません/);
});

test('正確に扱えない大きな金額は読めない値にする', () => {
  assert.equal(G.kichoAmount('9007199254740993'), null);
  assert.equal(G.kichoAmount(9007199254740992), null);
  const out = run(mini([S('S', '2026-10-10', '9007199254740992', '店')], [R('R', '2026-10-10', '9007199254740993', '店')]));
  assert.equal(out.rows[0].candidates, '');
  assert.match(out.rows[0].reasons, /金額が読めません/);
});
