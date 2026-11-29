"""消費税及び地方消費税の確定申告（法人）の計算。

設計書 §5・§14。順序：
  1 期間・様式・税率の版、取引の検証（期間外・区分・税率・用途）
  2 売上：課税標準額・消費税額（割戻し／積上げ）、返還等・貸倒れ・貸倒回収の税額
  3 課税売上割合
  4 控除対象仕入税額（一般：全額／個別対応／一括比例、簡易課税、2割特例）
  5 差引税額・納付税額、地方消費税
  6 税抜経理の決算整理の候補
欄のキーは 'shz:<欄>:value'。欄の名称は申告書第一表に合わせる（欄番号の様式との照合は未。ルール consumption_tax_forms）。
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date
from decimal import Decimal, ROUND_DOWN
from fractions import Fraction
from typing import Optional

from ..money import floor_unit, fmt_yen
from ..periods import months_in_period
from ..rules.registry import RuleRegistry, default_registry
from ..taxresult import TaxCtx, TaxResult
from .model import KINDS, PURCHASE_KINDS, RATES, USES, ShohizeiInput, TaxTxn

B_CALC = '消費税法第45条第1項'
B_BASE = '消費税法第28条、第45条第1項第1号'
B_ROUND_BASE = '国税通則法第118条第1項（1,000円未満切捨て）'
B_ROUND_AMT = '国税通則法第119条第1項（100円未満切捨て）'
B_DED = '消費税法第30条'
B_LOCAL = '地方税法第72条の82・第72条の83'

RATE_NUM = {'standard': (Fraction(78, 1000), Fraction(110, 100)), 'reduced': (Fraction(624, 10000), Fraction(108, 100))}


def _floor(x: Fraction) -> int:
    """0以上は切捨て、負は0に向けて切捨て。"""
    n = x.numerator // x.denominator
    if x < 0 and n * x.denominator != x.numerator:
        n += 1
    return int(n)


def tax_from_gross(gross: int, rate: str) -> int:
    """税込金額 × 7.8/110（6.24/108）、1円未満切捨て。"""
    r, g = RATE_NUM[rate]
    return _floor(Fraction(gross) * r / g)


def net_from_gross(gross: int, rate: str) -> int:
    """税込金額 × 100/110（100/108）、1円未満切捨て。"""
    _, g = RATE_NUM[rate]
    return _floor(Fraction(gross) / g)


def _ratio_str(fr: Optional[Fraction]) -> str:
    if fr is None:
        return '—'
    d = (Decimal(fr.numerator) / Decimal(fr.denominator) * 100).quantize(Decimal('0.01'), rounding=ROUND_DOWN)
    return f'{d}%'


def compute_shohizei(inp: ShohizeiInput, registry: Optional[RuleRegistry] = None) -> TaxResult:
    reg = registry or default_registry()
    ctx = TaxCtx(inp.confirmed)
    p = inp.period
    months = months_in_period(p.start, p.end)
    view = ctx.view('shz', '消費税及び地方消費税の確定申告書（第一表の主な欄）', '一般用・簡易課税用', [('value', '金額')])
    K = lambda line: f'shz:{line}:value'  # noqa: E731

    if months > 12:
        ctx.finding('SHZ_PERIOD', 'critical', '入力', '課税期間が1年を超えています', f'{months}か月です。', '課税期間を確認してください。')
    if p.start < date(2023, 10, 1):
        ctx.finding('SHZ_PRE_INVOICE', 'critical', '対象外', 'インボイス制度の開始前の日を含む課税期間は対象外です',
                    '令和5年9月30日以前の日を含む課税期間は、本システムでは計算しません。', '別の方法で作成してください。')

    form = reg.for_period('consumption_tax_forms', p.start, p.end)
    if ctx.require_rule(form, 'consumption_tax_forms', '消費税の申告書様式') is False and form is not None:
        ctx.finding('SHZ_FORM', 'critical', 'ルール', 'この課税期間の申告書様式は対象外です', '', '別の方法で作成してください。')

    if inp.method not in ('general', 'simplified', 'two_tenths'):
        ctx.finding('SHZ_METHOD', 'critical', '入力', '計算方法が不正です', inp.method, '一般課税・簡易課税・2割特例から選んでください。')
    if inp.sales_calc not in ('warimodoshi', 'tsumiage') or inp.purchase_calc not in ('warimodoshi', 'invoice_tsumiage', 'book_tsumiage'):
        ctx.finding('SHZ_CALC', 'critical', '入力', '税額の計算方式が不正です', f'{inp.sales_calc}／{inp.purchase_calc}', '設定を確認してください。')

    # ---------------------------------------------------------------- 1 取引の検証
    rate_rules: dict = {}
    for i, t in enumerate(inp.txns):
        tgt = [{'type': 'txn', 'id': t.source or str(i)}]
        if t.kind not in KINDS:
            ctx.finding('SHZ_KIND', 'critical', '税区分', '標準の区分に読み替えられない取引があります',
                        f'区分「{t.kind}」（{t.source or i}）。', '税区分の対応表を確認してください。', tgt)
            continue
        if not (p.start <= t.date <= p.end):
            ctx.finding('SHZ_TXN_OUTSIDE', 'critical', '入力', '課税期間外の取引があります',
                        f'{t.date.isoformat()}（{t.source or i}）。', '取込の期間を確認してください。', tgt)
        if t.gross < 0:
            ctx.finding('SHZ_NEGATIVE', 'critical', '入力', '金額がマイナスの取引があります',
                        f'{t.source or i}：返還等は区分（売上の返還等・仕入の返還等）で表し、金額は正の数にします。', '取込を確認してください。', tgt)
        needs_rate = t.kind in ('sales', 'sales_return', 'purchase', 'purchase_return', 'bad_debt', 'bad_debt_recovery')
        if needs_rate:
            if t.rate not in ('standard', 'reduced'):
                ctx.finding('SHZ_RATE', 'critical', '税区分', '税率の分からない課税取引があります',
                            f'{t.source or i}：税率「{t.rate}」。', '税区分を確認してください。', tgt)
                continue
            rv = reg.find('consumption_tax_rates', t.date)
            if rv is None or rv.status != 'source_checked':
                ctx.finding('SHZ_RATE_RULE', 'critical', 'ルール', 'この取引日の税率は未登録・未確認です',
                            f'{t.date.isoformat()}（{t.source or i}）。令和9年4月1日以後の飲食料品の税率引下げなどは未対応です。',
                            '税率を確認してから版を追加してください。', tgt)
                if rv is not None:
                    ctx.use_rule(rv)
            else:
                rate_rules[rv.ref] = rv
                ctx.use_rule(rv)
    for t in inp.txns:
        if t.kind == 'purchase' and not t.qualified and t.rate in RATE_NUM:
            rv = reg.find('invoice_transitional_deduction', t.date)
            if rv is not None:
                ctx.use_rule(rv)

    critical_inputs = any(f.severity == 'critical' for f in ctx.findings)

    def total(kind: str, rate: str, qualified: Optional[bool] = None) -> int:
        return sum(t.gross for t in inp.txns if t.kind == kind and t.rate == rate
                   and (qualified is None or t.qualified == qualified))

    def total_tax(kind: str, rate: str) -> Optional[int]:
        rows = [t for t in inp.txns if t.kind == kind and t.rate == rate]
        if any(t.tax is None for t in rows):
            return None
        return sum(t.tax for t in rows)  # type: ignore[misc]

    # ---------------------------------------------------------------- 2 売上
    if inp.sales_calc == 'tsumiage':
        ok = ctx.confirm('sales_invoice_copies', '売上の積上げ計算の要件',
                         '交付した適格請求書・適格簡易請求書（税率ごとの消費税額等の記載があるもの）の写しを保存し、'
                         '仕訳の消費税額が請求書の消費税額等と一致していること（消費税法第45条第5項、施行令第62条）。')
        if inp.purchase_calc == 'warimodoshi':
            ctx.finding('SHZ_COMBO', 'critical', '計算方式', '売上を積上げ計算する場合、仕入は割戻し計算できません',
                        '仕入税額を割戻し計算できるのは、売上税額を割戻し計算している場合に限られます（国税庁 No.6391、施行令第46条第3項）。',
                        '仕入を請求書等積上げ又は帳簿積上げにしてください。')
        del ok
    if inp.purchase_calc in ('invoice_tsumiage', 'book_tsumiage') and inp.method == 'general':
        ctx.confirm('purchase_tsumiage_basis', '仕入の積上げ計算の基礎',
                    '請求書等積上げ：受領した適格請求書等の消費税額等を仕訳の税額にしている。'
                    '帳簿積上げ：課税仕入れの都度、支払対価×10/110（8/108）の1円未満を切捨て又は四捨五入して仮払消費税等に計上している'
                    '（国税庁 No.6391）。')

    base_by_rate: dict[str, int] = {}
    tax_by_rate: dict[str, Optional[int]] = {}
    for rate in ('standard', 'reduced'):
        label = RATES[rate]
        gross = total('sales', rate)
        net = net_from_gross(gross, rate)
        ctx.put(K(f'sales_net_{rate}'), net, label=f'課税資産の譲渡等の対価の額（{label}）',
                formula=f'課税売上（税込）{fmt_yen(gross)} × 100/{"110" if rate == "standard" else "108"}（1円未満切捨て）',
                basis=[B_BASE])
        base = floor_unit(max(net, 0), 1000)
        base_by_rate[rate] = ctx.put(K(f'base_{rate}'), base, label=f'課税標準額（{label}）',
                                     formula='1,000円未満切捨て', refs=[K(f'sales_net_{rate}')], basis=[B_BASE, B_ROUND_BASE])
        r = RATE_NUM[rate][0]
        if inp.sales_calc == 'warimodoshi':
            tv = _floor(Fraction(base) * r)
            formula = f'課税標準額 × {"7.8" if rate == "standard" else "6.24"}%（1円未満切捨て）'
        else:
            tt = total_tax('sales', rate)
            if tt is None:
                ctx.finding('SHZ_TSUMIAGE_TAX', 'critical', '入力', '売上の積上げ計算に必要な税額がない取引があります',
                            f'{label}の課税売上に、仕訳の消費税額がない行があります。', '税額のある仕訳帳を取り込んでください。')
                tv = None
            else:
                tv = _floor(Fraction(tt) * Fraction(78, 100))
            formula = f'適格請求書等の消費税額等の合計 {fmt_yen(tt)} × 78/100（1円未満切捨て）'
        tax_by_rate[rate] = ctx.put(K(f'tax_{rate}'), tv, label=f'消費税額（{label}）', formula=formula,
                                    refs=[K(f'base_{rate}')], basis=['消費税法第29条', B_CALC])

    l1 = ctx.put(K('1'), sum(base_by_rate.values()), label='① 課税標準額', formula='税率ごとの課税標準額の合計',
                 refs=[K('base_standard'), K('base_reduced')], basis=[B_BASE])
    l2 = ctx.put(K('2'), None if any(v is None for v in tax_by_rate.values()) else sum(tax_by_rate.values()),  # type: ignore[arg-type]
                 label='② 消費税額', formula='税率ごとの消費税額の合計', refs=[K('tax_standard'), K('tax_reduced')], basis=[B_CALC])

    def rated_tax(kind: str) -> int:
        return sum(tax_from_gross(total(kind, rate), rate) for rate in ('standard', 'reduced'))

    l3 = ctx.put(K('3'), rated_tax('bad_debt_recovery'), label='③ 控除過大調整税額（貸倒回収に係る消費税額）',
                 formula='回収した貸倒れ（税込）× 7.8/110（6.24/108）', basis=['消費税法第39条第3項'])
    l5 = ctx.put(K('5'), rated_tax('sales_return'), label='⑤ 返還等対価に係る税額',
                 formula='売上の返還等（税込）× 7.8/110（6.24/108）', basis=['消費税法第38条第1項'])
    l6 = ctx.put(K('6'), rated_tax('bad_debt'), label='⑥ 貸倒れに係る税額',
                 formula='貸倒れ（税込）× 7.8/110（6.24/108）', basis=['消費税法第39条第1項'])

    # ---------------------------------------------------------------- 3 課税売上割合
    taxable_net = sum(net_from_gross(total('sales', r), r) - net_from_gross(total('sales_return', r), r) for r in ('standard', 'reduced'))
    export = sum(t.gross for t in inp.txns if t.kind == 'export')
    nontaxable = (sum(t.gross for t in inp.txns if t.kind == 'nontaxable_sales')
                  - sum(t.gross for t in inp.txns if t.kind == 'nontaxable_sales_return')
                  + _floor(Fraction(sum(t.gross for t in inp.txns if t.kind == 'securities_sales'), 20)))
    numer = taxable_net + export
    denom = numer + nontaxable
    ratio: Optional[Fraction] = Fraction(numer, denom) if denom > 0 else None
    ctx.put(K('taxable_sales'), numer, label='課税売上高（税抜・返還等控除後、免税売上を含む）',
            formula='課税売上（税抜）−売上の返還等（税抜）＋輸出免税売上', basis=['消費税法第30条第6項', '施行令第48条'])
    ctx.put(K('total_sales'), denom, label='資産の譲渡等の対価の額（課税売上割合の分母）',
            formula='課税売上高＋非課税売上（返還等控除後）＋有価証券等の譲渡対価×5%', basis=['施行令第48条第1項・第5項'])
    ctx.text(K('ratio'), _ratio_str(ratio), label='課税売上割合', formula='分子÷分母（端数処理なしで判定。表示は小数点以下2位未満切捨て）',
             unit='rate')

    # ---------------------------------------------------------------- 4 控除対象仕入税額
    deduction: Optional[int] = None
    method = inp.method
    if method == 'general':
        deduction = _general_deduction(ctx, inp, reg, ratio, numer, months, K)
    elif method == 'simplified':
        deduction = _simplified_deduction(ctx, inp, reg, l2, l3, l5, K)
    elif method == 'two_tenths':
        deduction = _two_tenths_deduction(ctx, inp, reg, l2, l3, l5, K)
    l4 = ctx.put(K('4'), deduction, label='④ 控除対象仕入税額', formula={'general': '一般課税（付表2-3）',
                 'simplified': '簡易課税（付表5-3）', 'two_tenths': '2割特例（付表6）'}.get(method, ''),
                 refs=[K('deduction_detail')] if ctx.has(K('deduction_detail')) else [], basis=[B_DED])

    # ---------------------------------------------------------------- 5 差引・納付・地方消費税
    l7 = None if l4 is None else l4 + l5 + l6
    ctx.put(K('7'), l7, label='⑦ 控除税額小計', formula='④＋⑤＋⑥', refs=[K('4'), K('5'), K('6')], basis=[B_CALC])
    raw = None if (l2 is None or l7 is None) else l2 + l3 - l7
    l8 = None if raw is None else max(-raw, 0)
    l9 = None if raw is None else floor_unit(max(raw, 0), 100)
    ctx.put(K('8'), l8, label='⑧ 控除不足還付税額', formula='⑦−②−③（プラスの場合）', refs=[K('2'), K('3'), K('7')], basis=['消費税法第52条'])
    ctx.put(K('9'), l9, label='⑨ 差引税額', formula='②＋③−⑦（100円未満切捨て）', refs=[K('2'), K('3'), K('7')], basis=[B_CALC, B_ROUND_AMT])
    l10 = ctx.put(K('10'), inp.interim_national, label='⑩ 中間納付税額', source='input', basis=['消費税法第48条'])
    l11 = None if l9 is None else max(l9 - l10, 0)
    l12 = None if l9 is None else max(l10 - l9, 0)
    ctx.put(K('11'), l11, label='⑪ 納付税額', formula='⑨−⑩', refs=[K('9'), K('10')], basis=['消費税法第49条'])
    ctx.put(K('12'), l12, label='⑫ 中間納付還付税額', formula='⑩−⑨', refs=[K('9'), K('10')], basis=['消費税法第53条'])

    local_ratio = Fraction(22, 78)
    l17 = None if l8 is None else _floor(Fraction(l8) * local_ratio)
    l18 = None if l9 is None else _floor(Fraction(l9) * local_ratio)
    l20 = None if l18 is None else floor_unit(l18, 100)
    ctx.put(K('17'), l17, label='⑰ 地方消費税の課税標準となる消費税額 控除不足還付税額', formula='⑧', refs=[K('8')], basis=[B_LOCAL])
    ctx.put(K('19'), l17, label='⑲ 還付額（譲渡割額）', formula='⑧×22/78（1円未満切捨て）', refs=[K('8')], basis=[B_LOCAL])
    ctx.put(K('20'), l20, label='⑳ 納税額（譲渡割額）', formula='⑨×22/78（100円未満切捨て）', refs=[K('9')], basis=[B_LOCAL, '地方税法第20条の4の2第3項'])
    l21 = ctx.put(K('21'), inp.interim_local, label='㉑ 中間納付譲渡割額', source='input', basis=[B_LOCAL])
    l22 = None if l20 is None else max(l20 - l21, 0)
    l23 = None if l20 is None else max(l21 - l20, 0)
    ctx.put(K('22'), l22, label='㉒ 納付譲渡割額', formula='⑳−㉑', refs=[K('20'), K('21')], basis=[B_LOCAL])
    ctx.put(K('23'), l23, label='㉓ 中間納付還付譲渡割額', formula='㉑−⑳', refs=[K('20'), K('21')], basis=[B_LOCAL])
    due_total = None if (l11 is None or l22 is None) else l11 + l22
    refund_total = None if (l8 is None or l12 is None or l17 is None or l23 is None) else l8 + l12 + l17 + l23
    ctx.put(K('26'), None if due_total is None else due_total - (refund_total or 0),
            label='㉖ 消費税及び地方消費税の合計（納付又は還付）税額', formula='（⑪＋㉒）−（⑧＋⑫＋⑲＋㉓）。マイナスは還付',
            refs=[K('11'), K('22'), K('8'), K('12'), K('19'), K('23')])

    for line, label in (('1', '① 課税標準額'), ('2', '② 消費税額'), ('3', '③ 控除過大調整税額'), ('4', '④ 控除対象仕入税額'),
                        ('5', '⑤ 返還等対価に係る税額'), ('6', '⑥ 貸倒れに係る税額'), ('7', '⑦ 控除税額小計'),
                        ('8', '⑧ 控除不足還付税額'), ('9', '⑨ 差引税額'), ('10', '⑩ 中間納付税額'), ('11', '⑪ 納付税額'),
                        ('12', '⑫ 中間納付還付税額'), ('19', '⑲ 還付額（譲渡割額）'), ('20', '⑳ 納税額（譲渡割額）'),
                        ('21', '㉑ 中間納付譲渡割額'), ('22', '㉒ 納付譲渡割額'), ('23', '㉓ 中間納付還付譲渡割額'),
                        ('26', '㉖ 合計（納付又は還付）税額')):
        view.row(line, label, {'value': K(line)}, kind='total' if line in ('11', '22', '26') else 'row')

    # ---------------------------------------------------------------- 6 決算整理の候補
    entries = _closing_entries(ctx, inp, l11, l22, l8, l17, l12, l23, K)

    summary = {
        'company_name': inp.company_name, 'period_start': p.start.isoformat(), 'period_end': p.end.isoformat(),
        'months': months, 'method': method, 'sales_calc': inp.sales_calc, 'purchase_calc': inp.purchase_calc,
        'taxable_sales_ratio': _ratio_str(ratio), 'taxable_sales': numer,
        'national_due': l11, 'local_due': l22, 'total_due': due_total,
        'national_refund': None if l8 is None else l8 + (l12 or 0), 'local_refund': None if l17 is None else l17 + (l23 or 0),
        'net_total': ctx.val(K('26')), 'closing_entries': entries, 'input_errors': critical_inputs,
    }
    return ctx.result('shohizei', '消費税及び地方消費税', summary)


# ------------------------------------------------------------------------ 一般課税
def _purchase_tax(ctx: TaxCtx, inp: ShohizeiInput, reg: RuleRegistry, rows: list[TaxTxn]) -> Optional[int]:
    """課税仕入れに係る消費税額（返還等を控除、経過措置を含む）。rows は purchase / purchase_return。"""
    total = Fraction(0)
    for rate in ('standard', 'reduced'):
        for sign, kind in ((1, 'purchase'), (-1, 'purchase_return')):
            q = [t for t in rows if t.kind == kind and t.rate == rate and t.qualified]
            if inp.purchase_calc == 'warimodoshi':
                part = Fraction(sum(t.gross for t in q)) * RATE_NUM[rate][0] / RATE_NUM[rate][1]
                part = Fraction(_floor(part))
            else:
                if any(t.tax is None for t in q):
                    ctx.finding('SHZ_PURCHASE_TAX', 'critical', '入力', '仕入の積上げ計算に必要な税額がない取引があります',
                                '課税仕入れの仕訳に消費税額がない行があります。', '税額のある仕訳帳を取り込んでください。')
                    return None
                part = Fraction(_floor(Fraction(sum(t.tax for t in q)) * Fraction(78, 100)))  # type: ignore[misc]
            total += sign * part
            # 適格請求書等のない仕入れ：仕入れの日の控除割合
            by_ratio: dict[str, list[TaxTxn]] = defaultdict(list)
            for t in rows:
                if t.kind == kind and t.rate == rate and not t.qualified:
                    rv = reg.find('invoice_transitional_deduction', t.date)
                    by_ratio[rv.ref if rv else 'none'].append(t)
            for ref, ts in by_ratio.items():
                rv = None if ref == 'none' else next(r for r in reg.versions('invoice_transitional_deduction') if r.ref == ref)
                if rv is None or rv.status == 'not_applicable':
                    ctx.finding('SHZ_TRANSITIONAL_NA', 'critical', 'ルール', '経過措置の対象外の期間の仕入れです',
                                '適格請求書等のない仕入れの日が、経過措置の期間外です。', '取引日と税区分を確認してください。')
                    continue
                ratio = Fraction(rv.dec('ratio'))
                # 仮の仕入税額は支払対価（税込）から計算する（適格請求書等の税額がないため）
                tmp = Fraction(sum(t.gross for t in ts)) * RATE_NUM[rate][0] / RATE_NUM[rate][1]
                total += sign * Fraction(_floor(tmp * ratio))
    return _floor(total)


def _general_deduction(ctx: TaxCtx, inp: ShohizeiInput, reg: RuleRegistry, ratio: Optional[Fraction], taxable_sales: int,
                       months: int, K) -> Optional[int]:
    rows = [t for t in inp.txns if t.kind in PURCHASE_KINDS]
    # 経過措置の上限（1者あたり）
    cap_rule = reg.for_period('invoice_transitional_cap', inp.period.start, inp.period.end)
    if cap_rule is not None and cap_rule.status == 'source_checked':
        ctx.use_rule(cap_rule)
        cap = cap_rule.yen('cap_annual')
        by_sup: dict[str, int] = defaultdict(int)
        for t in rows:
            if t.kind == 'purchase' and not t.qualified:
                by_sup[t.supplier or '（仕入先不明）'] += t.gross
        for sup, amt in by_sup.items():
            if amt > cap:
                ctx.finding('SHZ_TRANSITIONAL_CAP', 'critical', '計算', '経過措置の上限を超える仕入先があります',
                            f'{sup}：適格請求書等のない課税仕入れ {fmt_yen(amt)} 円が上限 {fmt_yen(cap)} 円を超えています。超える部分は経過措置を適用できません。',
                            '超える部分の扱いを含めて別途計算してください（本システムは対象外）。', [{'type': 'supplier', 'key': sup}])
            elif amt * 10 >= cap * 9:
                ctx.finding('SHZ_TRANSITIONAL_CAP_NEAR', 'warning', '計算', '経過措置の上限に近い仕入先があります',
                            f'{sup}：{fmt_yen(amt)} 円（上限 {fmt_yen(cap)} 円）。', '取引先別の合計を確認してください。', [{'type': 'supplier', 'key': sup}])
        if months < 12 and by_sup:
            ctx.confirm('transitional_cap_short_period', '経過措置の上限（課税期間が1年未満）',
                        '課税期間が1年未満の場合の上限額の扱いを確認したこと。')
    if any(t.kind == 'purchase' and not t.qualified for t in rows):
        ctx.confirm('transitional_records', '経過措置の適用要件',
                    '適格請求書等のない仕入れについて、帳簿に「80%控除対象」等の経過措置の適用を受ける旨を記載し、区分記載請求書等と同様の記載事項がある請求書等を保存していること。')

    full_tax = _purchase_tax(ctx, inp, reg, rows)
    ctx.put(K('purchase_tax'), full_tax, label='課税仕入れに係る消費税額（返還等控除後、経過措置を含む）',
            formula={'warimodoshi': '税込課税仕入 × 7.8/110（6.24/108）', 'invoice_tsumiage': '請求書等の消費税額等の合計 × 78/100',
                     'book_tsumiage': '帳簿の仮払消費税等の合計 × 78/100'}[inp.purchase_calc] + '、適格請求書等のないものは控除割合を乗じる',
            basis=['消費税法第30条第1項', '施行令第46条', '平成28年改正法附則第52条・第53条'])
    if full_tax is None:
        return None
    if ratio is None:
        if rows:
            ctx.finding('SHZ_NO_SALES', 'warning', '計算', '課税売上割合を計算できません',
                        '資産の譲渡等の対価の額が0円です。', '売上の取込を確認してください。')
        ratio = Fraction(1)
    annual_taxable = taxable_sales if months == 12 else _floor(Fraction(taxable_sales * 12, months))
    full = ratio >= Fraction(95, 100) and annual_taxable <= 500_000_000
    if full:
        ctx.put(K('deduction_detail'), full_tax, label='控除対象仕入税額（全額控除）',
                formula=f'課税売上割合 {_ratio_str(ratio)}（95%以上）かつ課税売上高（12か月換算）{fmt_yen(annual_taxable)} 円（5億円以下）',
                refs=[K('purchase_tax')], basis=['消費税法第30条第1項・第2項'])
        return full_tax

    # 個別対応方式・一括比例配分方式
    missing_use = [t for t in rows if t.use not in USES]
    candidates = []
    kobetsu = None
    if not missing_use:
        def part(use: str) -> int:
            sub = ShohizeiInput(inp.company_name, inp.period, purchase_calc=inp.purchase_calc,
                                txns=[t for t in rows if t.use == use])
            return _purchase_tax(ctx, sub, reg, sub.txns) or 0
        a, c = part('taxable'), part('common')
        kobetsu = a + _floor(Fraction(c) * ratio)
        candidates.append({'key': 'kobetsu', 'label': '個別対応方式', 'amount': kobetsu,
                           'formula': f'課税売上対応 {fmt_yen(a)} ＋ 共通対応 {fmt_yen(c)} × 課税売上割合 {_ratio_str(ratio)}'})
    else:
        ctx.finding('SHZ_USE_MISSING', 'warning', '入力', '用途区分のない課税仕入れがあるため、個別対応方式は計算していません',
                    f'{len(missing_use)} 件の課税仕入れに用途区分（課税売上対応・非課税売上対応・共通対応）がありません。',
                    '個別対応方式を使う場合は用途区分を入れてください。')
    ikkatsu = _floor(Fraction(full_tax) * ratio)
    candidates.append({'key': 'ikkatsu', 'label': '一括比例配分方式', 'amount': ikkatsu,
                       'formula': f'{fmt_yen(full_tax)} × 課税売上割合 {_ratio_str(ratio)}'})
    candidates.sort(key=lambda c: -c['amount'])
    ctx.candidates.append({'kind': 'proportional', 'title': '控除対象仕入税額の計算方式', 'options': candidates,
                           'note': '一括比例配分方式を選ぶと2年間継続適用が必要です（消費税法第30条第5項）。'})
    choice = inp.proportional_choice
    if inp.ikkatsu_locked:
        if choice == 'kobetsu':
            ctx.finding('SHZ_IKKATSU_LOCKED', 'critical', '計算方式', '一括比例配分方式の2年継続の期間内です',
                        '前期までに一括比例配分方式を適用しており、個別対応方式は選べません。', '一括比例配分方式にしてください。')
        choice = 'ikkatsu'
    ctx.confirm('proportional_choice', '控除対象仕入税額の計算方式の選択',
                '個別対応方式・一括比例配分方式のどちらを適用するか（前期までの適用状況を含む）を確認したこと。')
    if choice is None:
        choice = candidates[0]['key']
        ctx.finding('SHZ_PROPORTIONAL_PROPOSED', 'warning', '計算方式', '控除対象仕入税額の計算方式を仮に選んでいます',
                    f'有利な「{candidates[0]["label"]}」で仮に計算しました。', '計算方式を選んでください。')
    chosen = next((c for c in candidates if c['key'] == choice), None)
    if chosen is None:
        ctx.finding('SHZ_PROPORTIONAL_NA', 'critical', '計算方式', '選んだ計算方式で計算できません',
                    f'「{choice}」の計算に必要な情報（用途区分）がありません。', '用途区分を入れるか、別の方式を選んでください。')
        return None
    ctx.put(K('deduction_detail'), chosen['amount'], label=f'控除対象仕入税額（{chosen["label"]}）', formula=chosen['formula'],
            refs=[K('purchase_tax')], basis=['消費税法第30条第2項・第4項・第5項'])
    return chosen['amount']


# ------------------------------------------------------------------------ 簡易課税
def _simplified_deduction(ctx: TaxCtx, inp: ShohizeiInput, reg: RuleRegistry, l2, l3, l5, K) -> Optional[int]:
    rv = reg.for_period('simplified_tax', inp.period.start, inp.period.end)
    if not ctx.require_rule(rv, 'simplified_tax', '簡易課税'):
        return None
    el = inp.simplified
    if el.base_period_taxable_sales is None:
        ctx.confirm('simplified_base_period', '簡易課税：基準期間の課税売上高', '基準期間の課税売上高が5,000万円以下であること。')
    elif el.base_period_taxable_sales > rv.yen('base_limit'):
        ctx.finding('SHZ_SIMPLIFIED_LIMIT', 'critical', '要件', '基準期間の課税売上高が5,000万円を超えるため簡易課税は使えません',
                    f'基準期間の課税売上高 {fmt_yen(el.base_period_taxable_sales)} 円。', '一般課税で計算してください。')
    if el.notification_effective is False:
        ctx.finding('SHZ_SIMPLIFIED_NOTICE', 'critical', '要件', '簡易課税制度選択届出書の効力がありません', '', '一般課税で計算してください。')
    ctx.confirm('simplified_notification', '簡易課税：選択届出書の効力',
                '簡易課税制度選択届出書を課税期間の初日の前日まで（特例の場合はその期限まで）に提出し、不適用届出書を提出していないこと。')

    if el.permanent_establishment_ok is False:
        ctx.finding('SHZ_SIMPLIFIED_PE', 'critical', '要件', '恒久的施設を有しない国外事業者は簡易課税を使えません', '', '一般課税で計算してください。')

    rates = {int(k): Fraction(v) for k, v in rv.get('rates').items()}
    sales_by_type: dict[int, int] = defaultdict(int)
    tax_by_type: dict[int, int] = defaultdict(int)
    unknown = 0
    for t in inp.txns:
        if t.kind not in ('sales', 'sales_return') or t.rate not in RATE_NUM:
            continue
        if t.business_type not in rates:
            unknown += 1
            continue
        sign = 1 if t.kind == 'sales' else -1
        sales_by_type[t.business_type] += sign * net_from_gross(t.gross, t.rate)
        tax_by_type[t.business_type] += sign * tax_from_gross(t.gross, t.rate)
    if unknown:
        ctx.finding('SHZ_BUSINESS_TYPE', 'critical', '入力', '事業区分の決まらない売上があります',
                    f'{unknown} 件の課税売上（返還等を含む）に事業区分（第一種〜第六種）がありません。推測で区分しません。',
                    '売上の科目・品目と事業区分の対応表を設定してください。')
        return None
    if l2 is None:
        return None
    base = l2 + l3 - l5  # 控除対象仕入税額の計算の基礎となる消費税額
    ctx.put(K('simplified_base'), base, label='控除対象仕入税額の計算の基礎となる消費税額',
            formula='②消費税額＋③控除過大調整税額−⑤返還等対価に係る税額', refs=[K('2'), K('3'), K('5')], basis=['消費税法第37条第1項'])
    types = sorted(t for t, v in sales_by_type.items() if v)
    total_sales = sum(sales_by_type[t] for t in types)
    total_tax = sum(tax_by_type[t] for t in types)
    if not types or total_tax <= 0 or base <= 0:
        ctx.put(K('deduction_detail'), 0, label='控除対象仕入税額（簡易課税）', formula='基礎となる消費税額が0以下', refs=[K('simplified_base')])
        return 0

    cands = []
    weighted = sum(Fraction(tax_by_type[t]) * rates[t] for t in types) / Fraction(total_tax)
    cands.append({'key': 'principle', 'label': '原則法' if len(types) > 1 else f'第{types[0]}種事業のみ',
                  'rate': weighted, 'formula': '各事業区分の消費税額×みなし仕入率の合計÷消費税額の合計'})
    th = Fraction(rv.dec('special_threshold'))
    if len(types) >= 2:
        for t in types:
            if Fraction(sales_by_type[t], total_sales) >= th:
                cands.append({'key': f'special1:{t}', 'label': f'特例（第{t}種事業が75%以上）', 'rate': rates[t],
                              'formula': f'第{t}種事業の課税売上高 {fmt_yen(sales_by_type[t])} ÷ 課税売上高 {fmt_yen(total_sales)} ≧ 75% → 全体に {rates[t] * 100}%'})
    if len(types) >= 3:
        for i in types:
            for j in types:
                if i == j or rates[i] <= rates[j]:
                    continue
                if Fraction(sales_by_type[i] + sales_by_type[j], total_sales) >= th:
                    r = (Fraction(tax_by_type[i]) * rates[i] + Fraction(total_tax - tax_by_type[i]) * rates[j]) / Fraction(total_tax)
                    cands.append({'key': f'special2:{i}-{j}', 'label': f'特例（第{i}種・第{j}種事業で75%以上）', 'rate': r,
                                  'formula': f'第{i}種の消費税額×{rates[i] * 100}%＋それ以外×{rates[j] * 100}%'})
    options = []
    for c in cands:
        amount = _floor(Fraction(base) * c['rate'])
        options.append({'key': c['key'], 'label': c['label'], 'amount': amount, 'formula': c['formula'],
                        'rate': _ratio_str(c['rate'])})
    options.sort(key=lambda o: -o['amount'])
    ctx.candidates.append({'kind': 'simplified', 'title': '簡易課税の控除対象仕入税額の計算方法', 'options': options,
                           'note': '要件を満たす方法の候補です。適用する方法を選んでください（国税庁 No.6505）。',
                           'sales_by_type': {str(t): sales_by_type[t] for t in types}})
    choice = inp.simplified_choice
    if len(options) > 1:
        ctx.confirm('simplified_choice', '簡易課税の計算方法の選択', '原則法・75%特例のどれを適用するかを選んだこと。')
    if choice is None:
        choice = options[0]['key']
        if len(options) > 1:
            ctx.finding('SHZ_SIMPLIFIED_PROPOSED', 'warning', '計算方式', '簡易課税の計算方法を仮に選んでいます',
                        f'控除額が最も大きい「{options[0]["label"]}」で仮に計算しました。', '適用する方法を選んでください。')
    chosen = next((o for o in options if o['key'] == choice), None)
    if chosen is None:
        ctx.finding('SHZ_SIMPLIFIED_NA', 'critical', '計算方式', '選んだ簡易課税の計算方法は要件を満たしません',
                    f'「{choice}」。', '候補から選んでください。')
        return None
    ctx.put(K('deduction_detail'), chosen['amount'], label=f'控除対象仕入税額（簡易課税・{chosen["label"]}）',
            formula=f'基礎となる消費税額 {fmt_yen(base)} × みなし仕入率 {chosen["rate"]}（{chosen["formula"]}）',
            refs=[K('simplified_base')], basis=['消費税法第37条', '施行令第57条'])
    return chosen['amount']


# ------------------------------------------------------------------------ 2割特例
def _two_tenths_deduction(ctx: TaxCtx, inp: ShohizeiInput, reg: RuleRegistry, l2, l3, l5, K) -> Optional[int]:
    p = inp.period
    rv = reg.versions('two_tenths_special')[0]
    ctx.use_rule(rv)
    w_from = date.fromisoformat(rv.get('window_from'))
    w_to = date.fromisoformat(rv.get('window_to'))
    if not (p.start <= w_to and p.end >= w_from):
        ctx.finding('SHZ_TWO_TENTHS_PERIOD', 'critical', '要件', 'この課税期間は2割特例の対象外です',
                    '2割特例は、令和5年10月1日から令和8年9月30日までの日を含む課税期間に限られます。法人には3割特例はありません。',
                    '一般課税又は簡易課税で計算してください。')
        return None
    el = inp.two_tenths
    items = [
        ('registered_invoice_issuer', '適格請求書発行事業者の登録をしている'),
        ('base_period_sales_le_10m', '基準期間の課税売上高が1,000万円以下'),
        ('specified_period_le_10m', '特定期間の課税売上高（又は給与等支払額）が1,000万円以下'),
        ('not_elected_taxable', '課税事業者選択届出書の提出により課税事業者となっていない'),
        ('not_special_new_corp', '新設法人・特定新規設立法人・調整対象固定資産等の取得による納税義務の特例に当たらない'),
        ('no_period_shortening', '課税期間の短縮の特例を受けていない'),
    ]
    unknown = []
    for key, label in items:
        v = getattr(el, key)
        if v is False:
            ctx.finding(f'SHZ_TWO_TENTHS_{key.upper()}', 'critical', '要件', f'2割特例の要件を満たしません：{label}', '',
                        '一般課税又は簡易課税で計算してください。')
            return None
        if v is None:
            unknown.append(label)
    ctx.confirm('two_tenths_eligibility', '2割特例の適用要件',
                'インボイス登録がなければ免税事業者であったこと（' + '、'.join(lbl for _, lbl in items) + '）を資料で確認したこと。'
                + (f'未入力：{"、".join(unknown)}' if unknown else ''))
    if unknown:
        ctx.confirmations['two_tenths_eligibility'].confirmed = False
    if l2 is None:
        return None
    base = l2 + l3 - l5
    amount = _floor(Fraction(max(base, 0)) * Fraction(rv.dec('ratio')))
    ctx.put(K('deduction_detail'), amount, label='特別控除税額（2割特例）',
            formula=f'（②消費税額＋③控除過大調整税額−⑤返還等対価に係る税額）{fmt_yen(base)} × 80%（1円未満切捨て）',
            refs=[K('2'), K('3'), K('5')], basis=['平成28年改正法附則第51条の2'])
    return amount


# ------------------------------------------------------------------------ 決算整理の候補
def _closing_entries(ctx: TaxCtx, inp: ShohizeiInput, l11, l22, l8, l17, l12, l23, K) -> list[dict]:
    if l11 is None or l22 is None:
        return []
    payable = l11 + l22 - (l8 or 0) - (l17 or 0) - (l12 or 0) - (l23 or 0)
    entries: list[dict] = []
    if inp.accounting == 'exclusive':
        if inp.booked_received_tax is None or inp.booked_paid_tax is None:
            ctx.finding('SHZ_BOOKED_MISSING', 'warning', '決算整理', '仮受消費税等・仮払消費税等の残高がありません',
                        '税抜経理の決算整理の候補（雑益・雑損）を作れません。', '試算表を取り込んでください。')
            return []
        net_booked = inp.booked_received_tax - inp.booked_paid_tax - inp.booked_interim_paid
        diff = net_booked - payable
        entries.append({'id': 'shz-close-1', 'title': '仮受消費税等・仮払消費税等の精算',
                        'lines': [{'side': 'debit', 'account': '仮受消費税等', 'amount': inp.booked_received_tax},
                                  {'side': 'credit', 'account': '仮払消費税等', 'amount': inp.booked_paid_tax + inp.booked_interim_paid}]
                                 + ([{'side': 'credit', 'account': '未払消費税等', 'amount': payable}] if payable >= 0 else
                                    [{'side': 'debit', 'account': '未収消費税等', 'amount': -payable}])
                                 + ([{'side': 'credit', 'account': '雑収入', 'amount': diff}] if diff > 0 else
                                    [{'side': 'debit', 'account': '雑損失', 'amount': -diff}] if diff < 0 else []),
                        'pl_effect': diff, 'note': '端数差額は雑収入（又は雑損失）。freee・TKC には登録しません（候補）。'})
    else:
        entries.append({'id': 'shz-close-1', 'title': '当期の消費税等の未払計上（税込経理）',
                        'lines': [{'side': 'debit', 'account': '租税公課', 'amount': payable},
                                  {'side': 'credit', 'account': '未払消費税等', 'amount': payable}] if payable >= 0 else
                                 [{'side': 'debit', 'account': '未収消費税等', 'amount': -payable},
                                  {'side': 'credit', 'account': '雑収入', 'amount': -payable}],
                        'pl_effect': -payable, 'note': '税込経理で未払計上する場合の候補。申告書の提出時の損金とする場合は計上しない。'})
    return entries
