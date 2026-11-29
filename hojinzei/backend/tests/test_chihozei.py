"""地方税（標準税率）の事例テスト。手計算は地方税法の標準税率と端数計算（第20条の4の2）による。"""
from __future__ import annotations

from datetime import date

from taxengine.chihozei import LocalRates, LocalTaxInput, compute_local_tax

CONF = LocalRates('架空県', '架空市', confirmed=True, source='架空市の税率表（標準税率）')


def v(r, k):
    return r.cells[k]['value']


def test_standard_12_months():
    """法人税額 888,000、所得 5,920,000、資本金等 1,000万円、従業者 5人。
    法人税割 道府県 888,000×1%＝8,880 → 8,800、市町村 ×6%＝53,280 → 53,200
    均等割 2万円・5万円
    事業税 4,000,000×3.5%＋1,920,000×5.3%＝140,000＋101,760＝241,760 → 241,700
    特別法人事業税 241,700×37%＝89,429 → 89,400"""
    r = compute_local_tax(LocalTaxInput(date(2025, 10, 1), date(2026, 9, 30), 888_000, 5_920_000, 10_000_000, 10_000_000, 5, rates=CONF))
    assert v(r, 'lt:2:pref_corp') == 8_800 and v(r, 'lt:3:muni_corp') == 53_200
    assert v(r, 'lt:4:pref_kin') == 20_000 and v(r, 'lt:5:muni_kin') == 50_000
    assert v(r, 'lt:7:enterprise') == 241_700
    assert v(r, 'lt:9:special') == 89_400
    assert not [f for f in r.findings if f['severity'] == 'critical']


def test_short_year_and_large_bracket():
    """6か月：区分 200万円・400万円。所得 10,000,000：2,000,000×3.5%＋2,000,000×5.3%＋6,000,000×7.0%＝70,000＋106,000＋420,000＝596,000
    均等割（資本金等 5,000万円、従業者 60人）道府県 5万×6/12＝25,000、市町村 15万×6/12＝75,000"""
    r = compute_local_tax(LocalTaxInput(date(2026, 4, 1), date(2026, 9, 30), 1_500_000, 10_000_000, 50_000_000, 50_000_000, 60, rates=CONF))
    assert v(r, 'lt:7:enterprise') == 596_000
    assert v(r, 'lt:4:pref_kin') == 25_000 and v(r, 'lt:5:muni_kin') == 75_000


def test_unconfirmed_rates_and_scope():
    r = compute_local_tax(LocalTaxInput(date(2025, 4, 1), date(2026, 3, 31), 100_000, 1_000_000, 200_000_000, 200_000_000, 3, prefectures=2))
    c = {f['code'] for f in r.findings if f['severity'] == 'critical'}
    assert {'LT_RATE_UNCONFIRMED', 'LT_SPLIT', 'LT_EXTERNAL'} <= c


def test_excess_rate_table():
    """自治体の超過税率（例：法人税割 道府県1.8%・市町村8.4% の架空の表）を使う。888,000×1.8%＝15,984 → 15,900"""
    rt = LocalRates('架空都', '架空区', pref_corp_rate='0.018', muni_corp_rate='0.084', confirmed=True, source='架空')
    r = compute_local_tax(LocalTaxInput(date(2025, 4, 1), date(2026, 3, 31), 888_000, 0, 10_000_000, 10_000_000, 1, rates=rt))
    assert v(r, 'lt:2:pref_corp') == 15_900 and v(r, 'lt:3:muni_corp') == 74_500
    assert v(r, 'lt:7:enterprise') == 0


def test_enterprise_income_excludes_income_tax_credit_addback():
    """事業税の所得は、別表四で加算した「法人税額から控除される所得税額」を含めない（地方税法第72条の23）。
    5,920,000 − 20,420 ＝ 5,899,580 → 千円未満切捨て 5,899,000"""
    from datetime import date
    from taxengine.chihozei.engine import LocalTaxInput, compute_local_tax
    r = compute_local_tax(LocalTaxInput(date(2025, 4, 1), date(2026, 3, 31), 888_000, 5_920_000, 10_000_000, 10_000_000, 5,
                                        income_tax_credit_addback=20_420))
    assert r.cells['lt:6:income']['value'] == 5_899_000
