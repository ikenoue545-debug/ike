"""期限の計算（設計書 07 §2.1・会議①#1〜5）。期待値は民法第143条（応当日の前日・末日）と、国税通則法第10条第2項（休日の翌日）で手計算。"""
from __future__ import annotations

from datetime import date

import pytest

from autopilot.deadlines import Calendar, add_months, fiscal_year, holidays, period_end, within_months_after

C = Calendar(on=date(2026, 11, 29))


def due(ds, kind):
    return [d for d in ds if d.kind == kind]


def test_period_arithmetic():
    # 10/1 から2か月：応当日 12/1 の前日 → 11/30
    assert within_months_after(date(2026, 10, 1), 2) == date(2026, 11, 30)
    # 3/1 から2か月 → 4/30（2月末決算）
    assert within_months_after(date(2027, 3, 1), 2) == date(2027, 4, 30)
    # 1/31 から1か月：応当日（2/31）がない → 2月の末日
    assert period_end(date(2027, 1, 31), 1) == date(2027, 2, 28)
    assert add_months(date(2028, 1, 31), 1) == (date(2028, 2, 29), False)


def test_holidays_2026():
    hs, est = holidays(2026, C.rule)
    assert not est
    assert date(2026, 5, 6) in hs  # 5/3（日）の振替休日
    assert date(2026, 9, 22) in hs  # 敬老の日（9/21）と秋分の日（9/23）にはさまれた国民の休日
    assert date(2026, 1, 12) in hs  # 成人の日（第2月曜）
    assert date(2026, 11, 24) not in hs  # 11/23（月）は振替なし


def test_final_returns_basic():
    ds = C.final_returns(date(2026, 9, 30))
    assert [d.due for d in ds] == ['2026-11-30'] * 4
    assert {d.kind for d in ds} == {'final_corporate', 'final_prefectural', 'final_municipal', 'final_consumption'}


def test_final_returns_rolls_over_new_year():
    # 10月末決算：12/31 → 年末年始（12/29〜1/3）と土日を越えて 2027-01-04（月）
    ds = C.final_returns(date(2026, 10, 31))
    assert {d.due for d in ds} == {'2027-01-04'}
    assert {d.statutory for d in ds} == {'2026-12-31'}


def test_extension_needs_evidence_and_consumption_needs_corporate():
    ext = {'corporate': {'months': 1}, 'consumption': {'filed_on': '2021-01-01', 'evidence': 'x'}}
    ds = C.final_returns(date(2026, 3, 31), ext)
    corp = due(ds, 'final_corporate')[0]
    assert corp.due == '2026-06-01'  # 証跡がないので延長しない（5/31 は日曜 → 6/1）
    assert '証跡' in corp.uncertain[0]
    cons = due(ds, 'final_consumption')[0]
    assert cons.due == '2026-06-01' and '法人税の申告期限の延長の特例を受けている法人だけ' in cons.uncertain[0]
    ext = {'corporate': {'months': 1, 'approved_on': '2020-01-01', 'evidence': '控え'}, 'consumption': {'filed_on': '2021-01-01', 'evidence': '控え'}}
    ds = C.final_returns(date(2026, 3, 31), ext)
    assert due(ds, 'final_corporate')[0].due == '2026-06-30'
    assert due(ds, 'final_consumption')[0].due == '2026-06-30'
    assert due(ds, 'final_prefectural')[0].due == '2026-06-01'  # 都道府県は別に延長の承認が要る


def test_interim_corporate_threshold():
    s, e = date(2026, 10, 1), date(2027, 9, 30)
    # 前期の確定法人税額 200,000 ÷ 12 × 6 = 100,000：10万円以下なので不要
    assert not due(C.interim(s, e, 200_000, 12, 0), 'interim_corporate')
    # 200,012 ÷ 12 × 6 = 100,006 → 必要。期限は 6か月を経過した日（4/1）から2か月以内 → 5/31（月）
    d = due(C.interim(s, e, 200_012, 12, 0), 'interim_corporate')
    assert d and d[0].due == '2027-05-31'
    # 前期が9か月：150,000 ÷ 9 × 6 = 100,000 → 不要
    assert not due(C.interim(s, e, 150_000, 9, 0), 'interim_corporate')
    # 6か月以下の事業年度は中間申告なし
    assert C.interim(date(2026, 10, 1), date(2027, 3, 31), 9_000_000, 12, 90_000_000) == []
    # 前期の額がない → 要確認
    d = due(C.interim(s, e, None, 12, 0), 'interim_corporate')
    assert d and d[0].uncertain


@pytest.mark.parametrize('annual,times', [(480_000, 0), (480_001, 1), (4_000_000, 1), (4_000_001, 3), (48_000_000, 3), (48_000_001, 11)])
def test_interim_consumption_bands(annual, times):
    ds = due(C.interim(date(2026, 10, 1), date(2027, 9, 30), 0, 12, annual), 'interim_consumption')
    assert len(ds) == times


def test_interim_consumption_voluntary_and_monthly_first():
    ds = due(C.interim(date(2026, 10, 1), date(2027, 9, 30), 0, 12, 100_000, voluntary_consumption_interim=True), 'interim_consumption')
    assert len(ds) == 1 and ds[0].uncertain
    ms = due(C.interim(date(2026, 4, 1), date(2027, 3, 31), 0, 12, 60_000_000), 'interim_consumption')
    # 1回目（4月分）は2回目（5月分：5/31 の翌日から2か月 → 7/31（金））と同じ期限。3回目（6月分）は 8/31
    assert len(ms) == 11
    assert ms[0].due == ms[1].due == '2026-07-31'
    assert ms[2].due == '2026-08-31'


def test_year_end():
    ds = C.year_end(2026, True)
    assert [d.due for d in ds] == ['2027-02-01', '2027-02-01', '2027-01-20']  # 1/31 は日曜
    assert C.year_end(2026, False)[2].due == '2027-01-12'  # 1/10 は日曜、1/11 は成人の日


def test_fiscal_year():
    assert fiscal_year('09', date(2026, 11, 29)) == (date(2025, 10, 1), date(2026, 9, 30))
    assert fiscal_year('11', date(2026, 11, 29)) == (date(2024, 12, 1), date(2025, 11, 30))  # 期末前は前の期
    assert fiscal_year('02', date(2028, 3, 15)) == (date(2027, 3, 1), date(2028, 2, 29))
    assert fiscal_year('03-20', date(2026, 11, 29)) == (date(2025, 3, 21), date(2026, 3, 20))
    with pytest.raises(ValueError):
        fiscal_year('13', date(2026, 1, 1))


def test_estimated_equinox_is_flagged():
    d = C._mk('x', 'x', date(2028, 3, 20), '')
    assert any('推定' in u for u in d.uncertain)


# ------------------------------------------------------------------ 会議②の境界・異常系
@pytest.mark.parametrize('tax,months,need', [(200_000, 12, False), (200_001, 12, True), (199_999, 12, False),
                                             (116_667, 7, True), (116_666, 7, False), (100_000, 6, False), (100_001, 6, True)])
def test_interim_corporate_boundary_uses_exact_fraction(tax, months, need):
    """前期の確定法人税額÷前期の月数×6 が10万円を超えるか。切り捨てる前の値で比べる（200,001円×6÷12＝100,000.5円は対象）。"""
    ds = due(C.interim(date(2026, 10, 1), date(2027, 9, 30), tax, months, 0), 'interim_corporate')
    assert bool(ds) == need


@pytest.mark.parametrize('tax,months,times', [
    (479_999, 12, 0), (480_000, 12, 0), (480_001, 12, 1), (3_999_999, 12, 1), (4_000_000, 12, 1), (4_000_001, 12, 3),
    (47_999_999, 12, 3), (48_000_000, 12, 3), (48_000_001, 12, 11),
    # 短い課税期間（年換算）：7か月で280,001円 → 480,001.7円（対象）、280,000円 → 480,000円（対象外）
    (280_001, 7, 1), (280_000, 7, 0), (240_000, 6, 0), (240_001, 6, 1), (2_000_001, 6, 3), (24_000_001, 6, 11)])
def test_interim_consumption_band_edges(tax, months, times):
    ds = due(C.interim(date(2026, 10, 1), date(2027, 9, 30), 0, months, tax), 'interim_consumption')
    assert len(ds) == times


def test_voluntary_interim_only_below_first_band():
    # 任意の中間申告（届出）は、48万円以下のときだけ年1回になる。48万円超なら法定の回数（注記なし）
    ds = due(C.interim(date(2026, 10, 1), date(2027, 9, 30), 0, 12, 480_000, voluntary_consumption_interim=True), 'interim_consumption')
    assert len(ds) == 1 and ds[0].uncertain
    ds = due(C.interim(date(2026, 10, 1), date(2027, 9, 30), 0, 12, 480_001, voluntary_consumption_interim=True), 'interim_consumption')
    assert len(ds) == 1 and not ds[0].uncertain
    ds = due(C.interim(date(2026, 10, 1), date(2027, 9, 30), 0, 12, 4_000_001, voluntary_consumption_interim=True), 'interim_consumption')
    assert len(ds) == 3


def test_year_not_in_holiday_table_is_uncertain_in_any_month():
    """休日の表（春分・秋分）に年がない → 3月・9月以外の期限でも確定扱いにしない。"""
    ds = C.final_returns(date(2030, 12, 31))  # 期限は 2031-02-28（表にない年）
    assert all(any('未収録' in u for u in d.uncertain) for d in ds)
    ds = C.final_returns(date(2028, 11, 30))  # 期限は 2029-01-31（推定の年だが3月・9月でない）
    assert all(not d.uncertain for d in ds)
    ds = C.final_returns(date(2025, 12, 31))  # 表にある年
    assert all(not d.uncertain for d in ds)


def test_extension_evidence_format_and_months():
    bad_date = {'corporate': {'months': 1, 'approved_on': '令和2年1月1日', 'evidence': '控え'}}
    corp = due(C.final_returns(date(2026, 3, 31), bad_date), 'final_corporate')[0]
    assert corp.due == '2026-06-01' and 'YYYY-MM-DD' in corp.uncertain[0]
    blank = {'corporate': {'months': 1, 'approved_on': '2020-01-01', 'evidence': '  '}}
    assert due(C.final_returns(date(2026, 3, 31), blank), 'final_corporate')[0].due == '2026-06-01'
    too_long = {'corporate': {'months': 6, 'approved_on': '2020-01-01', 'evidence': '控え'}}
    corp = due(C.final_returns(date(2026, 3, 31), too_long), 'final_corporate')[0]
    assert corp.due == '2026-06-01' and '1〜4か月' in corp.uncertain[0]
    four = {'corporate': {'months': 4, 'approved_on': '2020-01-01', 'evidence': '控え'}}
    assert due(C.final_returns(date(2026, 3, 31), four), 'final_corporate')[0].due == '2026-09-30'  # 3/31 決算＋6か月 → 9/30（水）
