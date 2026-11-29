"""地方税（法人住民税・事業税・特別法人事業税）の計算。設計書 §6・§14（5〜7）。

対象：期末資本金1億円以下の普通法人で、1つの都道府県・1つの市町村（又は東京都特別区）にだけ
事業年度を通じて事務所等がある法人。分割法人・外形標準課税・収入金額課税は対象外。

欄のキーは 'chz:<欄>:value'。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal, ROUND_DOWN
from typing import Optional

from ..model import Period
from ..money import Yen, floor_unit, fmt_yen, pct
from ..periods import months_in_period
from ..rules.registry import RuleRegistry, default_registry
from ..taxresult import TaxCtx, TaxResult

B_BASE_ROUND = '地方税法第20条の4の2第1項（課税標準の1,000円未満切捨て）'
B_AMT_ROUND = '地方税法第20条の4の2第3項（税額の100円未満切捨て）'


@dataclass
class MunicipalRates:
    """自治体ごとの税率（利用者が自治体の資料で確認して入れる）。"""
    prefectural_corporate_tax_rate: str  # 例 "0.010"
    municipal_corporate_tax_rate: str  # 例 "0.060"
    prefectural_per_capita_annual: int
    municipal_per_capita_annual: int
    enterprise_rates: list[str]  # 軽減税率の3区分（年400万円以下・800万円以下・超）。例 ["0.035","0.053","0.070"]
    source: str = ''  # 確認した資料（自治体の税率表など）
    confirmed_by: str = ''
    confirmed_at: str = ''
    confirmed: bool = False


@dataclass
class ChihozeiInput:
    company_name: str
    period: Period
    prefecture: str
    municipality: str
    capital_end: Yen  # 期末資本金の額又は出資金の額（外形標準課税・軽減税率の判定）
    capital_amount: Yen  # 資本金等の額（均等割の区分。法人住民税の定義による）
    employees: Optional[int]  # 市町村の事務所等の従業者数（均等割の区分）
    corporate_tax_base: Yen  # 法人税割の課税標準となる法人税額（別表一「9」。所得税額控除の前）
    income: Yen  # 別表四の所得金額（「52」）
    income_tax_credit_addback: Yen = 0  # 別表四「29」（法人税額から控除される所得税額。事業税の所得には含めない）
    special_ward: bool = False  # 東京都特別区（都民税として一括）
    single_office: Optional[bool] = None  # 1つの都道府県・市町村にだけ事務所等がある
    office_whole_period: Optional[bool] = None  # 事業年度を通じて事務所等がある（期中の新設・廃止なし）
    ordinary: bool = True
    rates: Optional[MunicipalRates] = None
    interim_prefectural: int = 0
    interim_municipal: int = 0
    interim_enterprise: int = 0
    interim_special_enterprise: int = 0
    confirmed: dict[str, bool] = field(default_factory=dict)


def _rate(amount: int, rate: Decimal) -> int:
    return int((Decimal(amount) * rate).to_integral_value(rounding=ROUND_DOWN))


def _bracket(table: list, amount: Yen, idx: int = 1):
    if amount is None:
        return None
    for row in table:
        if row[0] is None or amount <= row[0]:
            return row[idx]
    return table[-1][idx]


def compute_chihozei(inp: ChihozeiInput, registry: Optional[RuleRegistry] = None) -> TaxResult:
    reg = registry or default_registry()
    ctx = TaxCtx(inp.confirmed)
    p = inp.period
    months = months_in_period(p.start, p.end)
    K = lambda line: f'chz:{line}:value'  # noqa: E731
    view = ctx.view('chz', '地方税（法人住民税・事業税・特別法人事業税）', '第六号様式・第二十号様式の主な欄', [('value', '金額')])

    rv = reg.for_period('local_tax_standard_rates', p.start, p.end)
    if not ctx.require_rule(rv, 'local_tax_standard_rates', '地方税の標準税率'):
        return ctx.result('chihozei', '地方税', {'company_name': inp.company_name})

    # ---------------------------------------------------------------- 対象範囲
    if not inp.ordinary:
        ctx.finding('CHZ_NOT_ORDINARY', 'critical', '対象外', '普通法人以外は対象外です', '', '別の方法で作成してください。')
    if inp.capital_end is None:
        ctx.finding('CHZ_CAPITAL', 'critical', '入力', '期末資本金の額がありません', '', '会社情報を入力してください。')
    elif inp.capital_end > 100_000_000:
        ctx.finding('CHZ_GAIKEI', 'critical', '対象外', '期末資本金が1億円を超える法人（外形標準課税）は対象外です',
                    f'期末資本金 {fmt_yen(inp.capital_end)} 円。', '別の方法で作成してください。')
    if inp.single_office is False:
        ctx.finding('CHZ_BUNKATSU', 'critical', '対象外', '複数の自治体に事務所等がある法人（分割法人）は対象外です', '',
                    '分割基準による計算は別の方法で行ってください。')
    ctx.confirm('single_office', '事務所等の所在',
                f'事務所等が {inp.prefecture}・{inp.municipality} だけにあり、事業年度を通じて新設・廃止がないこと。')
    if inp.office_whole_period is False:
        ctx.finding('CHZ_OFFICE_CHANGE', 'critical', '対象外', '期中に事務所等の新設・廃止がある場合は対象外です',
                    '均等割の月数・事業税の按分が変わります。', '別の方法で作成してください。')
    if months < 12:
        ctx.reference(f'事業年度が{months}か月のため、事業税の区分金額（年400万円・800万円）の按分と端数処理を条文で確認していません')

    # ---------------------------------------------------------------- 税率
    std = rv
    if inp.rates is None:
        rates = MunicipalRates(std.get('prefectural_corporate_tax_rate'), std.get('municipal_corporate_tax_rate'),
                               _bracket(std.get('prefectural_per_capita'), inp.capital_amount) or 0,
                               _per_capita_muni(std.get('municipal_per_capita'), inp.capital_amount, inp.employees,
                                                std.get('municipal_employee_threshold')) or 0,
                               [r for _, r in std.get('enterprise_brackets')], source='標準税率（自治体の税率は未確認）')
        ctx.confirm('municipal_rates', '自治体の税率', f'{inp.prefecture}・{inp.municipality} の当該事業年度の税率（超過課税・不均一課税を含む）を'
                    '自治体の資料で確認し、税率を入力すること。現在は標準税率で計算しています。')
        ctx.confirmations['municipal_rates'].confirmed = False
    else:
        rates = inp.rates
        ctx.confirm('municipal_rates', '自治体の税率',
                    f'{inp.prefecture}・{inp.municipality} の税率（資料：{rates.source or "未記入"}、確認：{rates.confirmed_by or "未記入"} {rates.confirmed_at}）')
        ctx.confirmations['municipal_rates'].confirmed = bool(rates.confirmed and rates.source and rates.confirmed_by)
    if inp.capital_amount is None or inp.employees is None:
        ctx.finding('CHZ_PER_CAPITA_INPUT', 'critical', '入力', '均等割の区分に必要な情報がありません',
                    '資本金等の額と、市町村の事務所等の従業者数が必要です。', '会社情報を入力してください。')

    # ---------------------------------------------------------------- 法人税割
    base = None if inp.corporate_tax_base is None else floor_unit(max(inp.corporate_tax_base, 0), 1000)
    ctx.put(K('base'), base, label='法人税割の課税標準となる法人税額',
            formula='法人税額（別表一「9」。所得税額控除・外国税額控除の前。地方法人税・防衛特別法人税を含めない）の1,000円未満切捨て',
            basis=['地方税法第23条第1項第4号・第292条第1項第4号', B_BASE_ROUND])
    pr, mr = Decimal(rates.prefectural_corporate_tax_rate), Decimal(rates.municipal_corporate_tax_rate)
    pref_ct = None if base is None else floor_unit(_rate(base, pr), 100)
    muni_ct = None if base is None else floor_unit(_rate(base, mr), 100)
    ctx.put(K('pref_ct'), pref_ct, label=f'{"都民税" if inp.special_ward else "道府県民税"} 法人税割額' + ('（道府県分相当）' if inp.special_ward else ''),
            formula=f'課税標準 × {pct(pr)}%（100円未満切捨て）', refs=[K('base')], basis=['地方税法第51条', B_AMT_ROUND])
    ctx.put(K('muni_ct'), muni_ct, label=('都民税 法人税割額（市町村分相当）' if inp.special_ward else '市町村民税 法人税割額'),
            formula=f'課税標準 × {pct(mr)}%（100円未満切捨て）', refs=[K('base')], basis=['地方税法第314条の4', B_AMT_ROUND])
    if inp.special_ward:
        ctx.finding('CHZ_SPECIAL_WARD', 'info', '計算', '東京都特別区は都民税として一括で申告します',
                    '道府県分と市町村分を合わせた額が都民税です。端数処理は合わせた後に行う場合があります。', '都の申告書の欄で確認してください。')

    # ---------------------------------------------------------------- 均等割
    pref_pc = floor_unit(rates.prefectural_per_capita_annual * months // 12, 100)
    muni_pc = floor_unit(rates.municipal_per_capita_annual * months // 12, 100)
    ctx.put(K('pref_pc'), pref_pc, label='道府県民税 均等割額', formula=f'年額 {fmt_yen(rates.prefectural_per_capita_annual)} × {months}/12（100円未満切捨て）',
            basis=['地方税法第52条'])
    ctx.put(K('muni_pc'), muni_pc, label='市町村民税 均等割額', formula=f'年額 {fmt_yen(rates.municipal_per_capita_annual)} × {months}/12（100円未満切捨て）',
            basis=['地方税法第312条'])

    # ---------------------------------------------------------------- 事業税・特別法人事業税
    raw_income = None if inp.income is None else inp.income - (inp.income_tax_credit_addback or 0)
    ent_income = None if raw_income is None else floor_unit(max(raw_income, 0), 1000)
    ctx.put(K('ent_income'), ent_income, label='事業税の所得金額（課税標準）',
            formula=f'別表四の所得金額 {fmt_yen(inp.income)} − 法人税額から控除される所得税額（別表四「29」）{fmt_yen(inp.income_tax_credit_addback)}（1,000円未満切捨て）',
            basis=['地方税法第72条の23', B_BASE_ROUND])
    ctx.confirm('enterprise_income', '事業税の所得の加減算',
                '別表四の所得金額のうち、法人税額から控除される所得税額の加算以外に、事業税の所得計算で異なる加減算（外国税額、繰越欠損金の差など）がないこと。')
    brackets = std.get('enterprise_brackets')
    std_rates = [Decimal(r) for _, r in brackets]
    act_rates = [Decimal(r) for r in rates.enterprise_rates]
    lim1 = brackets[0][0] * months // 12
    lim2 = brackets[1][0] * months // 12
    lim1, lim2 = floor_unit(lim1, 1000), floor_unit(lim2, 1000)

    def tiered(inc: int, rs: list[Decimal]) -> int:
        a = min(inc, lim1)
        b = min(max(inc - lim1, 0), lim2 - lim1)
        c = max(inc - lim2, 0)
        return _rate(a, rs[0]) + _rate(b, rs[1]) + _rate(c, rs[2])

    ent = None if ent_income is None else floor_unit(tiered(ent_income, act_rates), 100)
    ent_std = None if ent_income is None else floor_unit(tiered(ent_income, std_rates), 100)
    tiers = f'年400万円以下（{fmt_yen(lim1)}）{pct(act_rates[0])}%、800万円以下（{fmt_yen(lim2)}）{pct(act_rates[1])}%、超 {pct(act_rates[2])}%'
    ctx.put(K('ent'), ent, label='事業税 所得割額', formula=f'{tiers}（区分ごとに1円未満切捨て、合計の100円未満切捨て）',
            refs=[K('ent_income')], basis=['地方税法第72条の24の7', B_AMT_ROUND])
    ctx.put(K('ent_std'), ent_std, label='基準法人所得割額（標準税率で計算した所得割額）',
            formula='同じ所得を標準税率（3.5%・5.3%・7.0%）で計算（100円未満切捨て）', refs=[K('ent_income')],
            basis=['特別法人事業税及び特別法人事業譲与税に関する法律第6条'])
    sr = Decimal(std.get('special_enterprise_tax_rate'))
    special = None if ent_std is None else floor_unit(_rate(ent_std, sr), 100)
    ctx.put(K('special'), special, label='特別法人事業税額', formula=f'基準法人所得割額 × {pct(sr)}%（100円未満切捨て）',
            refs=[K('ent_std')], basis=['特別法人事業税及び特別法人事業譲与税に関する法律第7条', B_AMT_ROUND])

    # ---------------------------------------------------------------- 中間納付と確定額
    def fin(key, label, amount, interim):
        if amount is None:
            ctx.put(K(key), None, label=label)
            return None
        v = amount - interim
        ctx.put(K(key), v, label=label, formula=f'{fmt_yen(amount)} − 中間納付 {fmt_yen(interim)}（マイナスは還付）')
        return v

    pref_total = None if pref_ct is None else pref_ct + pref_pc
    muni_total = None if muni_ct is None else muni_ct + muni_pc
    f_pref = fin('pref_final', '道府県民税（都民税）当期確定額', pref_total, inp.interim_prefectural)
    f_muni = fin('muni_final', '市町村民税 当期確定額', muni_total, inp.interim_municipal)
    f_ent = fin('ent_final', '事業税 当期確定額', ent, inp.interim_enterprise)
    f_sp = fin('special_final', '特別法人事業税 当期確定額', special, inp.interim_special_enterprise)

    for key, label in (('base', '法人税割の課税標準'), ('pref_ct', '道府県民税 法人税割'), ('pref_pc', '道府県民税 均等割'),
                       ('muni_ct', '市町村民税 法人税割'), ('muni_pc', '市町村民税 均等割'), ('ent_income', '事業税の所得'),
                       ('ent', '事業税 所得割'), ('ent_std', '基準法人所得割額'), ('special', '特別法人事業税'),
                       ('pref_final', '道府県民税 確定額'), ('muni_final', '市町村民税 確定額'), ('ent_final', '事業税 確定額'),
                       ('special_final', '特別法人事業税 確定額')):
        view.row(key, label, {'value': K(key)}, kind='total' if key.endswith('final') else 'row')

    summary = {
        'company_name': inp.company_name, 'months': months, 'prefecture': inp.prefecture, 'municipality': inp.municipality,
        'prefectural_total': pref_total, 'municipal_total': muni_total, 'enterprise': ent, 'special_enterprise': special,
        'final_prefectural': f_pref, 'final_municipal': f_muni,
        'final_enterprise': None if (f_ent is None or f_sp is None) else f_ent + f_sp,
        'annual_prefectural': pref_total, 'annual_municipal': muni_total,
        'annual_enterprise': None if (ent is None or special is None) else ent + special,
        'rates_source': rates.source,
    }
    return ctx.result('chihozei', '地方税', summary)


def _per_capita_muni(table: list, capital: Yen, employees: Optional[int], threshold: int) -> Optional[int]:
    if capital is None or employees is None:
        return None
    for row in table:
        if row[0] is None or capital <= row[0]:
            return row[2] if employees > threshold else row[1]
    return None
