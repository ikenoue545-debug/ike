"""地方税の計算のテスト。数値はすべて架空。"""
from __future__ import annotations

from datetime import date

from taxengine.chihozei import ChihozeiInput, MunicipalRates, compute_chihozei
from taxengine.model import Period

P = Period(date(2026, 4, 1), date(2027, 3, 31))


def make(**kw):
    d = dict(company_name='テスト商事（架空）', period=P, prefecture='架空県', municipality='架空市',
             capital_end=10_000_000, capital_amount=10_000_000, employees=10,
             corporate_tax_base=888_000, income=5_920_000, single_office=True, office_whole_period=True)
    d.update(kw)
    return ChihozeiInput(**d)


def v(r, k):
    return r.cells[f'chz:{k}:value']['value']


def test_standard_rates_12_months():
    # 法人税割：888,000×1.0%=8,880→8,800、×6.0%=53,280→53,200
    # 均等割：資本金等1,000万円以下 → 道府県20,000、市町村（50人以下）50,000
    # 所得割：4,000,000×3.5%=140,000＋1,920,000×5.3%=101,760 → 241,760 → 241,700
    # 特別法人事業税：241,700×37%=89,429 → 89,400
    r = compute_chihozei(make())
    assert v(r, 'pref_ct') == 8_800 and v(r, 'muni_ct') == 53_200
    assert v(r, 'pref_pc') == 20_000 and v(r, 'muni_pc') == 50_000
    assert v(r, 'ent') == 241_700 and v(r, 'ent_std') == 241_700
    assert v(r, 'special') == 89_400
    s = r.summary
    assert s['final_prefectural'] == 28_800 and s['final_municipal'] == 103_200 and s['final_enterprise'] == 331_100
    # 自治体の税率が未確認・標準税率のルールが未照合 → 承認できない
    assert r.readiness == 'reference_only'
    assert not next(c for c in r.confirmations if c['key'] == 'municipal_rates')['confirmed']


def test_confirmed_municipal_rates_and_expert_review():
    rates = MunicipalRates('0.010', '0.060', 20_000, 50_000, ['0.0375', '0.0565', '0.0748'],
                           source='架空県の税率表（架空）', confirmed_by='担当A', confirmed_at='2027-05-01', confirmed=True)
    r = compute_chihozei(make(rates=rates, confirmed={'single_office': True, 'enterprise_income': True}))
    # 超過税率：4,000,000×3.75%=150,000＋1,920,000×5.65%=108,480 → 258,480 → 258,400
    assert v(r, 'ent') == 258_400
    assert v(r, 'ent_std') == 241_700  # 特別法人事業税の基準は標準税率
    assert all(c['confirmed'] for c in r.confirmations)
    assert r.readiness == 'reference_only'
    assert r.readiness_with(frozenset(r.unverified_rules)) == 'ready'


def test_capital_amount_brackets_and_employees():
    # 資本金等 5,000万円・従業者 51人 → 道府県50,000、市町村150,000
    r = compute_chihozei(make(capital_amount=50_000_000, employees=51))
    assert v(r, 'pref_pc') == 50_000 and v(r, 'muni_pc') == 150_000
    r = compute_chihozei(make(capital_amount=50_000_000, employees=50))
    assert v(r, 'muni_pc') == 130_000


def test_zero_tax_still_per_capita():
    r = compute_chihozei(make(corporate_tax_base=0, income=-2_000_000))
    assert v(r, 'pref_ct') == 0 and v(r, 'ent') == 0 and v(r, 'special') == 0
    assert r.summary['final_prefectural'] == 20_000 and r.summary['final_municipal'] == 50_000


def test_short_period_is_reference_and_prorated():
    # 6か月：均等割 20,000×6/12=10,000、50,000×6/12=25,000。区分 2,000,000／4,000,000
    # 所得 3,000,000：2,000,000×3.5%=70,000＋1,000,000×5.3%=53,000 → 123,000
    r = compute_chihozei(make(period=Period(date(2026, 4, 1), date(2026, 9, 30)), income=3_000_000, corporate_tax_base=450_000))
    assert v(r, 'pref_pc') == 10_000 and v(r, 'muni_pc') == 25_000
    assert v(r, 'ent') == 123_000
    assert r.reference_reasons


def test_scope_errors():
    codes = {f['code'] for f in compute_chihozei(make(capital_end=100_000_001, single_office=False)).findings}
    assert {'CHZ_GAIKEI', 'CHZ_BUNKATSU'} <= codes


def test_income_tax_credit_excluded_from_enterprise_income_and_interim():
    # 所得 5,920,000 のうち別表四「29」20,420 → 事業税の所得 5,899,580 → 5,899,000
    # 4,000,000×3.5%=140,000＋1,899,000×5.3%=100,647 → 240,647 → 240,600。中間 100,000 → 確定 140,600
    r = compute_chihozei(make(income_tax_credit_addback=20_420, interim_enterprise=100_000))
    assert v(r, 'ent_income') == 5_899_000
    assert v(r, 'ent') == 240_600
    assert v(r, 'ent_final') == 140_600
