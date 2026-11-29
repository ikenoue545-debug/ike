"""年末調整（令和8年分）のテスト。数値はすべて架空。

期待値の根拠：国税庁「令和8年分 年末調整のしかた」102.pdf（変わった点）、「源泉所得税の改正のあらまし（令和８年４月）」、
「給与所得者（従業員）の方へ（令和８年分）」の計算例、給与所得控除後の給与等の金額の表（抜粋）。
"""
from __future__ import annotations

from datetime import date

import pytest

from taxengine.nencho import Employee, NenchoInput, Relative, age_at, compute_nencho, salary_income_after_deduction
from taxengine.rules.registry import default_registry

T = default_registry().find('nencho', date(2026, 12, 31)).values['salary_income']


@pytest.mark.parametrize('salary,expected', [
    (0, 0), (690_999, 0), (691_000, 0), (740_999, 0),           # 69万1千円以上74万1千円未満は「なし」
    (741_000, 1_000), (1_900_000, 1_160_000), (2_190_999, 1_450_999),  # 収入−74万円
    (2_191_000, 1_451_000), (2_192_999, 1_451_000), (2_193_000, 1_453_000), (2_195_999, 1_453_000),
    (2_196_000, 1_456_000), (2_199_999, 1_456_000),             # 措置法の特例の3行
    (2_200_000, 1_460_000), (2_388_000, 1_591_600), (2_391_999, 1_591_600),  # 表の行（4,000円刻み）
    (3_599_999, 2_437_200), (3_600_000, 2_440_000), (4_000_000, 2_760_000),  # 国税庁の計算例 400万円→276万円
    (6_599_999, 4_836_800), (6_600_000, 4_840_000), (8_499_999, 6_549_999),
    (8_500_000, 6_550_000), (9_000_000, 7_050_000),             # 国税庁の計算例 900万円→705万円
])
def test_salary_income_table(salary, expected):
    assert salary_income_after_deduction(salary, T) == expected


def test_age_rule():
    end = date(2026, 12, 31)
    assert age_at(date(2004, 1, 2), end) == 22  # 23歳未満（平成16年1月2日以後生）
    assert age_at(date(2004, 1, 1), end) == 23
    assert age_at(date(2011, 1, 1), end) == 16  # 控除対象扶養親族（平成23年1月1日以前生）
    assert age_at(date(2011, 1, 2), end) == 15
    assert age_at(date(1957, 1, 1), end) == 70  # 老人（昭和32年1月1日以前生）


def run(*emps, **kw):
    return compute_nencho(NenchoInput('テスト商事（架空）', 2026, list(emps), **kw))


def emp(r, code='E1'):
    return next(x for x in r.summary['employees'] if x['code'] == code)


def test_full_example_with_specified_dependent_and_life_special():
    # 給与 5,000,000 → 4,000円刻み 5,000,000×80%−440,000＝3,560,000。合計所得 3,560,000 → 基礎控除 104万円
    # 配偶者（所得0・45歳）38万円、子20歳（特定扶養）63万円、子10歳（年少）0円
    # 23歳未満の扶養親族あり → 新生命保険料 100,000×1/4＋30,000＝55,000
    # 社会保険料 750,000。控除計 1,040,000＋380,000＋630,000＋750,000＋55,000＝2,855,000
    # 課税給与所得 705,000 → 5%＝35,250 → ×102.1%＝35,990 → 35,900。徴収済み 120,000 → 超過 84,100
    e = Employee('E1', '架空 太郎', salary=5_000_000, withheld=120_000, social_insurance=750_000, life_new_general=100_000,
                 relatives=[Relative('配偶者', 'spouse', date(1981, 5, 1), 0),
                            Relative('子1', 'child', date(2006, 4, 1), 0),
                            Relative('子2', 'child', date(2016, 4, 1), 0)])
    x = emp(run(e))
    assert x['salary_income'] == 3_560_000
    assert (x['basic'], x['spouse'], x['dependents'], x['life']) == (1_040_000, 380_000, 630_000, 55_000)
    assert x['taxable'] == 705_000
    assert x['annual_tax'] == 35_900
    assert x['diff'] == -84_100


def test_income_adjustment_and_basic_62():
    # 国税庁の計算例：給与900万円、18歳の子 → 705万円−5万円＝700万円、基礎控除62万円
    e = Employee('E1', '架空', salary=9_000_000, relatives=[Relative('子', 'child', date(2008, 6, 1), 0)])
    r = run(e)
    x = emp(r)
    assert x['income_adjustment'] == 50_000 and x['salary_income'] == 7_000_000 and x['basic'] == 620_000


@pytest.mark.parametrize('total_income_salary,basic', [
    (6_655_556, 1_040_000),  # ×90%−110万＝4,890,000（489万円以下）
    (6_665_560, 670_000),    # 4,899,004（489万円超）
    (8_500_000, 670_000),    # 6,550,000（655万円以下）
    (8_500_001, 620_000),
])
def test_basic_deduction_brackets(total_income_salary, basic):
    assert emp(run(Employee('E1', '架空', salary=total_income_salary)))['basic'] == basic


@pytest.mark.parametrize('spouse_income,expected', [
    (620_000, 380_000), (620_001, 380_000), (950_000, 380_000), (950_001, 360_000), (1_000_001, 310_000),
    (1_200_001, 110_000), (1_250_001, 60_000), (1_300_001, 30_000), (1_330_000, 30_000), (1_330_001, 0),
])
def test_spouse_special_table(spouse_income, expected):
    e = Employee('E1', '架空', salary=5_000_000, relatives=[Relative('配偶者', 'spouse', date(1980, 1, 1), spouse_income)])
    assert emp(run(e))['spouse'] == expected


def test_spouse_columns_and_elderly():
    # 本人の合計所得 950万円以下の列（給与 11,000,000 → 9,050,000）→ 配偶者控除 26万円、老人 32万円
    e = Employee('E1', '架空', salary=11_000_000, relatives=[Relative('配偶者', 'spouse', date(1950, 1, 1), 0)])
    assert emp(run(e))['spouse'] == 320_000
    e.relatives[0].birth = date(1980, 1, 1)
    assert emp(run(e))['spouse'] == 260_000


@pytest.mark.parametrize('income,expected', [
    (620_001, 630_000), (850_000, 630_000), (850_001, 610_000), (900_001, 510_000), (950_001, 410_000),
    (1_000_001, 310_000), (1_050_001, 210_000), (1_100_001, 110_000), (1_150_001, 60_000), (1_200_001, 30_000),
    (1_230_000, 30_000), (1_230_001, 0),
])
def test_specified_relative_table(income, expected):
    e = Employee('E1', '架空', salary=5_000_000, relatives=[Relative('子', 'child', date(2005, 6, 1), income)])
    assert emp(run(e))['specified_relatives'] == expected


def test_dependent_kinds():
    e = Employee('E1', '架空', salary=6_000_000, relatives=[
        Relative('父', 'parent', date(1950, 1, 1), 0, cohabiting=True),   # 同居老親等 58万円
        Relative('母', 'parent', date(1952, 1, 1), 0, cohabiting=False),  # 老人 48万円
        Relative('子', 'child', date(2009, 1, 1), 620_000),               # 17歳 一般 38万円（所得62万円以下）
        Relative('子2', 'child', date(2009, 1, 1), 620_001),              # 所得超過 0円
    ])
    assert emp(run(e))['dependents'] == 580_000 + 480_000 + 380_000


def test_life_insurance_combined():
    # 新 50,000（32,500）＋旧 60,000（40,000）→ 4万円限度。旧だけ 40,000 → 40,000
    e = Employee('E1', '架空', salary=5_000_000, life_new_general=50_000, life_old_general=60_000)
    assert emp(run(e))['life'] == 40_000
    # 23歳未満の扶養親族あり：新 50,000×1/2＋15,000＝40,000、＋旧 40,000＝80,000 → 6万円限度
    e.relatives = [Relative('子', 'child', date(2010, 1, 1), 0)]
    assert emp(run(e))['life'] == 60_000
    # 一般・介護医療・個人年金の合計は12万円限度
    e2 = Employee('E2', '架空', salary=5_000_000, life_new_general=200_000, life_care=200_000, life_new_pension=200_000)
    assert emp(run(e2), 'E2')['life'] == 120_000


def test_earthquake():
    e = Employee('E1', '架空', salary=5_000_000, earthquake=40_000, old_long_term=30_000)
    assert emp(run(e))['earthquake'] == 50_000
    e.earthquake = 20_000
    e.old_long_term = 15_000  # 15,000×1/2＋5,000＝12,500
    assert emp(run(e))['earthquake'] == 32_500


def test_housing_and_rounding():
    # 課税給与所得 705,000 → 35,250。住宅ローン控除 30,000 → 5,250×102.1%＝5,360.25 → 5,300
    e = Employee('E1', '架空', salary=5_000_000, social_insurance=750_000, life_new_general=100_000, housing_loan_credit=30_000,
                 relatives=[Relative('配偶者', 'spouse', date(1981, 5, 1), 0), Relative('子1', 'child', date(2006, 4, 1), 0)])
    x = emp(run(e))
    assert x['housing'] == 30_000 and x['annual_tax'] == 5_300
    e.housing_loan_credit = 100_000  # 算出税額が上限
    assert emp(run(e))['annual_tax'] == 0


def test_exclusions_and_errors():
    r = run(Employee('E1', '乙欄', tax_column='otsu', salary=1_000_000),
            Employee('E2', '高額', salary=20_000_001),
            Employee('E3', '親族の所得不明', salary=3_000_000, relatives=[Relative('子', 'child', date(2010, 1, 1), None)]),
            Employee('E3', '重複', salary=1))
    s = {x['code']: x['status'] for x in r.summary['employees']}
    assert s['E1'] == 'excluded' and s['E2'] == 'excluded'
    codes = {f['code'] for f in r.findings}
    assert {'NEN_REL_INCOME', 'NEN_DUP_CODE'} <= codes
    assert r.readiness == 'blocked'


def test_boundary_income_needs_confirmation():
    e = Employee('E1', '架空', salary=5_000_000, relatives=[Relative('子', 'child', date(2012, 1, 1), 600_000)])
    r = run(e)
    assert any(c['key'].startswith('income_estimate:E1') for c in r.confirmations)
    assert r.readiness == 'needs_confirmation'


def test_other_year_is_out_of_scope():
    r = compute_nencho(NenchoInput('架空', 2025, []))
    assert r.readiness == 'blocked'
