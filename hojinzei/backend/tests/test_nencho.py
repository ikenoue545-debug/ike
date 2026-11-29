"""年末調整（令和8年分）の事例テスト。期待値は国税庁「令和8年分 年末調整のしかた」の表・速算表による手計算。"""
from __future__ import annotations

from datetime import date

import pytest

from taxengine.nencho import (Dependent, Employee, Insurance, NenchoInput, Payment, PriorJob, SelfStatus, Spouse,
                              compute_nencho)
from taxengine.nencho.engine import age_dec31, kyuyo_after
from taxengine.rules.registry import default_registry

Y = 2026
T = default_registry().find('nencho_tables', date(Y, 12, 31)).values['kyuyo_table']


def pays(total: int, social: int, withheld: int, n: int = 12) -> list[Payment]:
    """total を n 回に分けた給与（端数は最後の回）。"""
    out = []
    for i in range(n):
        g = total // n + (total % n if i == n - 1 else 0)
        s = social // n + (social % n if i == n - 1 else 0)
        w = withheld // n + (withheld % n if i == n - 1 else 0)
        out.append(Payment(date(Y, i + 1, 25), 'salary', g, s, w))
    return out


def run(*emps: Employee):
    return compute_nencho(NenchoInput(Y, '架空商事株式会社', list(emps), run_on=date(Y, 12, 20)))


def cell(r, key):
    return r.cells[key]['value']


@pytest.mark.parametrize('gross,expected', [
    (740_999, 0), (741_000, 1_000), (2_190_999, 1_450_999),
    (2_191_000, 1_451_000), (2_195_000, 1_453_000), (2_199_999, 1_456_000), (2_200_000, 1_460_000),
    (3_599_999, 2_437_200), (3_600_000, 2_440_000), (6_599_999, 4_836_800),
    (6_600_000, 4_840_000), (8_499_999, 6_549_999), (8_500_000, 6_550_000), (10_000_000, 8_050_000),
])
def test_kyuyo_table(gross, expected):
    # 国税庁の表の行：3,596,000〜3,600,000 → 2,437,200、3,600,000〜3,604,000 → 2,440,000、6,596,000〜6,600,000 → 4,836,800
    assert kyuyo_after(gross, T) == expected


def test_age_on_dec31():
    assert age_dec31(date(2004, 1, 2), Y) == 22  # 特定扶養（平成16年1月2日生まれ）
    assert age_dec31(date(2004, 1, 1), Y) == 23  # 1月1日生まれは12月31日に23歳
    assert age_dec31(date(1957, 1, 1), Y) == 70


def test_family_with_spouse_and_children():
    """給与500万円、配偶者（所得0）、20歳の子（特定扶養）、10歳の子（年少）。
    給与所得 5,000,000×80%−440,000＝3,560,000。基礎104万（489万円以下）。
    生命保険：新一般100,000 → 23歳未満の扶養親族がいる特例で 100,000/4＋30,000＝55,000、介護医療50,000 → 50,000/4＋20,000＝32,500。
    控除計 750,000＋87,500＋30,000＋380,000＋630,000＋1,040,000＝2,917,500
    課税 642,500→642,000、税額 32,100、×102.1%＝32,774 → 32,700。徴収120,000 → 87,300 の還付。"""
    e = Employee('001', '架空 一郎', date(1985, 5, 1), payments=pays(5_000_000, 750_000, 120_000),
                 spouse=Spouse('架空 花子', date(1986, 3, 3), 0),
                 dependents=[Dependent('架空 太郎', '子', date(2006, 4, 1), 0), Dependent('架空 次郎', '子', date(2016, 6, 1), 0)],
                 insurance=Insurance(life_new_general=100_000, life_new_care=50_000, quake=30_000))
    r = run(e).employees[0]
    assert r.status == 'adjusted'
    assert cell(r, 'nc:2:after') == 3_560_000
    assert cell(r, 'nc:3:life') == 87_500
    assert cell(r, 'nc:3:basic') == 1_040_000
    assert cell(r, 'nc:3:spouse') == 380_000
    assert cell(r, 'nc:3:dependent') == 630_000
    assert cell(r, 'nc:3:total') == 2_917_500
    assert cell(r, 'nc:4:taxable') == 642_000
    assert cell(r, 'nc:4:calc') == 32_100
    assert cell(r, 'nc:5:annual') == 32_700
    assert cell(r, 'nc:6:diff') == -87_300
    assert r.slip['控除対象扶養親族の数_特定'] == 1 and r.slip['16歳未満扶養親族の数'] == 1
    for c in r.cells.values():
        assert c['basis'], f'{c["key"]} に根拠がない'


def test_explicit_row_single():
    """給与2,195,000円（表の行 2,193,000〜2,196,000 → 1,453,000）、独身。基礎104万。社保300,000。
    課税 1,453,000−1,340,000＝113,000、税額 5,650 → ×102.1%＝5,768 → 5,700。"""
    r = run(Employee('002', '架空 二郎', date(2000, 2, 2), payments=pays(2_195_000, 300_000, 20_000))).employees[0]
    assert cell(r, 'nc:2:after') == 1_453_000
    assert cell(r, 'nc:5:annual') == 5_700
    assert cell(r, 'nc:6:diff') == 5_700 - 20_000


def test_adjustment_deduction_and_spouse_special():
    """給与900万円、5歳の子（年少・23歳未満）→ 所得金額調整控除（9,000,000−8,500,000）×10%＝50,000。
    給与所得 9,000,000−1,950,000＝7,050,000（850万円以上）→ 7,000,000。基礎62万（655万円超）。
    配偶者の所得100万円 → 配偶者特別控除（本人900万円以下・95万円超100万円以下）36万円。
    生命保険 新一般50,000 → 特例 50,000/2＋15,000＝40,000。
    控除計 1,300,000＋40,000＋360,000＋620,000＝2,320,000。課税 4,680,000 → 20%−427,500＝508,500
    ×102.1%＝519,178 → 519,100。徴収450,000 → 69,100 の不足。"""
    e = Employee('003', '架空 三郎', date(1980, 7, 7), payments=pays(9_000_000, 1_300_000, 450_000),
                 spouse=Spouse('架空 三子', date(1982, 1, 5), 1_000_000),
                 dependents=[Dependent('架空 小三', '子', date(2021, 8, 8), 0)],
                 insurance=Insurance(life_new_general=50_000))
    r = run(e).employees[0]
    assert cell(r, 'nc:2:adjust') == 50_000
    assert cell(r, 'nc:2:after_adj') == 7_000_000
    assert cell(r, 'nc:3:basic') == 620_000
    assert cell(r, 'nc:3:spouse_special') == 360_000
    assert cell(r, 'nc:3:life') == 40_000
    assert cell(r, 'nc:5:annual') == 519_100
    assert cell(r, 'nc:6:diff') == 69_100
    assert 'NENCHO_SPOUSE_SPECIAL' in {f['code'] for f in r.findings}


def test_specified_relative_and_cohabit_parent():
    """給与600万円。20歳の子（所得88万円）→ 特定親族特別控除（85万円超90万円以下）61万円。
    同居の父75歳（所得0）→ 同居老親等58万円。給与所得 6,000,000×80%−440,000＝4,360,000、基礎104万。
    控除計 900,000＋580,000＋610,000＋1,040,000＝3,130,000、課税 1,230,000 → 61,500 ×102.1%＝62,791 → 62,700。"""
    e = Employee('004', '架空 四郎', date(1975, 4, 4), payments=pays(6_000_000, 900_000, 100_000),
                 dependents=[Dependent('架空 学', '子', date(2006, 9, 9), 880_000),
                             Dependent('架空 父', '父', date(1951, 3, 3), 0, cohabit=True, lineal_ascendant=True)])
    r = run(e).employees[0]
    assert cell(r, 'nc:3:specified_relative') == 610_000
    assert cell(r, 'nc:3:dependent') == 580_000
    assert cell(r, 'nc:5:annual') == 62_700
    assert r.slip['控除対象扶養親族の数_うち同居老親等'] == 1


def test_prior_job_and_housing_loan():
    """前職分を合算し、住宅借入金等特別控除（算出税額が限度）を差し引く。
    給与 3,000,000（当社2,000,000＋前職1,000,000）→ 2,999,999 帯：3,000,000×70%−80,000＝2,020,000。
    控除 社保450,000＋基礎1,040,000＝1,490,000、課税 530,000 → 26,500。住宅ローン 100,000 → 26,500 まで → 年税額0。"""
    e = Employee('005', '架空 五郎', date(1990, 5, 5), payments=pays(2_000_000, 300_000, 30_000),
                 prior_jobs=[PriorJob('架空前職株式会社', 1_000_000, 150_000, 20_000)], housing_loan_credit=100_000,
                 joined_on=date(Y, 5, 1))
    r = run(e).employees[0]
    assert cell(r, 'nc:2:after') == 2_020_000
    assert cell(r, 'nc:4:calc') == 26_500
    assert cell(r, 'nc:5:housing') == 26_500
    assert cell(r, 'nc:5:annual') == 0
    assert cell(r, 'nc:6:diff') == -50_000
    assert r.slip['支払金額'] == 2_000_000 and r.slip['前職分の支払金額'] == 1_000_000


def test_exclusions_and_blocks():
    otsu = Employee('006', '架空 六郎', date(1990, 1, 1), tax_column='otsu', payments=pays(1_200_000, 0, 36_000))
    high = Employee('007', '架空 七郎', date(1970, 1, 1), payments=pays(21_000_000, 1_500_000, 3_000_000))
    missing = Employee('008', '架空 八郎', date(1990, 1, 1), payments=pays(3_000_000, 400_000, 50_000),
                       dependents=[Dependent('架空 八子', '子', date(2010, 1, 1), None)])
    dup = Employee('008', '別人 八太', date(1991, 1, 1), payments=pays(3_000_000, 400_000, 50_000))
    res = run(otsu, high, missing, dup)
    st = [r.status for r in res.employees]
    assert st == ['excluded', 'excluded', 'blocked', 'blocked']
    assert '重複' in res.employees[3].status_reason
    assert res.totals['adjusted'] == 0


def test_run_before_december_is_critical():
    e = Employee('009', '架空 九郎', date(1990, 1, 1), payments=pays(3_000_000, 400_000, 50_000))
    r = compute_nencho(NenchoInput(Y, '架空', [e], run_on=date(Y, 11, 20))).employees[0]
    assert r.status == 'blocked'


def test_life_insurance_old_and_new_combined():
    """新旧の両方：一般 新30,000→25,000、旧60,000→40,000。合計65,000 → 4万円限度、ただし旧だけの40,000以上 → 40,000。
    （23歳未満の扶養親族なし）"""
    from taxengine.nencho.engine import life_deduction
    v = default_registry().find('nencho_tables', date(Y, 12, 31)).values
    total, parts = life_deduction(Insurance(life_new_general=30_000, life_old_general=60_000), False, v)
    assert parts['general'] == 40_000
    total, parts = life_deduction(Insurance(life_old_general=200_000), False, v)
    assert parts['general'] == 50_000
