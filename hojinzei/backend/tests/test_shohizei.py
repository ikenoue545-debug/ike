"""消費税の計算のテスト。数値はすべて架空。期待値の計算過程をコメントに書く。

根拠：国税庁タックスアンサー No.6383（売上税額）、No.6391（仕入税額）、No.6505（簡易課税）、
令和８年度税制改正特集（経過措置・2割特例）。
"""
from __future__ import annotations

from datetime import date

from taxengine.model import Period
from taxengine.shohizei import (ShohizeiInput, SimplifiedEligibility, TaxTxn, TwoTenthsEligibility, compute_shohizei,
                                net_from_gross, tax_from_gross)

P = Period(date(2026, 4, 1), date(2027, 3, 31))
D = date(2026, 6, 30)


def cell(r, line):
    return r.cells[f'shz:{line}:value']['value']


def codes(r):
    return {f['code'] for f in r.findings}


def base_txns():
    return [
        TaxTxn(D, 'sales', 11_000_000, 'standard', tax=1_000_000),
        TaxTxn(D, 'sales', 1_080_000, 'reduced', tax=80_000),
        TaxTxn(D, 'sales_return', 110_000, 'standard', tax=10_000),
        TaxTxn(D, 'purchase', 5_500_000, 'standard', tax=500_000, use='taxable'),
        TaxTxn(D, 'purchase', 540_000, 'reduced', tax=40_000, use='taxable'),
    ]


def test_helpers():
    assert tax_from_gross(110_000, 'standard') == 7_800
    assert tax_from_gross(108_000, 'reduced') == 6_240
    assert net_from_gross(11_000_001, 'standard') == 10_000_000  # 10,000,000.909… → 切捨て
    assert tax_from_gross(1, 'standard') == 0


def test_general_warimodoshi_full_deduction():
    # 課税標準額：標準 11,000,000×100/110=10,000,000、軽減 1,080,000×100/108=1,000,000 → 計 11,000,000
    # 消費税額：10,000,000×7.8%=780,000、1,000,000×6.24%=62,400 → 842,400
    # 控除対象仕入税額：5,500,000×7.8/110=390,000、540,000×6.24/108=31,200 → 421,200（課税売上割合100%で全額）
    # 返還等対価に係る税額：110,000×7.8/110=7,800
    # 控除税額小計 429,000、差引税額 842,400−429,000=413,400、中間100,000 → 納付 313,400
    # 地方消費税：413,400×22/78=116,600（100円未満切捨て）、中間28,200 → 88,400
    inp = ShohizeiInput('テスト商事（架空）', P, txns=base_txns(), interim_national=100_000, interim_local=28_200)
    r = compute_shohizei(inp)
    assert cell(r, '1') == 11_000_000
    assert cell(r, '2') == 842_400
    assert cell(r, '4') == 421_200
    assert cell(r, '5') == 7_800
    assert cell(r, '7') == 429_000
    assert cell(r, '9') == 413_400
    assert cell(r, '11') == 313_400
    assert cell(r, '20') == 116_600
    assert cell(r, '22') == 88_400
    assert r.summary['total_due'] == 401_800
    assert r.critical_count == 0
    # 様式の欄番号が未照合のため参考計算（承認できない）
    assert r.readiness == 'reference_only'


def test_base_rounds_to_thousand_per_rate():
    # 11,001,100×100/110=10,001,000 → 課税標準額 10,001,000、税額 780,078
    # 11,000,990×100/110=10,000,900 → 10,000,000（1,000円未満切捨て）
    inp = ShohizeiInput('架空', P, txns=[TaxTxn(D, 'sales', 11_000_990, 'standard')])
    r = compute_shohizei(inp)
    assert cell(r, 'base_standard') == 10_000_000
    assert cell(r, 'tax_standard') == 780_000


def test_sales_tsumiage_requires_purchase_tsumiage():
    inp = ShohizeiInput('架空', P, txns=base_txns(), sales_calc='tsumiage', purchase_calc='warimodoshi')
    r = compute_shohizei(inp)
    assert 'SHZ_COMBO' in codes(r)
    assert r.readiness == 'blocked'


def test_sales_and_purchase_tsumiage():
    # 売上の積上げ：(1,000,000+80,000)×78/100=842,400。仕入の積上げ：(500,000+40,000)×78/100=421,200
    inp = ShohizeiInput('架空', P, txns=base_txns(), sales_calc='tsumiage', purchase_calc='invoice_tsumiage')
    r = compute_shohizei(inp)
    assert cell(r, '2') == 842_400
    assert cell(r, '4') == 421_200
    keys = {c['key']: c for c in r.confirmations}
    assert 'sales_invoice_copies' in keys and keys['sales_invoice_copies']['confirmed'] is False
    assert 'purchase_tsumiage_basis' in keys


def test_transitional_ratio_by_purchase_date():
    # 適格請求書等のない仕入 1,100,000 円（仮の税額 78,000）
    # 2026-09-30 の仕入：80% → 62,400、2026-10-01 の仕入：70% → 54,600
    txns = [TaxTxn(D, 'sales', 11_000_000, 'standard'),
            TaxTxn(date(2026, 9, 30), 'purchase', 1_100_000, 'standard', qualified=False, supplier='A'),
            TaxTxn(date(2026, 10, 1), 'purchase', 1_100_000, 'standard', qualified=False, supplier='A')]
    r = compute_shohizei(ShohizeiInput('架空', P, txns=txns))
    assert cell(r, '4') == 62_400 + 54_600
    assert 'transitional_records' in {c['key'] for c in r.confirmations}


def test_transitional_cap_over_1oku_after_2026_10():
    p = Period(date(2026, 10, 1), date(2027, 9, 30))
    txns = [TaxTxn(date(2026, 10, 15), 'sales', 330_000_000, 'standard'),
            TaxTxn(date(2026, 11, 1), 'purchase', 110_000_000, 'standard', qualified=False, supplier='B')]
    r = compute_shohizei(ShohizeiInput('架空', p, txns=txns))
    assert 'SHZ_TRANSITIONAL_CAP' in codes(r)


def test_kobetsu_and_ikkatsu_candidates():
    # 課税売上（税抜）10,000,000、非課税売上 10,000,000 → 課税売上割合 50%
    # 課税売上対応の仕入 2,200,000（税 156,000）、共通対応 1,100,000（税 78,000）
    # 個別対応：156,000＋78,000×50%=195,000。一括比例：234,000×50%=117,000
    txns = [TaxTxn(D, 'sales', 11_000_000, 'standard'), TaxTxn(D, 'nontaxable_sales', 10_000_000, 'none'),
            TaxTxn(D, 'purchase', 2_200_000, 'standard', use='taxable'),
            TaxTxn(D, 'purchase', 1_100_000, 'standard', use='common')]
    r = compute_shohizei(ShohizeiInput('架空', P, txns=txns))
    opts = {o['key']: o['amount'] for o in r.candidates[0]['options']}
    assert opts == {'kobetsu': 195_000, 'ikkatsu': 117_000}
    assert cell(r, '4') == 195_000  # 仮に有利な方
    assert 'SHZ_PROPORTIONAL_PROPOSED' in codes(r)
    r2 = compute_shohizei(ShohizeiInput('架空', P, txns=txns, proportional_choice='ikkatsu'))
    assert cell(r2, '4') == 117_000
    r3 = compute_shohizei(ShohizeiInput('架空', P, txns=txns, proportional_choice='kobetsu', ikkatsu_locked=True))
    assert 'SHZ_IKKATSU_LOCKED' in codes(r3)


def test_ratio_95_boundary():
    # 課税売上 9,500,000（税抜）、非課税 500,000 → ちょうど95% → 全額控除
    txns = [TaxTxn(D, 'sales', 10_450_000, 'standard'), TaxTxn(D, 'nontaxable_sales', 500_000, 'none'),
            TaxTxn(D, 'purchase', 1_100_000, 'standard')]
    r = compute_shohizei(ShohizeiInput('架空', P, txns=txns))
    assert cell(r, '4') == 78_000
    assert not r.candidates
    # 非課税が1円増えると95%未満 → 用途区分がないので一括比例のみ
    txns[1] = TaxTxn(D, 'nontaxable_sales', 500_001, 'none')
    r = compute_shohizei(ShohizeiInput('架空', P, txns=txns))
    assert [o['key'] for o in r.candidates[0]['options']] == ['ikkatsu']


def simplified_txns():
    # 第一種 8,800,000（税抜 8,000,000、税 624,000）、第五種 2,200,000（税抜 2,000,000、税 156,000）
    return [TaxTxn(D, 'sales', 8_800_000, 'standard', business_type=1),
            TaxTxn(D, 'sales', 2_200_000, 'standard', business_type=5)]


def test_simplified_candidates_and_choice():
    # 消費税額 780,000。原則法：624,000×90%＋156,000×50%＝639,600
    # 特例（第一種が80%≧75%）：780,000×90%＝702,000
    inp = ShohizeiInput('架空', P, method='simplified', txns=simplified_txns(),
                        simplified=SimplifiedEligibility(notification_effective=True, base_period_taxable_sales=30_000_000))
    r = compute_shohizei(inp)
    opts = {o['key']: o['amount'] for o in r.candidates[0]['options']}
    assert opts == {'principle': 639_600, 'special1:1': 702_000}
    assert cell(r, '4') == 702_000
    assert r.readiness in ('needs_confirmation', 'reference_only')
    inp.simplified_choice = 'principle'
    assert cell(compute_shohizei(inp), '4') == 639_600


def test_simplified_special2_only_with_three_types():
    # 第一種 40%、第二種 40%、第五種 20%（税抜）→ 1種類で75%はない。第一種＋第二種＝80%≧75%
    # 税：312,000／312,000／156,000、計 780,000
    # 特例②：312,000×90%＋(780,000−312,000)×80%＝280,800＋374,400＝655,200
    txns = [TaxTxn(D, 'sales', 4_400_000, 'standard', business_type=1),
            TaxTxn(D, 'sales', 4_400_000, 'standard', business_type=2),
            TaxTxn(D, 'sales', 2_200_000, 'standard', business_type=5)]
    inp = ShohizeiInput('架空', P, method='simplified', txns=txns,
                        simplified=SimplifiedEligibility(notification_effective=True, base_period_taxable_sales=1))
    opts = {o['key']: o['amount'] for o in compute_shohizei(inp).candidates[0]['options']}
    assert opts['special2:1-2'] == 655_200
    # 原則法：312,000×90%＋312,000×80%＋156,000×50%＝280,800＋249,600＋78,000＝608,400
    assert opts['principle'] == 608_400
    assert not any(k.startswith('special1') for k in opts)


def test_simplified_unknown_type_and_limit():
    txns = simplified_txns() + [TaxTxn(D, 'sales', 110_000, 'standard')]
    inp = ShohizeiInput('架空', P, method='simplified', txns=txns,
                        simplified=SimplifiedEligibility(notification_effective=True, base_period_taxable_sales=50_000_001))
    c = codes(compute_shohizei(inp))
    assert 'SHZ_BUSINESS_TYPE' in c and 'SHZ_SIMPLIFIED_LIMIT' in c


def test_two_tenths():
    # 消費税額 780,000 × 80% ＝ 624,000 → 差引 156,000
    el = TwoTenthsEligibility(True, True, True, True, True, True)
    inp = ShohizeiInput('架空', P, method='two_tenths', txns=simplified_txns(), two_tenths=el)
    r = compute_shohizei(inp)
    assert cell(r, '4') == 624_000
    assert cell(r, '9') == 156_000
    assert any(c['key'] == 'two_tenths_eligibility' for c in r.confirmations)


def test_two_tenths_period_boundary():
    el = TwoTenthsEligibility(True, True, True, True, True, True)
    # 2026-09-30 を含む課税期間（2025-10-01〜2026-09-30）は対象
    ok = ShohizeiInput('架空', Period(date(2025, 10, 1), date(2026, 9, 30)), method='two_tenths',
                       txns=[TaxTxn(date(2026, 9, 1), 'sales', 1_100_000)], two_tenths=el)
    assert 'SHZ_TWO_TENTHS_PERIOD' not in codes(compute_shohizei(ok))
    # 2026-10-01 開始の課税期間は対象外
    ng = ShohizeiInput('架空', Period(date(2026, 10, 1), date(2027, 9, 30)), method='two_tenths',
                       txns=[TaxTxn(date(2026, 10, 1), 'sales', 1_100_000)], two_tenths=el)
    assert 'SHZ_TWO_TENTHS_PERIOD' in codes(compute_shohizei(ng))
    # 要件を1つ満たさない
    bad = ShohizeiInput('架空', P, method='two_tenths', txns=simplified_txns(),
                        two_tenths=TwoTenthsEligibility(True, False, True, True, True, True))
    assert compute_shohizei(bad).readiness == 'blocked'


def test_reduced_rate_after_2027_04_is_blocked():
    p = Period(date(2027, 1, 1), date(2027, 12, 31))
    txns = [TaxTxn(date(2027, 4, 1), 'sales', 108_000, 'reduced')]
    r = compute_shohizei(ShohizeiInput('架空', p, txns=txns))
    assert 'SHZ_RATE_RULE' in codes(r)


def test_input_validation():
    txns = [TaxTxn(date(2027, 4, 1), 'sales', 1_000, 'standard'), TaxTxn(D, 'unknown_kind', 1, 'standard'),
            TaxTxn(D, 'sales', 1_000, 'none')]
    c = codes(compute_shohizei(ShohizeiInput('架空', P, txns=txns)))
    assert {'SHZ_TXN_OUTSIDE', 'SHZ_KIND', 'SHZ_RATE'} <= c


def test_refund_case():
    # 売上 1,100,000（税 78,000）、仕入 3,300,000（税 234,000）→ 控除不足還付税額 156,000、譲渡割 44,000
    txns = [TaxTxn(D, 'sales', 1_100_000), TaxTxn(D, 'purchase', 3_300_000)]
    r = compute_shohizei(ShohizeiInput('架空', P, txns=txns))
    assert cell(r, '8') == 156_000
    assert cell(r, '9') == 0
    assert cell(r, '19') == 44_000
    assert cell(r, '26') == -200_000


def test_closing_entry_exclusive():
    # 仮受 1,080,000、仮払 540,000。納付 413,400＋116,600−… 中間なし：消費税 413,400、地方 116,600 → 530,000
    # 差額 1,080,000−540,000−530,000＝10,000 → 雑収入
    inp = ShohizeiInput('架空', P, txns=base_txns(), booked_received_tax=1_080_000, booked_paid_tax=540_000)
    r = compute_shohizei(inp)
    e = r.summary['closing_entries'][0]
    assert e['pl_effect'] == 10_000
    assert {'side': 'credit', 'account': '未払消費税等', 'amount': 530_000} in e['lines']
