"""消費税（原則課税・簡易課税・2割特例）の事例テスト。期待値は様式（付表1-3・2-3・4-3・5-3・6、第一表）の手計算。"""
from __future__ import annotations

from datetime import date

from taxengine.shohizei import Confirmations, NiwariAnswers, ShohizeiInput, TaxLine, compute_shohizei

L = TaxLine


def v(r, key):
    return r.cells[key]['value']


def codes(r, sev=None):
    return {f['code'] for f in r.findings if sev is None or f['severity'] == sev}


def test_general_full_deduction_with_transitional_80():
    """課税期間 2025-10-01〜2026-09-30、課税売上割合100%（全額控除）。
    ① 10%：11,000,000×100/110＝10,000,000、② 780,000。8%：1,080,000×100/108＝1,000,000、② 62,400
    ⑤ 110,000×7.8/110＝7,800
    仕入 10%適格 5,500,000×7.8/110＝390,000、免税事業者 1,100,000×7.8/110×80%＝62,400、8% 540,000×6.24/108＝31,200
    ④＝483,600、⑦＝491,400、⑨＝842,400−491,400＝351,000、⑪＝351,000−100,000＝251,000
    ⑳＝351,000×22/78＝99,000、㉒＝99,000−28,200＝70,800、㉖＝321,800
    精算：仮受1,070,000−仮払640,000−中間128,200−321,800＝−20,000（雑損失）"""
    inp = ShohizeiInput('架空商事株式会社', date(2025, 10, 1), date(2026, 9, 30), lines=[
        L(date(2026, 1, 10), 'sales_taxable', 11_000_000, '10'),
        L(date(2026, 1, 10), 'sales_taxable', 1_080_000, '8'),
        L(date(2026, 2, 10), 'sales_return', 110_000, '10'),
        L(date(2026, 3, 1), 'purchase_taxable', 5_500_000, '10'),
        L(date(2026, 3, 1), 'purchase_taxable', 1_100_000, '10', qualified=False, partner='架空工房'),
        L(date(2026, 3, 1), 'purchase_taxable', 540_000, '8'),
        L(date(2026, 3, 1), 'out_of_scope', 3_000_000, ''),
    ], interim_national=100_000, interim_local=28_200, book_output_tax=1_070_000, book_input_tax=640_000, book_interim_paid=128_200)
    r = compute_shohizei(inp)
    assert v(r, 'f13:1:B') == 10_000_000 and v(r, 'f13:2:B') == 780_000
    assert v(r, 'f13:1:A') == 1_000_000 and v(r, 'f13:2:A') == 62_400
    assert v(r, 'sz1:5:v') == 7_800
    assert v(r, 'f23:10:B') == 390_000 and v(r, 'f23:12:B') == 62_400 and v(r, 'f23:10:A') == 31_200
    assert v(r, 'sz1:4:v') == 483_600
    assert v(r, 'sz1:9:v') == 351_000
    assert v(r, 'sz1:11:v') == 251_000
    assert v(r, 'sz1:20:v') == 99_000 and v(r, 'sz1:22:v') == 70_800
    assert v(r, 'sz1:26:v') == 321_800
    assert r.summary['method'] == 'general_full'
    assert v(r, 'sz9:settle:diff') == -20_000
    lines = {l['account']: l for l in r.candidates[0]['lines']}
    assert lines['雑損失']['amount'] == 20_000 and lines['未払消費税等']['amount'] == 321_800
    assert not codes(r, 'critical')
    for c in r.cells.values():
        assert c['basis'], c['key']


def test_general_individual_vs_proportional():
    """課税売上割合50%：個別対応 78,000＋156,000×50%＝156,000、一括比例 273,000×50%＝136,500 → 個別対応を候補に。
    ② 390,000、⑨ 234,000、⑳ 234,000×22/78＝66,000"""
    inp = ShohizeiInput('架空不動産株式会社', date(2025, 4, 1), date(2026, 3, 31), lines=[
        L(date(2025, 5, 1), 'sales_taxable', 5_500_000, '10'),
        L(date(2025, 5, 1), 'sales_nontaxable', 5_000_000, ''),
        L(date(2025, 5, 1), 'purchase_taxable', 1_100_000, '10', usage='taxable'),
        L(date(2025, 5, 1), 'purchase_taxable', 2_200_000, '10', usage='common'),
        L(date(2025, 5, 1), 'purchase_taxable', 550_000, '10', usage='nontaxable'),
    ])
    r = compute_shohizei(inp)
    assert v(r, 'f23:21:B') == 156_000 and v(r, 'f23:22:B') == 136_500
    assert r.summary['method'] == 'general_individual'
    assert 'SZ_ALLOCATION_CHOICE' in codes(r, 'warning')
    assert v(r, 'sz1:9:v') == 234_000 and v(r, 'sz1:20:v') == 66_000
    assert v(r, 'sz1:15:v') == 5_000_000 and v(r, 'sz1:16:v') == 10_000_000
    # 一括比例配分方式の2年継続中なら一括比例
    inp.confirmations = Confirmations(proportional_locked=True)
    assert compute_shohizei(inp).summary['method'] == 'general_proportional'


def test_simplified_75pct_special():
    """第三種 6,600,000（税額468,000）＝75%、第五種 2,200,000（156,000）。
    原則 (468,000×70%＋156,000×50%)/624,000＝65%、75%特例 70% → 70%。控除 624,000×70%＝436,800、⑨ 187,200、⑳ 52,800"""
    inp = ShohizeiInput('架空製作所株式会社', date(2025, 4, 1), date(2026, 3, 31), method='simplified', simplified_base_period_sales=30_000_000,
                        confirmations=Confirmations(simplified_notice_effective=True), lines=[
        L(date(2025, 6, 1), 'sales_taxable', 6_600_000, '10', business_type='3'),
        L(date(2025, 6, 1), 'sales_taxable', 2_200_000, '10', business_type='5'),
    ])
    r = compute_shohizei(inp)
    assert v(r, 'sz1:2:v') == 624_000
    assert '70.0000%' in r.cells['f53:rate:C']['text']
    assert v(r, 'sz1:4:v') == 436_800 and v(r, 'sz1:9:v') == 187_200 and v(r, 'sz1:20:v') == 52_800
    assert not codes(r, 'critical')


def test_simplified_requirements():
    inp = ShohizeiInput('架空', date(2025, 4, 1), date(2026, 3, 31), method='simplified', simplified_base_period_sales=60_000_000,
                        lines=[L(date(2025, 6, 1), 'sales_taxable', 1_100_000, '10')])
    c = codes(compute_shohizei(inp), 'critical')
    assert {'SZ_SIMPLIFIED_OVER', 'SZ_BUSINESS_TYPE_MISSING'} <= c


OK = NiwariAnswers(base_period_sales=8_000_000, specific_period_sales=5_000_000, taxable_by_registration_only=True,
                   elected_taxable_notice=False, new_corp_capital_10m=False, high_value_asset=False, short_period_election=False)


def test_niwari():
    """① 3,000,000、② 234,000、控除 234,000×80%＝187,200、⑨ 46,800、⑳ 46,800×22/78＝13,200"""
    inp = ShohizeiInput('架空デザイン合同会社', date(2025, 4, 1), date(2026, 3, 31), method='niwari', niwari=OK,
                        lines=[L(date(2025, 6, 1), 'sales_taxable', 3_300_000, '10'), L(date(2025, 6, 1), 'purchase_taxable', 1_100_000, '10')])
    r = compute_shohizei(inp)
    assert v(r, 'sz1:4:v') == 187_200 and v(r, 'sz1:9:v') == 46_800 and v(r, 'sz1:20:v') == 13_200
    assert not codes(r, 'critical')


def test_niwari_boundary_and_unknown():
    # 2026-09-30 を含む課税期間（2025-10-01開始）は対象、2026-10-01 開始は対象外
    ok = ShohizeiInput('架空', date(2025, 10, 1), date(2026, 9, 30), method='niwari', niwari=OK,
                       lines=[L(date(2026, 1, 1), 'sales_taxable', 1_100_000, '10')])
    assert 'SZ_NIWARI_PERIOD' not in codes(compute_shohizei(ok))
    ng = ShohizeiInput('架空', date(2026, 10, 1), date(2027, 9, 30), method='niwari', niwari=OK,
                       lines=[L(date(2026, 11, 1), 'sales_taxable', 1_100_000, '10')])
    assert 'SZ_NIWARI_PERIOD' in codes(compute_shohizei(ng), 'critical')
    unknown = ShohizeiInput('架空', date(2025, 4, 1), date(2026, 3, 31), method='niwari', niwari=NiwariAnswers(base_period_sales=1),
                            lines=[L(date(2025, 6, 1), 'sales_taxable', 1_100_000, '10')])
    assert 'SZ_NIWARI_UNKNOWN' in codes(compute_shohizei(unknown), 'critical')


def test_transitional_70_and_cap():
    """2026-10-01 以後の免税事業者等からの仕入れは70%：1,100,000×7.8/110×70%＝54,600。
    2026-10-01 以後開始の課税期間は1者1億円まで。B の 110,000,000 のうち上限超の 10,000,000 は控除しない。
    （1,100,000＋100,000,000）×7.8/110×70%＝5,018,236.36 → 5,018,236（同じ税率・控除割合の区分でまとめて1円未満切捨て）"""
    inp = ShohizeiInput('架空', date(2026, 10, 1), date(2027, 9, 30), lines=[
        L(date(2026, 12, 1), 'sales_taxable', 220_000_000, '10'),
        L(date(2026, 10, 15), 'purchase_taxable', 1_100_000, '10', qualified=False, partner='架空個人A'),
        L(date(2026, 10, 15), 'purchase_taxable', 110_000_000, '10', qualified=False, partner='架空個人B'),
    ])
    r = compute_shohizei(inp)
    assert v(r, 'f23:12:B') == 5_018_236
    assert 'SZ_TRANSITIONAL_CAP' in codes(r, 'warning')
    # 上限の直前（ちょうど1億円）は全額が対象
    at = ShohizeiInput('架空', date(2026, 10, 1), date(2027, 9, 30), lines=[
        L(date(2026, 12, 1), 'sales_taxable', 220_000_000, '10'),
        L(date(2026, 10, 15), 'purchase_taxable', 100_000_000, '10', qualified=False, partner='架空個人B')])
    ra = compute_shohizei(at)
    assert v(ra, 'f23:12:B') == 4_963_636 and 'SZ_TRANSITIONAL_CAP' not in codes(ra)
    # 2回に分けて上限を超える：2回目の明細の超えた部分だけ外す
    split = ShohizeiInput('架空', date(2026, 10, 1), date(2027, 9, 30), lines=[
        L(date(2026, 12, 1), 'sales_taxable', 220_000_000, '10'),
        L(date(2026, 10, 15), 'purchase_taxable', 60_000_000, '10', qualified=False, partner='架空個人B'),
        L(date(2026, 11, 15), 'purchase_taxable', 60_000_000, '10', qualified=False, partner='架空個人B')])
    assert v(compute_shohizei(split), 'f23:12:B') == 4_963_636


def test_tsumiage_combination_and_ledger():
    bad = ShohizeiInput('架空', date(2025, 4, 1), date(2026, 3, 31), sales_calc='tsumiage', purchase_calc='warimodoshi',
                        lines=[L(date(2025, 6, 1), 'sales_taxable', 1_100, '10', tax=100)])
    assert 'SZ_CALC_COMBINATION' in codes(compute_shohizei(bad), 'critical')
    # 売上積上げ：Σ税額 100,000×78/100＝78,000。帳簿積上げ：（1,050×10/110＝95.45→95）×3＝285 → 285×78/100＝222
    good = ShohizeiInput('架空', date(2025, 4, 1), date(2026, 3, 31), sales_calc='tsumiage', purchase_calc='ledger',
                         confirmations=Confirmations(invoice_copies_kept=True, purchase_invoices_kept=True),
                         lines=[L(date(2025, 6, 1), 'sales_taxable', 1_100_000, '10', tax=100_000)]
                         + [L(date(2025, 6, 1), 'purchase_taxable', 1_050, '10') for _ in range(3)])
    r = compute_shohizei(good)
    assert v(r, 'f13:2:B') == 78_000 and v(r, 'f13:1:B') == 1_000_000
    assert v(r, 'f23:10:B') == 222
    assert not codes(r, 'critical')


def test_refund_case():
    """輸出中心で還付：⑧ 控除不足還付税額、⑲ 還付の譲渡割額 ⑧×22/78。"""
    inp = ShohizeiInput('架空貿易株式会社', date(2025, 4, 1), date(2026, 3, 31), lines=[
        L(date(2025, 6, 1), 'sales_export', 10_000_000, ''),
        L(date(2025, 6, 1), 'sales_taxable', 1_100_000, '10'),
        L(date(2025, 6, 1), 'purchase_taxable', 5_500_000, '10'),
    ])
    r = compute_shohizei(inp)
    # ② 78,000、④ 390,000 → ⑧ 312,000、⑲ 312,000×22/78＝88,000、㉖ −400,000
    assert v(r, 'sz1:8:v') == 312_000 and v(r, 'sz1:9:v') == 0
    assert v(r, 'sz1:19:v') == 88_000 and v(r, 'sz1:26:v') == -400_000


def test_niwari_period_containing_start_date():
    """令和5年10月1日を含む課税期間（2023-04-01〜2024-03-31）も2割特例の対象（附則第51条の2第1項）"""
    inp = ShohizeiInput('架空', date(2023, 4, 1), date(2024, 3, 31), method='niwari', niwari=OK,
                        lines=[L(date(2023, 11, 1), 'sales_taxable', 1_100_000, '10')])
    assert 'SZ_NIWARI_PERIOD' not in codes(compute_shohizei(inp))


def test_simplified_choice_is_human():
    """75%特例を使うかは事業者が選ぶ。選ばなければ最も有利な候補を仮に使い要確認、選べばその率（原則65%）"""
    lines = [L(date(2025, 6, 1), 'sales_taxable', 6_600_000, '10', business_type='3'),
             L(date(2025, 6, 1), 'sales_taxable', 2_200_000, '10', business_type='5')]
    base = dict(method='simplified', simplified_base_period_sales=30_000_000, confirmations=Confirmations(simplified_notice_effective=True), lines=lines)
    r = compute_shohizei(ShohizeiInput('架空', date(2025, 4, 1), date(2026, 3, 31), **base))
    assert 'SZ_SIMPLIFIED_CHOICE' in codes(r, 'warning')
    r = compute_shohizei(ShohizeiInput('架空', date(2025, 4, 1), date(2026, 3, 31), simplified_choice='原則計算', **base))
    assert '65.0000%' in r.cells['f53:rate:C']['text'] and v(r, 'sz1:4:v') == 405_600
    assert 'SZ_SIMPLIFIED_CHOICE' not in codes(r)
    r = compute_shohizei(ShohizeiInput('架空', date(2025, 4, 1), date(2026, 3, 31), simplified_choice='存在しない', **base))
    assert 'SZ_SIMPLIFIED_CHOICE_INVALID' in codes(r, 'critical')


def test_food_rate_after_2027_04_blocks():
    """令和9年4月1日以後の飲食料品（軽減税率）の取引は、新しい税率が未登録なので止める"""
    inp = ShohizeiInput('架空', date(2027, 1, 1), date(2027, 12, 31),
                        lines=[L(date(2027, 3, 31), 'sales_taxable', 1_080_000, '8'), L(date(2027, 4, 1), 'sales_taxable', 1_080_000, '8')])
    r = compute_shohizei(inp)
    assert 'SZ_FOOD_RATE_CHANGED' in codes(r, 'critical')
    ok = ShohizeiInput('架空', date(2026, 4, 1), date(2027, 3, 31), lines=[L(date(2027, 3, 31), 'sales_taxable', 1_080_000, '8')])
    assert 'SZ_FOOD_RATE_CHANGED' not in codes(compute_shohizei(ok))


def test_transitional_cap_with_invoice_calc_and_out_of_scope_purchases():
    """請求書積上げでも、上限を超えた部分は控除しない（金額と税額を同じ割合で分ける）。
    経過措置の対象外の仕入れ（2026-10-01 開始の期間に割合0の明細はないので、ここでは適格の仕入れ）は累計に入れない。
    上限内 100,000,000×7.8/110×70%＝4,963,636。適格分 4,545,454×78/100＝3,545,454"""
    inp = ShohizeiInput('架空', date(2026, 10, 1), date(2027, 9, 30), purchase_calc='invoice',
                        confirmations=Confirmations(purchase_invoices_kept=True), lines=[
        L(date(2026, 12, 1), 'sales_taxable', 220_000_000, '10'),
        L(date(2026, 10, 15), 'purchase_taxable', 50_000_000, '10', tax=4_545_454, qualified=True, partner='架空個人B'),
        L(date(2026, 10, 20), 'purchase_taxable', 110_000_000, '10', tax=10_000_000, qualified=False, partner='架空個人B')])
    r = compute_shohizei(inp)
    assert v(r, 'f23:10:B') == 3_545_454 and v(r, 'f23:12:B') == 4_963_636
    assert v(r, 'f23:11:B') == 100_000_000  # ⑪は上限内の経過措置の対象だけ
    assert 'SZ_TRANSITIONAL_CAP' in codes(r, 'warning')


def test_food_flag_false_is_not_stopped():
    """令和9年4月以後でも、飲食料品でない8%（新聞の定期購読）と区分した明細は止めない"""
    inp = ShohizeiInput('架空', date(2027, 1, 1), date(2027, 12, 31),
                        lines=[L(date(2027, 5, 1), 'purchase_taxable', 108_000, '8', food=False),
                               L(date(2027, 5, 1), 'sales_taxable', 1_100_000, '10')])
    r = compute_shohizei(inp)
    assert 'SZ_FOOD_RATE_CHANGED' not in codes(r)
    assert 'SZ_NOT_FOOD_CONFIRM' in codes(r, 'warning')  # 人が確認して承認するまで残る
