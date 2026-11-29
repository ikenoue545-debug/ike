"""地方税の計算。

計算の順番（税目・欄ごとに固定。設計書 6・13）：
  法人税割：課税標準＝法人税額（1,000円未満切捨て）→ ×税率 → 100円未満切捨て
  均等割  ：年額（資本金等の額・従業者数の区分）× 月数/12 → 100円未満切捨て
  事業税  ：所得（1,000円未満切捨て）→ 区分（400万円・800万円×月数/12）ごとに ×税率 → 合計を100円未満切捨て
  特別法人事業税：基準法人所得割額（標準税率で計算した所得割。100円未満切捨て）× 37% → 100円未満切捨て
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import date
from decimal import Decimal, ROUND_DOWN
from typing import Any, Optional

from ..cells import Ctx
from ..money import floor_unit
from ..periods import months_in_period
from ..rules.registry import RuleRegistry, default_registry

B = {
    'pref_corp': ['地方税法第51条第1項', '地方税法第20条の4の2'],
    'muni_corp': ['地方税法第314条の4第1項', '地方税法第20条の4の2'],
    'pref_kin': ['地方税法第52条'], 'muni_kin': ['地方税法第312条'],
    'enterprise': ['地方税法第72条の23', '地方税法第72条の24の7', '地方税法第20条の4の2'],
    'special': ['特別法人事業税及び特別法人事業譲与税に関する法律第7条・第9条'],
}


@dataclass
class LocalRates:
    """自治体ごとの税率表（利用者が自治体の資料で確認して登録する）。None の項目は標準税率を使う。"""
    prefecture: str
    municipality: str
    pref_corp_rate: Optional[str] = None
    muni_corp_rate: Optional[str] = None
    enterprise_brackets: Optional[list] = None  # [[上限, 税率], ...]
    pref_kintowari: Optional[int] = None  # 年額
    muni_kintowari: Optional[int] = None
    confirmed: bool = False  # 自治体の税率を確認した（標準税率のままでも、確認したら True）
    source: str = ''  # 確認した資料（自治体のページなど）
    confirmed_by: str = ''


@dataclass
class LocalTaxInput:
    start: date
    end: date
    corporate_tax_base: Optional[int]  # 法人税割の課税標準となる法人税額（別表一の法人税額。所得税額控除前）
    income: Optional[int]  # 事業税の所得（別表四の所得金額。繰越欠損金控除後）
    capital: Optional[int]  # 期末の資本金の額
    capital_amount: Optional[int]  # 期末の資本金等の額（均等割の区分）
    employees: Optional[int]  # 期末の従業者数（市町村の均等割の区分）
    rates: Optional[LocalRates] = None
    office_months: Optional[int] = None  # 事務所等を有していた月数（None＝事業年度の月数）
    prefectures: int = 1
    municipalities: int = 1
    external_standard: bool = False  # 外形標準課税の対象法人
    interim_pref: int = 0
    interim_muni: int = 0
    interim_enterprise: int = 0  # 事業税（所得割）
    interim_special: int = 0
    income_tax_credit_addback: int = 0  # 別表四で加算した「法人税額から控除される所得税額」等（事業税の所得には含めない。地方税法第72条の23）


@dataclass
class LocalTaxResult:
    cells: dict[str, dict]
    findings: list[dict]
    rules_used: list[dict]
    summary: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _rate(x: int, r: str) -> int:
    return int((Decimal(x) * Decimal(r)).to_integral_value(rounding=ROUND_DOWN))


def compute_local_tax(inp: LocalTaxInput, registry: Optional[RuleRegistry] = None) -> LocalTaxResult:
    reg = registry or default_registry()
    ctx = Ctx()
    tg = [{'type': 'page', 'page': 'local'}]

    def find(code, sev, title, msg, action):
        ctx.finding(code, sev, '地方税', title, msg, action, tg)

    rule = reg.for_period('local_tax_standard', inp.start, inp.end)
    if rule is None:
        find('LT_RULE', 'critical', 'この事業年度の地方税のルールが未登録です', '', '別の方法で作成してください。')
        return LocalTaxResult({}, [f.to_dict() for f in ctx.findings], [])
    ctx.use_rule(rule)
    v = rule.values
    months = months_in_period(inp.start, inp.end)
    if inp.prefectures != 1 or inp.municipalities != 1:
        find('LT_SPLIT', 'critical', '複数の自治体に事務所がある法人（分割法人）は対象外です', '分割基準による按分は未対応です。', '別の方法で作成してください。')
    if inp.external_standard or (inp.capital is not None and inp.capital > 100_000_000):
        find('LT_EXTERNAL', 'critical', '外形標準課税の対象法人は対象外です', '資本金1億円超など。', '別の方法で作成してください。')
    for name, val in (('法人税額', inp.corporate_tax_base), ('所得金額', inp.income), ('資本金等の額', inp.capital_amount), ('従業者数', inp.employees)):
        if val is None:
            find('LT_INPUT_MISSING', 'critical', f'{name}がありません', '地方税の計算に必要です。', '入力してください。')
    rt = inp.rates or LocalRates('', '')
    if not rt.confirmed:
        find('LT_RATE_UNCONFIRMED', 'critical', '自治体の税率を確認していません',
             f'{rt.prefecture or "都道府県"}・{rt.municipality or "市町村"}の超過税率の有無を確認するまで、標準税率による参考計算です。',
             '自治体の税率表（不均一課税・超過課税）を確認し、税率を登録して「確認済み」にしてください。')
    ctx.text('lt:0:rates', '確認済み：' + (rt.source or '（資料名なし）') if rt.confirmed else '標準税率による参考計算', label='使った税率',
             basis=['地方税法第1条第1項第5号（標準税率）'])

    base = floor_unit(max(inp.corporate_tax_base or 0, 0), 1000)
    ctx.put('lt:1:base', base, label='法人税割の課税標準（法人税額）', formula='法人税額の1,000円未満切捨て', basis=B['pref_corp'])
    pr = rt.pref_corp_rate or v['pref_corp_rate']
    mr = rt.muni_corp_rate or v['muni_corp_rate']
    ctx.put('lt:2:pref_corp', floor_unit(_rate(base, pr), 100), label='道府県民税 法人税割額', formula=f'課税標準×{Decimal(pr) * 100}%（100円未満切捨て）', refs=['lt:1:base'], basis=B['pref_corp'])
    ctx.put('lt:3:muni_corp', floor_unit(_rate(base, mr), 100), label='市町村民税 法人税割額', formula=f'課税標準×{Decimal(mr) * 100}%（100円未満切捨て）', refs=['lt:1:base'], basis=B['muni_corp'])

    om = inp.office_months if inp.office_months is not None else months
    cap = inp.capital_amount or 0
    pk_year = rt.pref_kintowari if rt.pref_kintowari is not None else next(a for ub, a in v['pref_kintowari'] if ub is None or cap <= ub)
    big = (inp.employees or 0) > v['muni_employee_threshold']
    mk_year = rt.muni_kintowari if rt.muni_kintowari is not None else next((b if big else a) for ub, a, b in v['muni_kintowari'] if ub is None or cap <= ub)
    ctx.put('lt:4:pref_kin', floor_unit(pk_year * om // 12, 100), label='道府県民税 均等割額', formula=f'年額 {pk_year:,} × {om}/12（100円未満切捨て）', basis=B['pref_kin'])
    ctx.put('lt:5:muni_kin', floor_unit(mk_year * om // 12, 100), label='市町村民税 均等割額',
            formula=f'年額 {mk_year:,}（従業者数{"50人超" if big else "50人以下"}）× {om}/12（100円未満切捨て）', basis=B['muni_kin'])

    income = floor_unit(max((inp.income or 0) - inp.income_tax_credit_addback, 0), 1000)
    ctx.put('lt:6:income', income, label='事業税の課税標準（所得金額）',
            formula=f'別表四の所得金額 − 法人税額から控除される所得税額等の加算 {inp.income_tax_credit_addback:,}（1,000円未満切捨て）', basis=B['enterprise'])

    def enterprise(brackets) -> tuple[int, list[str]]:
        rest, prev, tax, parts = income, 0, Decimal(0), []
        for ub, r in brackets:
            lim = None if ub is None else ub * months // 12
            seg = rest if lim is None else max(min(income, lim) - prev, 0)
            if seg <= 0:
                continue
            tax += Decimal(seg) * Decimal(r)
            parts.append(f'{seg:,}×{Decimal(r) * 100}%')
            prev = lim if lim is not None else prev
            rest -= seg
            if rest <= 0:
                break
        return floor_unit(int(tax.to_integral_value(rounding=ROUND_DOWN)), 100), parts

    ent, parts = enterprise(rt.enterprise_brackets or v['enterprise_brackets'])
    ctx.put('lt:7:enterprise', ent, label='事業税（所得割）', formula=' ＋ '.join(parts) + '（100円未満切捨て。区分は月数で按分）', refs=['lt:6:income'], basis=B['enterprise'])
    std, _ = enterprise(v['enterprise_brackets'])
    ctx.put('lt:8:std_base', std, label='基準法人所得割額（標準税率で計算した所得割額）', refs=['lt:6:income'], basis=B['special'])
    ctx.put('lt:9:special', floor_unit(_rate(std, v['special_enterprise_rate']), 100), label='特別法人事業税', formula='基準法人所得割額×37%（100円未満切捨て）',
            refs=['lt:8:std_base'], basis=B['special'])

    val = ctx.val
    pref_total = val('lt:2:pref_corp') + val('lt:4:pref_kin')
    muni_total = val('lt:3:muni_corp') + val('lt:5:muni_kin')
    ctx.put('lt:10:pref_due', pref_total - inp.interim_pref, label='道府県民税の差引納付額', formula='法人税割＋均等割−中間', basis=['地方税法第53条'])
    ctx.put('lt:11:muni_due', muni_total - inp.interim_muni, label='市町村民税の差引納付額', formula='法人税割＋均等割−中間', basis=['地方税法第321条の8'])
    ctx.put('lt:12:ent_due', val('lt:7:enterprise') - inp.interim_enterprise, label='事業税の差引納付額', formula='所得割−中間', basis=['地方税法第72条の25'])
    ctx.put('lt:13:special_due', val('lt:9:special') - inp.interim_special, label='特別法人事業税の差引納付額', formula='−中間', basis=['特別法人事業税及び特別法人事業譲与税に関する法律第11条'])
    summary = {'pref_total': pref_total, 'muni_total': muni_total, 'enterprise_total': val('lt:7:enterprise') + val('lt:9:special'),
               'pref_due': val('lt:10:pref_due'), 'muni_due': val('lt:11:muni_due'),
               'enterprise_due': val('lt:12:ent_due') + val('lt:13:special_due'), 'rates_confirmed': rt.confirmed}
    return LocalTaxResult({k: c.to_dict() for k, c in ctx.cells.items()}, [f.to_dict() for f in ctx.findings],
                          [r.to_dict() for r in ctx.rules_used.values()], summary)
