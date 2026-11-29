"""年末調整（令和8年分）の計算。設計書 §7・§14（8〜10）。

国税庁「令和8年分 年末調整のしかた」の手順：
  給与所得控除後の給与等の金額 → 所得金額調整控除 → 所得控除（基礎・配偶者・扶養・特定親族・障害者等・保険料）
  → 課税給与所得金額（1,000円未満切捨て）→ 算出所得税額（速算表）→ 住宅借入金等特別控除
  → 年調年税額（×102.1%、100円未満切捨て）→ 過不足額
個人番号（マイナンバー）は入力に持たない。欄のキーは 'nen:<社員番号>:<項目>'。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal, ROUND_CEILING, ROUND_DOWN
from typing import Optional

from ..money import fmt_yen
from ..rules.registry import RuleRegistry, default_registry
from ..taxresult import TaxCtx, TaxResult

RELATIONS = {'spouse': '配偶者', 'child': '子', 'parent': '父母・祖父母（直系尊属）', 'other': 'その他の親族'}
DISABILITY = {'none': 'なし', 'general': '障害者', 'special': '特別障害者'}
BOUNDARY_MARGIN = 50_000  # 所得要件の前後この金額以内なら見積額の確認を求める


@dataclass
class Relative:
    key: str  # 扶養親族の識別（氏名の代わりの記号でもよい）
    relation: str  # spouse | child | parent | other
    birth: date
    income: Optional[int]  # 合計所得金額の見積額（None は未記入）
    cohabiting: bool = True  # 同居
    disability: str = 'none'
    nonresident: bool = False  # 国外居住
    nonresident_exception: bool = False  # 国外居住の30〜69歳で、留学・障害者・38万円以上の送金のいずれかに当たる（資料あり）
    died_on: Optional[date] = None  # 年の途中で死亡（その時の現況で判定）


@dataclass
class Employee:
    code: str  # 社員番号
    name: str
    birth: Optional[date] = None
    tax_column: str = 'kou'  # kou 甲欄 | otsu 乙欄
    resident: bool = True
    employed_at_year_end: bool = True
    salary: int = 0  # 本年の給与・賞与の支給総額（この勤務先）
    withheld: int = 0  # 本年の徴収済み税額（この勤務先）
    social_insurance: int = 0  # 給与等から控除した社会保険料
    prior_salary: int = 0  # 前職分の給与（源泉徴収票）
    prior_withheld: int = 0
    prior_social_insurance: int = 0
    declared_social_insurance: int = 0  # 申告による社会保険料（国民年金等）
    small_business_mutual: int = 0  # 小規模企業共済等掛金
    life_new_general: int = 0
    life_old_general: int = 0
    life_care: int = 0
    life_new_pension: int = 0
    life_old_pension: int = 0
    earthquake: int = 0
    old_long_term: int = 0
    housing_loan_credit: int = 0  # 住宅借入金等特別控除申告書の控除額（計算後）
    housing_loan_first_year: bool = False
    other_income: int = 0  # 給与以外の所得の合計所得金額の見積額
    disability: str = 'none'
    widow: bool = False
    single_parent: bool = False
    working_student: bool = False
    non_work_income: int = 0  # 勤労学生：勤労以外の所得
    relatives: list[Relative] = field(default_factory=list)


@dataclass
class NenchoInput:
    company_name: str
    year: int
    employees: list[Employee] = field(default_factory=list)
    confirmed: dict[str, bool] = field(default_factory=dict)


def age_at(birth: date, on: date) -> int:
    """年齢計算ニ関スル法律による年齢（誕生日の前日に1歳加算）。on の現況。"""
    from datetime import timedelta
    d = on + timedelta(days=1)
    return d.year - birth.year - ((d.month, d.day) < (birth.month, birth.day))


def _floor(x: Decimal) -> int:
    return int(x.to_integral_value(rounding=ROUND_DOWN))


def salary_income_after_deduction(salary: int, t: dict) -> int:
    """令和8年分の年末調整等のための給与所得控除後の給与等の金額。"""
    if salary < t['zero_below']:
        return 0
    if salary < t['minus_740k_below']:
        return salary - 740_000
    for lo, hi, val in t['fixed_rows']:
        if lo <= salary < hi:
            return val
    if salary < t['band4000_70_below']:
        a = salary // 4000 * 4000
        return _floor(Decimal(a) * Decimal('0.7')) - 80_000
    if salary < t['band4000_80_below']:
        a = salary // 4000 * 4000
        return _floor(Decimal(a) * Decimal('0.8')) - 440_000
    if salary < t['rate90_below']:
        return _floor(Decimal(salary) * Decimal('0.9')) - 1_100_000
    return salary - 1_950_000


def _tier(table: list, amount: int) -> int:
    """[[上限, 率, 加算], ...] の表（生命保険料等）。"""
    if amount <= 0:
        return 0
    for limit, rate, add in table:
        if limit is None or amount <= limit:
            return _floor(Decimal(amount) * Decimal(rate)) + add if rate != '0' else add
    return 0


def _lookup(table: list, amount: int):
    for limit, value in table:
        if limit is None or amount <= limit:
            return value
    return None


def compute_nencho(inp: NenchoInput, registry: Optional[RuleRegistry] = None) -> TaxResult:
    reg = registry or default_registry()
    ctx = TaxCtx(inp.confirmed)
    rv = reg.find('nencho', date(inp.year, 12, 31))
    if not ctx.require_rule(rv, 'nencho', f'{inp.year}年分の年末調整'):
        if rv is not None and rv.status == 'not_applicable':
            ctx.finding('NEN_YEAR', 'critical', '対象外', f'{inp.year}年分は対象外です', '令和8年分にだけ対応しています。', '別の方法で計算してください。')
        return ctx.result('nencho', '年末調整', {'company_name': inp.company_name, 'year': inp.year, 'employees': []})
    v = rv.values
    year_end = date(inp.year, 12, 31)
    rows = []
    seen = set()
    for e in inp.employees:
        if e.code in seen:
            ctx.finding('NEN_DUP_CODE', 'critical', '入力', '社員番号が重複しています', f'社員番号 {e.code}。',
                        '社員番号を確認してください（別人に同じ番号があると TPS9000 の読込で上書きされます）。', [{'type': 'employee', 'key': e.code}])
            continue
        seen.add(e.code)
        rows.append(_employee(ctx, e, v, year_end))
    view = ctx.view('nen', f'{inp.year}年分 年末調整一覧', '年末調整一覧表', [('salary', '支給金額'), ('annual_tax', '年調年税額'),
                                                                     ('withheld', '徴収済み'), ('diff', '差引過不足')])
    for r in rows:
        if r['status'] == 'computed':
            view.row(r['code'], r['name'], {'salary': f'nen:{r["code"]}:salary_total', 'annual_tax': f'nen:{r["code"]}:annual_tax',
                                            'withheld': f'nen:{r["code"]}:withheld_total', 'diff': f'nen:{r["code"]}:diff'})
    computed = [r for r in rows if r['status'] == 'computed']
    summary = {
        'company_name': inp.company_name, 'year': inp.year, 'employees': rows,
        'count': len(rows), 'computed': len(computed), 'excluded': len(rows) - len(computed),
        'refund_total': sum(-r['diff'] for r in computed if r['diff'] is not None and r['diff'] < 0),
        'collect_total': sum(r['diff'] for r in computed if r['diff'] is not None and r['diff'] > 0),
    }
    return ctx.result('nencho', '年末調整', summary)


def _employee(ctx: TaxCtx, e: Employee, v: dict, year_end: date) -> dict:
    K = lambda item: f'nen:{e.code}:{item}'  # noqa: E731
    tgt = [{'type': 'employee', 'key': e.code}]
    base = {'code': e.code, 'name': e.name}
    reasons = []
    total_salary = e.salary + e.prior_salary
    if e.tax_column != 'kou':
        reasons.append('乙欄（扶養控除等申告書の提出なし）')
    if not e.resident:
        reasons.append('非居住者')
    if total_salary > v['salary_limit']:
        reasons.append('給与の収入金額が2,000万円超')
    if not e.employed_at_year_end:
        reasons.append('年の途中で退職（年末調整の対象かは退職理由による）')
    if reasons:
        ctx.finding('NEN_EXCLUDED', 'info', '対象外', f'{e.name}（{e.code}）は年末調整の対象外です', '、'.join(reasons),
                    '源泉徴収票の作成・確定申告の案内を別に行ってください。', tgt)
        return {**base, 'status': 'excluded', 'reasons': reasons, 'diff': None}
    if e.widow and e.single_parent:
        ctx.finding('NEN_WIDOW_SINGLE', 'critical', '入力', f'{e.name}：寡婦控除とひとり親控除は重ねて受けられません', '', '申告書を確認してください。', tgt)

    # 給与所得控除後の金額・所得金額調整控除
    after = salary_income_after_deduction(total_salary, v['salary_income'])
    ctx.put(K('salary_total'), total_salary, label='給与の支給総額（前職分を含む）', source='input',
            formula=f'当社 {fmt_yen(e.salary)} ＋ 前職 {fmt_yen(e.prior_salary)}')
    ctx.put(K('salary_income'), after, label='給与所得控除後の給与等の金額', refs=[K('salary_total')],
            formula='令和8年分の年末調整等のための給与所得控除後の給与等の金額の表', basis=['所得税法第28条・別表第五', '租税特別措置法第29条の4'])

    def is_dependent(r: Relative) -> bool:
        return r.relation != 'spouse' and r.income is not None and r.income <= v['dependent_income_limit']

    def age(r: Relative) -> int:
        return age_at(r.birth, r.died_on or year_end)

    for r in e.relatives:
        if r.income is None:
            ctx.finding('NEN_REL_INCOME', 'critical', '資料不足', f'{e.name}：親族（{r.key}）の所得の見積額がありません', '',
                        '扶養控除等申告書・配偶者控除等申告書で確認してください。', tgt)
        else:
            for limit in (v['dependent_income_limit'], 1_230_000, v['spouse_special_income_limit']):
                if abs(r.income - limit) <= BOUNDARY_MARGIN:
                    ctx.confirm(f'income_estimate:{e.code}:{r.key}', f'{e.name}：親族（{r.key}）の所得の見積額',
                                f'見積額 {fmt_yen(r.income)} 円が所得要件（{fmt_yen(limit)} 円）に近いため、見積額を確認したこと。')
                    break
    under23 = any(is_dependent(r) and age(r) < 23 for r in e.relatives)
    special_dis = e.disability == 'special' or any(r.disability == 'special' and (is_dependent(r) or (
        r.relation == 'spouse' and r.income is not None and r.income <= v['spouse_income_limit'])) for r in e.relatives)
    adj = 0
    ia = v['income_adjustment']
    if total_salary > ia['threshold'] and (under23 or special_dis):
        adj = int((Decimal(min(total_salary, ia['cap_salary']) - ia['threshold']) * Decimal(ia['rate'])).to_integral_value(rounding=ROUND_CEILING))
        ctx.confirm(f'income_adjustment_form:{e.code}', f'{e.name}：所得金額調整控除申告書', '所得金額調整控除申告書の提出があること。')
    ctx.put(K('income_adjustment'), adj, label='所得金額調整控除額', refs=[K('salary_total')],
            formula='（給与の収入金額（1,000万円上限）− 850万円）× 10%（1円未満切上げ）。23歳未満の扶養親族・特別障害者がいる場合',
            basis=['租税特別措置法第41条の3の11第1項'])
    salary_income = after - adj
    ctx.put(K('salary_income_adj'), salary_income, label='給与所得控除後の給与等の金額（調整控除後）',
            formula='給与所得控除後の金額 − 所得金額調整控除額', refs=[K('salary_income'), K('income_adjustment')])
    total_income = salary_income + e.other_income
    ctx.put(K('total_income'), total_income, label='本人の合計所得金額（見積額）',
            formula=f'給与所得 ＋ 給与以外の所得の見積額 {fmt_yen(e.other_income)}', refs=[K('salary_income_adj')])

    # 基礎控除
    basic = _lookup(v['basic'], total_income)
    ctx.put(K('basic'), basic, label='基礎控除額', refs=[K('total_income')],
            formula='合計所得金額の区分（489万円以下104万円、655万円以下67万円、2,350万円以下62万円…）',
            basis=['所得税法第86条（62万円）', '租税特別措置法第41条の16の2（加算額）'])
    ctx.confirm(f'forms:{e.code}', f'{e.name}：申告書の提出',
                '扶養控除等（異動）申告書（令和8年12月1日以後の所得要件の改正による異動を含む）・基礎控除申告書、'
                '該当するときは配偶者控除等申告書・特定親族特別控除申告書・保険料控除申告書（証明書類）の提出があること。')

    # 配偶者控除・配偶者特別控除
    spouse = 0
    spouses = [r for r in e.relatives if r.relation == 'spouse']
    if len(spouses) > 1:
        ctx.finding('NEN_SPOUSE_MULTI', 'critical', '入力', f'{e.name}：配偶者が2人以上入力されています', '', '入力を確認してください。', tgt)
    sp = spouses[0] if spouses else None
    col = None
    for i, lim in enumerate(v['spouse_deduction']['columns']):
        if total_income <= lim:
            col = i
            break
    if sp is not None and sp.income is not None and col is not None and not sp.nonresident:
        if sp.income <= v['spouse_income_limit']:
            kind = 'elderly' if age(sp) >= 70 else 'general'
            spouse = v['spouse_deduction'][kind][col]
            label = '配偶者控除額' + ('（老人控除対象配偶者）' if kind == 'elderly' else '')
        elif sp.income <= v['spouse_special_income_limit']:
            spouse = next(vals[col] for lim, vals in v['spouse_special'] if sp.income <= lim)
            label = '配偶者特別控除額'
        else:
            label = '配偶者控除・配偶者特別控除（対象外：配偶者の所得が133万円超）'
    else:
        label = '配偶者控除・配偶者特別控除'
    if sp is not None and sp.nonresident:
        ctx.confirm(f'nonresident_spouse:{e.code}', f'{e.name}：国外居住の配偶者', '親族関係書類・送金関係書類の提出を確認したうえで、控除額を手で入れること（本システムは0円で計算）。')
    ctx.put(K('spouse'), spouse, label=label, refs=[K('total_income')],
            formula='本人の合計所得金額（900万円・950万円・1,000万円以下）と配偶者の合計所得金額の区分による',
            basis=['所得税法第83条', '所得税法第83条の2'])

    # 扶養控除・特定親族特別控除・障害者控除（親族分）
    dep_total = 0
    srel_total = 0
    dis_total = 0
    dep_detail = []
    for r in e.relatives:
        if r.income is None:
            continue
        a = age(r)
        if r.relation != 'spouse' and r.nonresident and 30 <= a < 70 and not r.nonresident_exception:
            dep_detail.append({'key': r.key, 'kind': 'nonresident_excluded', 'amount': 0})
            continue
        if r.nonresident:
            ctx.confirm(f'nonresident:{e.code}:{r.key}', f'{e.name}：国外居住親族（{r.key}）', '親族関係書類・送金関係書類（38万円以上の送金等）を確認したこと。')
        if is_dependent(r):
            if a >= 16:
                if 19 <= a <= 22:
                    amt, kind = v['dependent']['specified'], 'specified'
                elif a >= 70:
                    if r.relation == 'parent' and r.cohabiting:
                        amt, kind = v['dependent']['elderly_cohabiting_parent'], 'elderly_cohabiting_parent'
                    else:
                        amt, kind = v['dependent']['elderly'], 'elderly'
                else:
                    amt, kind = v['dependent']['general'], 'general'
                dep_total += amt
                dep_detail.append({'key': r.key, 'kind': kind, 'amount': amt, 'age': a})
            else:
                dep_detail.append({'key': r.key, 'kind': 'under16', 'amount': 0, 'age': a})
        elif r.relation != 'spouse' and 19 <= a <= 22 and r.income <= 1_230_000:
            amt = _lookup(v['specified_relative'], r.income) or 0
            srel_total += amt
            dep_detail.append({'key': r.key, 'kind': 'specified_relative', 'amount': amt, 'age': a})
        # 障害者控除：同一生計配偶者・扶養親族（16歳未満を含む）
        same_household_spouse = r.relation == 'spouse' and r.income <= v['spouse_income_limit']
        if r.disability != 'none' and (is_dependent(r) or same_household_spouse):
            d = v['disability']
            amt = d['cohabiting_special'] if (r.disability == 'special' and r.cohabiting) else d[r.disability]
            dis_total += amt
    ctx.put(K('dependents'), dep_total, label='扶養控除額', formula='一般38万円・特定63万円・老人48万円・同居老親等58万円（合計所得62万円以下、16歳以上）',
            basis=['所得税法第84条', '租税特別措置法第41条の16'], notes=[str(dep_detail)] if dep_detail else [])
    ctx.put(K('specified_relatives'), srel_total, label='特定親族特別控除額', formula='19〜22歳・合計所得62万円超123万円以下の段階表',
            basis=['所得税法第84条の2'])

    # 本人の障害者・寡婦・ひとり親・勤労学生
    self_amt = 0
    if e.disability in ('general', 'special'):
        self_amt += v['disability'][e.disability]
    if e.widow:
        self_amt += v['widow']
    if e.single_parent:
        self_amt += v['single_parent']
    if e.working_student:
        if total_income <= v['working_student_income_limit'] and e.non_work_income <= v['working_student_non_work_limit']:
            self_amt += v['working_student']
        else:
            ctx.finding('NEN_STUDENT', 'warning', '要件', f'{e.name}：勤労学生控除の所得要件を満たしません',
                        f'合計所得金額 {fmt_yen(total_income)} 円（89万円以下）、勤労以外の所得 {fmt_yen(e.non_work_income)} 円（10万円以下）。',
                        '申告書を確認してください。', tgt)
    ctx.put(K('personal'), dis_total + self_amt, label='障害者・寡婦・ひとり親・勤労学生控除額',
            formula='障害者27万円・特別障害者40万円・同居特別障害者75万円、寡婦27万円、ひとり親35万円、勤労学生27万円',
            basis=['所得税法第79条〜第82条'])

    # 保険料控除
    social = e.social_insurance + e.prior_social_insurance + e.declared_social_insurance
    ctx.put(K('social'), social, label='社会保険料控除額', formula='給与から控除（前職分を含む）＋申告分', basis=['所得税法第74条'])
    ctx.put(K('small_business'), e.small_business_mutual, label='小規模企業共済等掛金控除額', basis=['所得税法第75条'])
    new_table = v['life_new_general_u23'] if under23 else v['life_new_general']
    cap = v['life_general_combined_cap_u23'] if under23 else v['life_general_combined_cap']
    g_new = _tier(new_table, e.life_new_general)
    g_old = _tier(v['life_old'], e.life_old_general)
    general = max(g_old, min(g_new + g_old, cap)) if (e.life_new_general and e.life_old_general) else (g_new or g_old)
    care = _tier(v['life_new_general'], e.life_care)
    p_new = _tier(v['life_new_general'], e.life_new_pension)
    p_old = _tier(v['life_old'], e.life_old_pension)
    pension = max(p_old, min(p_new + p_old, v['life_general_combined_cap'])) if (e.life_new_pension and e.life_old_pension) else (p_new or p_old)
    life = min(general + care + pension, v['life_total_cap'])
    ctx.put(K('life'), life, label='生命保険料控除額',
            formula=f'一般 {fmt_yen(general)}（{"23歳未満の扶養親族がいる場合の特例（限度6万円）" if under23 else "限度4万円"}）＋介護医療 {fmt_yen(care)}＋個人年金 {fmt_yen(pension)}（合計12万円限度）',
            basis=['所得税法第76条', '租税特別措置法第41条の16の3'])
    eq = min(min(e.earthquake, v['earthquake_cap']) + _tier(v['old_long_term'], e.old_long_term), v['earthquake_cap'])
    ctx.put(K('earthquake'), eq, label='地震保険料控除額', formula='地震保険料（5万円限度）＋旧長期損害保険料（1.5万円限度）、合計5万円限度',
            basis=['所得税法第77条'])

    deductions = basic + spouse + dep_total + srel_total + dis_total + self_amt + social + e.small_business_mutual + life + eq
    ctx.put(K('deductions'), deductions, label='所得控除額の合計',
            refs=[K(x) for x in ('basic', 'spouse', 'dependents', 'specified_relatives', 'personal', 'social', 'small_business', 'life', 'earthquake')])
    taxable = max(salary_income - deductions, 0)
    taxable -= taxable % 1000
    ctx.put(K('taxable'), taxable, label='課税給与所得金額', formula='給与所得控除後の給与等の金額（調整控除後）− 所得控除額の合計（1,000円未満切捨て）',
            refs=[K('salary_income_adj'), K('deductions')], basis=['所得税法第89条', '国税通則法第118条第1項'])
    tax = None
    for limit, rate, sub in v['tax_brackets']:
        if taxable <= limit:
            tax = _floor(Decimal(taxable) * Decimal(rate)) - sub
            break
    if tax is None:
        ctx.finding('NEN_TAXABLE_LIMIT', 'critical', '対象外', f'{e.name}：課税給与所得金額が速算表の範囲を超えます', '', '別の方法で計算してください。', tgt)
    tax = max(tax or 0, 0)
    ctx.put(K('computed_tax'), tax, label='算出所得税額', formula='速算表（5%〜40%）', refs=[K('taxable')], basis=['所得税法第89条'])
    housing = min(e.housing_loan_credit, tax)
    if e.housing_loan_credit:
        ctx.confirm(f'housing_loan:{e.code}', f'{e.name}：住宅借入金等特別控除', '住宅借入金等特別控除申告書と年末残高等証明書（又は年末残高情報）で控除額を確認したこと。')
    if e.housing_loan_first_year:
        ctx.finding('NEN_HOUSING_FIRST', 'warning', '要件', f'{e.name}：住宅借入金等特別控除の初年度は年末調整で受けられません',
                    '最初の年分は確定申告が必要です。', '控除額を0にして、確定申告を案内してください。', tgt)
    ctx.put(K('housing'), housing, label='住宅借入金等特別控除額', formula='申告書の控除額（算出所得税額が上限）', basis=['租税特別措置法第41条の2の2'])
    annual = _floor(Decimal(tax - housing) * Decimal(v['reconstruction_multiplier']))
    annual -= annual % 100
    ctx.put(K('annual_tax'), annual, label='年調年税額', formula='（算出所得税額 − 住宅借入金等特別控除額）× 102.1%（100円未満切捨て）',
            refs=[K('computed_tax'), K('housing')], basis=['復興財源確保法第28条'])
    withheld = e.withheld + e.prior_withheld
    ctx.put(K('withheld_total'), withheld, label='徴収済み税額（前職分を含む）', source='input')
    diff = annual - withheld
    ctx.put(K('diff'), diff, label='差引超過額（マイナス）又は不足額', formula='年調年税額 − 徴収済み税額', refs=[K('annual_tax'), K('withheld_total')],
            basis=['所得税法第191条'])
    return {**base, 'status': 'computed', 'salary': total_salary, 'salary_income': salary_income, 'total_income': total_income,
            'deductions': deductions, 'taxable': taxable, 'annual_tax': annual, 'withheld': withheld, 'diff': diff,
            'basic': basic, 'spouse': spouse, 'dependents': dep_total, 'specified_relatives': srel_total,
            'personal': dis_total + self_amt, 'social': social, 'life': life, 'earthquake': eq, 'housing': housing,
            'income_adjustment': adj, 'relatives': dep_detail}
