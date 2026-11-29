"""年末調整の計算。

順序（国税庁「年末調整のしかた」の手順 8〜12）：
  1 給与・徴収税額の集計（前職分を含む）
  2 給与所得控除後の給与等の金額（表）→ 所得金額調整控除 → 本人の合計所得金額
  3 所得控除（社会保険料・小規模企業共済等・生命保険料・地震保険料・障害者等・配偶者・扶養・特定親族・基礎）
  4 課税給与所得金額（1,000円未満切捨て）→ 算出所得税額（速算表）
  5 住宅借入金等特別控除 → 年調所得税額 → ×102.1%（100円未満切捨て）＝年調年税額
  6 過不足額
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal, ROUND_CEILING, ROUND_DOWN
from typing import Any, Optional

from ..cells import Ctx
from ..money import floor_unit
from ..rules.registry import RuleRegistry, RuleVersion, default_registry
from .model import Dependent, Employee, NenchoInput

B = {
    'kyuyo': ['所得税法第28条', '所得税法第190条第2号', '租税特別措置法第29条の4', '年末調整等のための給与所得控除後の給与等の金額の表（令和8年分）'],
    'adjust': ['租税特別措置法第41条の3の11'],
    'social': ['所得税法第74条'], 'mutual': ['所得税法第75条'],
    'life': ['所得税法第76条', '令和8年度税制改正（23歳未満の扶養親族がいる場合の一般生命保険料控除の特例）'],
    'quake': ['所得税法第77条', '平成18年度改正法附則第10条（旧長期損害保険料）'],
    'disability': ['所得税法第79条'], 'widow': ['所得税法第80条'], 'single_parent': ['所得税法第81条'],
    'student': ['所得税法第82条'], 'spouse': ['所得税法第83条'], 'spouse_special': ['所得税法第83条の2'],
    'dependent': ['所得税法第84条', '租税特別措置法第41条の16'], 'specified_relative': ['所得税法第84条の2'],
    'basic': ['所得税法第86条', '租税特別措置法第41条の16の2'],
    'tax': ['所得税法第89条', '所得税法第190条'], 'housing': ['租税特別措置法第41条の2の2'],
    'recon': ['東日本大震災からの復興のための施策を実施するために必要な財源の確保に関する特別措置法第13条・第28条'],
    'diff': ['所得税法第191条', '所得税法第192条'],
}


def age_dec31(birth: date, year: int) -> int:
    """12月31日現在の年齢（年齢計算ニ関スル法律。1月1日生まれは前年の12月31日に1つ上がる）。"""
    a = year - birth.year
    if (birth.month, birth.day) == (1, 1):
        a += 1
    return a


def _ceil(d: Decimal) -> int:
    return int(d.to_integral_value(rounding=ROUND_CEILING))


def _floor(d: Decimal) -> int:
    return int(d.to_integral_value(rounding=ROUND_DOWN))


def kyuyo_after(gross: int, t: dict) -> int:
    """年末調整等のための給与所得控除後の給与等の金額。"""
    if gross < t['zero_below']:
        return 0
    if gross < t['flat_minus_below']:
        return gross - t['flat_minus']
    for lo, hi, v in t['explicit_rows']:
        if lo <= gross < hi:
            return v
    for b in t['bands']:
        if gross >= b['from'] and (b['to'] is None or gross < b['to']):
            base = gross - (gross - b['from']) % b['step'] if b['step'] > 1 else gross
            return _floor(Decimal(base) * Decimal(b['rate'])) - b['minus']
    raise ValueError(gross)


def _step(amount: int, table: list) -> int:
    """保険料の控除額の段階表：[上限, 率, 加算]。1円未満切上げ。"""
    if amount <= 0:
        return 0
    for upper, rate, plus in table:
        if upper is None or amount <= upper:
            return _ceil(Decimal(amount) * Decimal(rate)) + plus
    raise ValueError(amount)


def life_deduction(ins, u23: bool, v: dict) -> tuple[int, dict]:
    new_t = v['life_new_u23'] if u23 else v['life_new']
    cap = v['life_combined_cap_u23'] if u23 else v['life_combined_cap']

    def combine(new_amt: int, old_amt: int, new_table, cap_):
        n, o = _step(new_amt, new_table), _step(old_amt, v['life_old'])
        if new_amt and old_amt:
            return max(o, min(n + o, cap_))
        return n if new_amt else o

    general = combine(ins.life_new_general, ins.life_old_general, new_t, cap)
    care = _step(ins.life_new_care, v['life_new'])
    pension = combine(ins.life_new_pension, ins.life_old_pension, v['life_new'], v['life_combined_cap'])
    total = min(general + care + pension, v['life_total_cap'])
    return total, {'general': general, 'care': care, 'pension': pension}


def quake_deduction(ins, v: dict) -> int:
    q = min(ins.quake, v['quake_cap'])
    o = _step(ins.quake_old_long_term, v['quake_old'])
    return min(q + o, v['quake_cap'])


def basic_deduction(total_income: int, v: dict) -> int:
    for upper, amt in v['basic']:
        if total_income <= upper:
            return amt
    return 0


def income_tax(taxable: int, v: dict) -> Optional[int]:
    for upper, rate, minus in v['income_tax']:
        if taxable <= upper:
            return _floor(Decimal(taxable) * Decimal(rate)) - minus
    return None


@dataclass
class DependentResult:
    name: str
    age: int
    kind: str  # general specified elderly elderly_cohabit_parent under16 specified_relative excluded
    deduction: int
    disability_deduction: int
    note: str = ''


@dataclass
class EmployeeResult:
    code: str
    name: str
    status: str  # adjusted 年末調整した | excluded 対象外 | blocked 資料不足で計算できない
    status_reason: str
    cells: dict[str, dict] = field(default_factory=dict)
    findings: list[dict] = field(default_factory=list)
    dependents: list[DependentResult] = field(default_factory=list)
    slip: dict[str, Any] = field(default_factory=dict)  # 源泉徴収票の主な欄
    summary: dict[str, Any] = field(default_factory=dict)


def _excluded(e: Employee, reason: str) -> EmployeeResult:
    return EmployeeResult(e.code, e.name, 'excluded', reason)


def compute_employee(e: Employee, year: int, rule: RuleVersion, run_on: Optional[date] = None) -> EmployeeResult:
    v = rule.values
    ctx = Ctx()
    ctx.use_rule(rule)
    target = [{'type': 'employee', 'id': e.code}]

    def find(code, sev, title, msg, action):
        ctx.finding(code, sev, '年末調整', title, msg, action, target)

    # --- 対象の判定 --------------------------------------------------------------
    if e.tax_column != 'kou':
        return _excluded(e, '乙欄（扶養控除等申告書の提出なし）のため年末調整の対象外（所得税法第190条）')
    if not e.resident:
        return _excluded(e, '非居住者のため年末調整の対象外')
    if e.left_on and e.left_on < date(year, 12, 31) and e.left_on.year == year:
        return _excluded(e, f'{e.left_on.isoformat()} に退職（年の途中の退職者は原則として年末調整の対象外。死亡退職・12月の給与支払後の退職・年収103万円以下等の例外は要確認）')

    pays = [p for p in e.payments if p.paid_on.year == year]
    if len(pays) != len(e.payments):
        find('NENCHO_PAY_OTHER_YEAR', 'warning', '他の年に支払った給与が含まれています',
             f'{len(e.payments) - len(pays)} 件を除いて集計しました。', '支給日（支払確定日）を確認してください。')
    gross_main = sum(p.gross for p in pays)
    gross_prior = sum(j.gross for j in e.prior_jobs)
    gross = gross_main + gross_prior
    if gross > v['max_salary']:
        return _excluded(e, f'給与の収入金額が {v["max_salary"]:,} 円を超えるため年末調整の対象外（所得税法第190条）')
    for j in e.prior_jobs:
        if not j.has_slip:
            find('NENCHO_PRIOR_SLIP', 'critical', '前職の源泉徴収票がありません',
                 f'前職（{j.payer}）の源泉徴収票がないと前職分を合算できません。', '本人から源泉徴収票を受け取ってください。')
    if e.joined_on and e.joined_on.year == year and e.joined_on.month > 1 and not e.prior_jobs:
        find('NENCHO_MIDYEAR_NO_PRIOR', 'warning', '年の途中の入社で、前職分の申告がありません',
             f'{e.joined_on.isoformat()} 入社。前職がなかったか本人に確認してください。', '前職の有無を確認する。')
    if run_on and run_on < date(year, 12, 1):
        find('NENCHO_RUN_BEFORE_DEC', 'critical', '12月1日より前に年末調整しようとしています',
             '令和8年分は、扶養親族等の所得要件の改正が12月1日以後に支払う給与から適用されます。',
             '12月の最後の給与の支払の際に年末調整してください。')

    social_withheld = sum(p.social_insurance for p in pays) + sum(j.social_insurance for j in e.prior_jobs)
    withheld = sum(p.tax_withheld for p in pays) + sum(j.tax_withheld for j in e.prior_jobs)

    ctx.put('nc:1:gross', gross, label='給与・賞与の収入金額（前職分を含む）', formula='Σ課税支給額＋前職の支払金額', basis=['所得税法第190条'], source='input')
    ctx.put('nc:1:withheld', withheld, label='徴収済み税額（前職分を含む）', formula='Σ源泉徴収税額', basis=['所得税法第190条'], source='input')

    after = kyuyo_after(gross, v['kyuyo_table'])
    ctx.put('nc:2:after', after, label='給与所得控除後の給与等の金額', formula='令和8年分の表による', refs=['nc:1:gross'], basis=B['kyuyo'])

    # --- 扶養・配偶者の判定 ------------------------------------------------------------
    deps: list[DependentResult] = []
    u23 = False
    special_disabled_family = e.self_status.disability == 'special'
    dep_total = 0
    disab_total = 0
    specified_relative_total = 0
    missing_income = False
    lim = v['dependent_income_limit']
    for d in e.dependents:
        a = age_dec31(d.birth, year)
        if d.income is None:
            missing_income = True
            find('NENCHO_DEP_INCOME_MISSING', 'critical', f'扶養親族（{d.name}）の所得の見積額がありません',
                 '所得の見積額がないと、扶養控除・特定親族特別控除の対象か判定できません。',
                 '扶養控除等申告書の「所得の見積額」を本人に確認してください。')
            deps.append(DependentResult(d.name, a, 'unknown', 0, 0, '所得の見積額なし'))
            continue
        kind, ded, note = 'excluded', 0, ''
        within = d.income <= lim
        if within:
            if a < 16:
                kind = 'under16'
            elif not d.resident and 30 <= a < 70 and d.nonresident_proof not in ('study', 'disabled', 'remit38'):
                kind, note = 'excluded', '30歳以上70歳未満の非居住者で、留学・障害者・38万円以上の送金のいずれにも当たらない'
            elif 19 <= a <= 22:
                kind, ded = 'specified', v['dependent']['specified']
            elif a >= 70:
                if d.cohabit and d.lineal_ascendant:
                    kind, ded = 'elderly_cohabit_parent', v['dependent']['elderly_cohabit_parent']
                else:
                    kind, ded = 'elderly', v['dependent']['elderly']
            else:
                kind, ded = 'general', v['dependent']['general']
            if not d.resident and kind != 'excluded':
                find('NENCHO_DEP_NONRESIDENT', 'warning', f'非居住者の親族（{d.name}）を控除の対象にしています',
                     '親族関係書類と送金関係書類（留学の場合は留学ビザ等書類）が必要です。', '書類の提出を確認してください。')
        elif 19 <= a <= 22 and d.income <= v['specified_relative'][-1][0]:
            for upper, amt in v['specified_relative']:
                if d.income <= upper:
                    kind, ded = 'specified_relative', amt
                    break
            specified_relative_total += ded
            find('NENCHO_SPECIFIED_RELATIVE', 'warning', f'{d.name} は特定親族特別控除の対象です',
                 f'合計所得の見積額 {d.income:,} 円により {ded:,} 円。', '特定親族特別控除申告書の提出と所得の見積額を確認してください。')
        else:
            note = f'合計所得の見積額 {d.income:,} 円が {lim:,} 円を超える'
        if kind not in ('specified_relative',):
            dep_total += ded
        if abs(d.income - lim) <= 50000:
            find('NENCHO_DEP_INCOME_BOUNDARY', 'warning', f'{d.name} の所得の見積額が要件の境目に近いです',
                 f'見積額 {d.income:,} 円（要件 {lim:,} 円以下）。', '年間の収入の見込みを本人に確認してください。')
        dis = 0
        if within and d.disability:
            if d.disability == 'special':
                dis = v['disability']['special_cohabit'] if d.cohabit else v['disability']['special']
                special_disabled_family = True
            else:
                dis = v['disability']['general']
        disab_total += dis
        if a < 23 and within:
            u23 = True
        deps.append(DependentResult(d.name, a, kind, ded, dis, note))

    # 本人の障害者等
    ss = e.self_status
    if ss.disability:
        disab_total += v['disability']['special'] if ss.disability == 'special' else v['disability']['general']

    # 所得金額調整控除（子ども・特別障害者等を有する者等）
    adj = 0
    if gross > v['adjust_threshold']:
        sp_special = bool(e.spouse and e.spouse.disability == 'special' and e.spouse.income is not None
                          and e.spouse.income <= v['spouse_income_limit'])
        if special_disabled_family or u23 or sp_special:
            adj = _ceil((Decimal(min(gross, v['adjust_cap']) - v['adjust_threshold'])) * Decimal(v['adjust_rate']))
    ctx.put('nc:2:adjust', adj, label='所得金額調整控除額', formula='（収入金額（1,000万円上限）−850万円）×10%（1円未満切上げ）',
            refs=['nc:1:gross'], basis=B['adjust'])
    after_adj = max(after - adj, 0)
    ctx.put('nc:2:after_adj', after_adj, label='給与所得控除後の給与等の金額（調整控除後）', formula='「給与所得控除後」−「所得金額調整控除額」',
            refs=['nc:2:after', 'nc:2:adjust'], basis=B['kyuyo'])
    if e.other_income is None:
        find('NENCHO_OTHER_INCOME_MISSING', 'critical', '給与以外の所得の見積額がありません',
             '基礎控除・配偶者控除の判定に本人の合計所得金額が必要です。', '基礎控除申告書を確認してください（ない場合は0円と記入）。')
    total_income = after_adj + (e.other_income or 0)
    ctx.put('nc:2:total_income', total_income, label='本人の合計所得金額（見積額）', formula='給与所得＋給与以外の所得の見積額',
            refs=['nc:2:after_adj'], basis=B['basic'])

    # 本人の寡婦・ひとり親・勤労学生
    if ss.widow and ss.single_parent:
        find('NENCHO_WIDOW_AND_SINGLE', 'critical', '寡婦とひとり親の両方が選ばれています', '両方は受けられません。', '申告書を確認してください。')
    widow = single = student = 0
    if ss.single_parent:
        if total_income <= v['widow_income_limit']:
            single = v['single_parent']
        else:
            find('NENCHO_SINGLE_INCOME', 'warning', 'ひとり親控除の所得要件を超えています', f'合計所得 {total_income:,} 円（500万円以下が要件）。', '控除しません。確認してください。')
    elif ss.widow:
        if total_income <= v['widow_income_limit']:
            widow = v['widow']
        else:
            find('NENCHO_WIDOW_INCOME', 'warning', '寡婦控除の所得要件を超えています', f'合計所得 {total_income:,} 円（500万円以下が要件）。', '控除しません。確認してください。')
    if ss.working_student:
        if total_income <= v['working_student_income_limit'] and ss.student_non_work_income <= 100000:
            student = v['working_student']
        else:
            find('NENCHO_STUDENT_INCOME', 'warning', '勤労学生控除の所得要件を満たしていません',
                 f'合計所得 {total_income:,} 円（{v["working_student_income_limit"]:,} 円以下）、給与以外 {ss.student_non_work_income:,} 円（10万円以下）。', '控除しません。確認してください。')

    # 配偶者控除・配偶者特別控除
    spouse_ded = spouse_special = 0
    spouse_kind = ''
    if e.spouse:
        sp = e.spouse
        if sp.income is None:
            find('NENCHO_SPOUSE_INCOME_MISSING', 'critical', '配偶者の所得の見積額がありません', '配偶者控除等の判定ができません。', '配偶者控除等申告書を確認してください。')
        else:
            if sp.disability and sp.income <= v['spouse_income_limit']:
                disab_total += (v['disability']['special_cohabit'] if sp.cohabit else v['disability']['special']) if sp.disability == 'special' else v['disability']['general']
            if total_income <= v['spouse_deduction'][-1][0]:
                if sp.income <= v['spouse_income_limit']:
                    elderly = age_dec31(sp.birth, year) >= 70
                    for upper, amt, amt_old in v['spouse_deduction']:
                        if total_income <= upper:
                            spouse_ded = amt_old if elderly else amt
                            spouse_kind = '老人控除対象配偶者' if elderly else '控除対象配偶者'
                            break
                elif sp.income <= v['spouse_special_upper']:
                    bands = v['spouse_special']['bands']
                    idx = next(i for i, ub in enumerate(bands) if sp.income <= ub)
                    for upper, amounts in v['spouse_special']['by_self']:
                        if total_income <= upper:
                            spouse_special = amounts[idx]
                            spouse_kind = '配偶者特別控除'
                            break
                    find('NENCHO_SPOUSE_SPECIAL', 'warning', '配偶者特別控除の対象です', f'配偶者の合計所得の見積額 {sp.income:,} 円により {spouse_special:,} 円。',
                         '配偶者の年間の所得の見込みを確認してください（年末調整後に見積りが違えば再調整）。')
                if abs(sp.income - v['spouse_income_limit']) <= 50000:
                    find('NENCHO_SPOUSE_BOUNDARY', 'warning', '配偶者の所得の見積額が要件の境目に近いです',
                         f'見積額 {sp.income:,} 円（配偶者控除は {v["spouse_income_limit"]:,} 円以下）。', '配偶者の年間の収入の見込みを確認してください。')
            if not sp.resident and (spouse_ded or spouse_special):
                find('NENCHO_SPOUSE_NONRESIDENT', 'warning', '非居住者の配偶者を控除の対象にしています', '親族関係書類と送金関係書類が必要です。', '書類を確認してください。')

    # 保険料
    ins = e.insurance
    social = social_withheld + ins.social_declared
    life, life_parts = life_deduction(ins, u23, v)
    quake = quake_deduction(ins, v)
    for item in ins.certificate_missing:
        find('NENCHO_CERT_MISSING', 'critical', f'保険料の証明書がありません（{item}）', '証明書の添付が必要なもの（生命保険料・地震保険料・国民年金保険料など）は、証明書がないと控除できません。', '証明書を受け取ってください。')
    basic = basic_deduction(total_income, v)

    put = lambda k, val, label, basis, formula='': ctx.put(f'nc:3:{k}', val, label=label, basis=basis, formula=formula)  # noqa: E731
    put('social', social, '社会保険料控除額', B['social'], '給与から差し引いた額＋申告分')
    put('mutual', ins.small_business_mutual, '小規模企業共済等掛金控除額', B['mutual'])
    put('life', life, '生命保険料控除額', B['life'], f'一般{life_parts["general"]:,}＋介護医療{life_parts["care"]:,}＋個人年金{life_parts["pension"]:,}（合計12万円限度）'
        + ('。23歳未満の扶養親族がいるため一般の新契約は限度6万円の特例' if u23 else ''))
    put('quake', quake, '地震保険料控除額', B['quake'])
    put('disability', disab_total, '障害者控除額', B['disability'])
    put('widow', widow, '寡婦控除額', B['widow'])
    put('single_parent', single, 'ひとり親控除額', B['single_parent'])
    put('student', student, '勤労学生控除額', B['student'])
    put('spouse', spouse_ded, '配偶者控除額', B['spouse'])
    put('spouse_special', spouse_special, '配偶者特別控除額', B['spouse_special'])
    put('dependent', dep_total, '扶養控除額', B['dependent'])
    put('specified_relative', specified_relative_total, '特定親族特別控除額', B['specified_relative'])
    put('basic', basic, '基礎控除額', B['basic'], '本人の合計所得金額による')
    deductions = sum(ctx.val(f'nc:3:{k}') for k in ('social', 'mutual', 'life', 'quake', 'disability', 'widow', 'single_parent',
                                                     'student', 'spouse', 'spouse_special', 'dependent', 'specified_relative', 'basic'))
    ctx.put('nc:3:total', deductions, label='所得控除額の合計額', formula='上の各控除の合計', basis=['所得税法第87条'])

    taxable = floor_unit(max(after_adj - deductions, 0), 1000)
    ctx.put('nc:4:taxable', taxable, label='課税給与所得金額', formula='（調整控除後の給与所得−所得控除の合計）1,000円未満切捨て', refs=['nc:2:after_adj', 'nc:3:total'], basis=B['tax'])
    calc = income_tax(taxable, v)
    if calc is None:
        find('NENCHO_TAXABLE_OVER', 'critical', '課税給与所得金額が速算表の上限を超えています', '年末調整の対象外です。', '本人に確定申告を案内してください。')
        calc = 0
    ctx.put('nc:4:calc', calc, label='算出所得税額', formula='速算表（5%〜40%）', refs=['nc:4:taxable'], basis=B['tax'])
    housing = 0
    if e.housing_loan_first_year:
        find('NENCHO_HOUSING_FIRST', 'warning', '住宅借入金等特別控除の初年度です', '初年度は確定申告が必要で、年末調整では控除しません。', '本人に確定申告を案内してください。')
    elif e.housing_loan_credit:
        housing = min(e.housing_loan_credit, calc)
        find('NENCHO_HOUSING', 'info', '住宅借入金等特別控除を適用しました', f'申告書の控除額 {e.housing_loan_credit:,} 円（算出所得税額が限度）。',
             '住宅借入金等特別控除申告書と年末残高等証明書の金額を確認してください。')
    ctx.put('nc:5:housing', housing, label='（特定増改築等）住宅借入金等特別控除額', formula='申告書の額（算出所得税額が限度）', refs=['nc:4:calc'], basis=B['housing'])
    base = calc - housing
    ctx.put('nc:5:base', base, label='年調所得税額', formula='算出所得税額−住宅借入金等特別控除額', refs=['nc:4:calc', 'nc:5:housing'], basis=B['tax'])
    annual = floor_unit(_floor(Decimal(base) * Decimal(v['reconstruction_rate'])), 100)
    ctx.put('nc:5:annual', annual, label='年調年税額', formula='年調所得税額×102.1%（100円未満切捨て）', refs=['nc:5:base'], basis=B['recon'])
    diff = annual - withheld
    ctx.put('nc:6:diff', diff, label='差引超過額（−）又は不足額（＋）', formula='年調年税額−徴収済み税額', refs=['nc:5:annual', 'nc:1:withheld'], basis=B['diff'])

    for fl in e.flags:
        find('NENCHO_READ_FLAG', 'warning', f'読み取りに自信がない箇所：{fl.get("item", "")}', fl.get('reason', ''), '原本で確認してください。')
    if missing_income:
        status, reason = 'blocked', '資料不足（扶養親族の所得の見積額）'
    elif any(f.severity == 'critical' for f in ctx.findings):
        status, reason = 'blocked', '重大エラーあり'
    else:
        status, reason = 'adjusted', ''

    counts = {k: sum(1 for d in deps if d.kind == k) for k in ('specified', 'elderly', 'elderly_cohabit_parent', 'general', 'under16', 'specified_relative')}
    slip = {
        '支払金額': gross_main, '給与所得控除後の金額（調整控除後）': after_adj, '所得控除の額の合計額': deductions,
        '源泉徴収税額': annual, '控除対象配偶者の有無等': spouse_kind or 'なし',
        '配偶者（特別）控除の額': spouse_ded + spouse_special,
        '控除対象扶養親族の数_特定': counts['specified'], '控除対象扶養親族の数_老人': counts['elderly'] + counts['elderly_cohabit_parent'],
        '控除対象扶養親族の数_うち同居老親等': counts['elderly_cohabit_parent'], '控除対象扶養親族の数_その他': counts['general'],
        '16歳未満扶養親族の数': counts['under16'], '社会保険料等の金額': social + ins.small_business_mutual,
        '生命保険料の控除額': life, '地震保険料の控除額': quake, '住宅借入金等特別控除の額': housing,
        '基礎控除の額': basic, '所得金額調整控除額': adj, '特定親族特別控除の額': specified_relative_total,
        '前職分の支払金額': gross_prior,
    }
    res = EmployeeResult(e.code, e.name, status, reason, {k: c.to_dict() for k, c in ctx.cells.items()},
                         [f.to_dict() for f in ctx.findings], deps, slip,
                         {'gross': gross, 'withheld': withheld, 'annual': annual, 'diff': diff, 'taxable': taxable})
    return res


@dataclass
class NenchoResult:
    year: int
    employer: str
    rule: dict
    employees: list[EmployeeResult]

    @property
    def totals(self) -> dict[str, int]:
        adj = [r for r in self.employees if r.status == 'adjusted']
        return {
            'employees': len(self.employees), 'adjusted': len(adj),
            'excluded': sum(1 for r in self.employees if r.status == 'excluded'),
            'blocked': sum(1 for r in self.employees if r.status == 'blocked'),
            'refund': -sum(r.summary['diff'] for r in adj if r.summary['diff'] < 0),
            'shortfall': sum(r.summary['diff'] for r in adj if r.summary['diff'] > 0),
            'gross': sum(r.summary['gross'] for r in adj), 'annual': sum(r.summary['annual'] for r in adj),
        }


def compute_nencho(inp: NenchoInput, registry: Optional[RuleRegistry] = None) -> NenchoResult:
    reg = registry or default_registry()
    rule = reg.find('nencho_tables', date(inp.year, 12, 31))
    if rule is None or not rule.usable:
        raise ValueError(f'{inp.year}年分の年末調整のルールが未登録です（確認済みの版がない）')
    seen: dict[str, str] = {}
    out = []
    for e in inp.employees:
        r = compute_employee(e, inp.year, rule, inp.run_on)
        if e.code in seen and seen[e.code] != e.name:
            r.status, r.status_reason = 'blocked', f'社員番号 {e.code} が別の人（{seen[e.code]}）と重複（停止）'
            r.findings.append({'code': 'NENCHO_CODE_DUP', 'severity': 'critical', 'severity_label': '重大エラー', 'category': '年末調整',
                               'title': '社員番号の重複', 'message': r.status_reason, 'action': '社員番号を確認してください。',
                               'targets': [{'type': 'employee', 'id': e.code}], 'fingerprint': f'dup-{e.code}'})
        seen.setdefault(e.code, e.name)
        out.append(r)
    return NenchoResult(inp.year, inp.employer, rule.to_dict(), out)
