"""消費税・地方消費税の確定申告（法人）の計算。

欄のキー：
  f13:<欄>:<A|B|C>  付表1-3（原則課税）／付表4-3（簡易課税）／付表6（2割特例）の税率別の欄。A＝6.24%、B＝7.8%、C＝合計
  f23:<欄>:<A|B|C>  付表2-3（課税売上割合・控除対象仕入税額）
  f53:<欄>:<区分>   付表5-3（簡易課税の控除対象仕入税額）
  sz1:<欄>:v        第一表
順序：売上（課税標準額・消費税額・返還等・貸倒れ）→ 控除対象仕入税額（方式ごと）→ 第一表 → 地方消費税 → 決算整理の候補
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import replace, asdict, dataclass, field
from datetime import date
from decimal import Decimal, ROUND_DOWN, ROUND_HALF_UP
from fractions import Fraction
from typing import Any, Optional

from ..cells import Ctx
from ..money import floor_unit
from ..periods import months_in_period
from ..rules.registry import RuleRegistry, default_registry
from .model import ShohizeiInput, TaxLine

RATES = ('8', '10')
FOOD_RATE_CHANGE = date(2027, 4, 1)
COL = {'8': 'A', '10': 'B'}
COL_LABEL = {'A': '6.24%適用分', 'B': '7.8%適用分', 'C': '合計'}
# 税率（国税分）と税込の分母
NUM = {'8': Fraction(624, 100), '10': Fraction(78, 10)}
GROSS = {'8': 108, '10': 110}
B = {
    'base': ['消費税法第28条', '消費税法第45条第1項第1号', '国税通則法第118条第1項'],
    'tax': ['消費税法第29条', '消費税法第45条第1項第2号'],
    'tsumiage': ['消費税法第45条第5項', '消費税法施行令第62条'],
    'return': ['消費税法第38条'], 'baddebt': ['消費税法第39条'], 'recover': ['消費税法第39条第3項'],
    'purchase': ['消費税法第30条第1項', '消費税法施行令第46条'],
    'transitional': ['平成28年改正法附則第52条', '平成28年改正法附則第53条'],
    'ratio': ['消費税法第30条第6項', '消費税法施行令第48条'],
    'full': ['消費税法第30条第2項'], 'individual': ['消費税法第30条第2項第1号'], 'proportional': ['消費税法第30条第2項第2号', '消費税法第30条第4項・第5項'],
    'purchase_return': ['消費税法第32条'],
    'simplified': ['消費税法第37条', '消費税法施行令第57条'],
    'niwari': ['平成28年改正法附則第51条の2'],
    'diff': ['消費税法第45条第1項第4号', '国税通則法第119条第1項'],
    'local': ['地方税法第72条の77', '地方税法第72条の83', '地方税法第72条の88'],
}


def fl(x: Fraction | Decimal) -> int:
    """1円未満切捨て（正の値）。"""
    if isinstance(x, Fraction):
        return x.numerator // x.denominator
    return int(x.to_integral_value(rounding=ROUND_DOWN))


def tax_of(incl: int, r: str) -> int:
    """税込の額 × 7.8/110（6.24/108）。"""
    return fl(Fraction(incl) * NUM[r] / GROSS[r])


@dataclass
class ShohizeiResult:
    cells: dict[str, dict]
    findings: list[dict]
    rules_used: list[dict]
    summary: dict[str, Any]
    candidates: list[dict] = field(default_factory=list)  # 決算整理の仕訳の候補（登録はしない）

    @property
    def critical_count(self) -> int:
        return sum(1 for f in self.findings if f['severity'] == 'critical')

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def compute_shohizei(inp: ShohizeiInput, registry: Optional[RuleRegistry] = None) -> ShohizeiResult:
    reg = registry or default_registry()
    ctx = Ctx()
    months = months_in_period(inp.start, inp.end)
    co = [{'type': 'page', 'page': 'shohizei'}]

    def find(code, sev, title, msg, action, targets=None):
        ctx.finding(code, sev, '消費税', title, msg, action, targets or co)

    rates_rule = reg.for_period('consumption_tax_rates', inp.start, inp.end)
    form_rule = reg.for_period('consumption_return_forms', inp.start, inp.end)
    for rr, name in ((rates_rule, '税率'), (form_rule, '申告書の様式')):
        if rr is None or not rr.usable:
            find('SZ_RULE_MISSING', 'critical', f'この課税期間の{name}のルールが未登録です', f'{inp.start}〜{inp.end}', '別の方法で作成してください。')
        else:
            ctx.use_rule(rr)
    if inp.method not in ('general', 'simplified', 'niwari'):
        raise ValueError(inp.method)

    unknown = [ln for ln in inp.lines if ln.kind not in (
        'sales_taxable', 'sales_export', 'sales_nontaxable', 'sales_securities', 'sales_return', 'bad_debt', 'bad_debt_recovered',
        'purchase_taxable', 'purchase_return', 'purchase_nontaxable', 'out_of_scope')]
    if unknown:
        find('SZ_KIND_UNKNOWN', 'critical', '標準の税区分にない明細があります', f'{len(unknown)} 件。', '税区分の対応表を確認してください。')
    bad_rate = [ln for ln in inp.lines if ln.kind not in ('sales_export', 'sales_nontaxable', 'sales_securities', 'purchase_nontaxable', 'out_of_scope')
                and ln.rate not in RATES]
    if bad_rate:
        find('SZ_RATE_UNKNOWN', 'critical', '税率が分からない明細があります', f'{len(bad_rate)} 件（10% か 8% 以外）。', '税区分を確認してください。')
    # 飲食料品の税率は令和9年4月1日から2年間引き下げられる（国税庁「飲食料品に係る2年間の消費税率引下げに関するQ&A」令和8年9月）。
    # その期間の税率はまだルールに登録していないので、計算を止める。
    # 8%でも新聞（定期購読）などは引下げの対象外。food=False と区分された明細は止めない
    food_new = [ln for ln in inp.lines if ln.rate == '8' and ln.on >= FOOD_RATE_CHANGE and ln.food is not False]
    if food_new:
        find('SZ_FOOD_RATE_CHANGED', 'critical', '令和9年4月1日以後の軽減税率の取引があります',
             f'{len(food_new)} 件。飲食料品の税率が引き下げられる期間の税率は、このシステムにまだ登録していません。',
             '飲食料品でない8%の取引（新聞の定期購読など）は food=False と区分してください。飲食料品の取引は、税率のルールを追加するまで別の方法で計算してください。')
    not_food = [ln for ln in inp.lines if ln.rate == '8' and ln.on >= FOOD_RATE_CHANGE and ln.food is False]
    if not_food:
        find('SZ_NOT_FOOD_CONFIRM', 'warning', '令和9年4月1日以後の8%の取引を「飲食料品ではない」として計算しました',
             f'{len(not_food)} 件（合計 {sum(ln.amount for ln in not_food):,} 円）。' + '、'.join(sorted({ln.source_ref or ln.partner or '（番号なし）' for ln in not_food})[:10]),
             '新聞の定期購読など、本当に飲食料品でないかを根拠資料で確認してください。')
    period_out = [ln for ln in inp.lines if not (inp.start <= ln.on <= inp.end)]
    if period_out:
        find('SZ_LINE_OUT_OF_PERIOD', 'critical', '課税期間の外の日付の明細があります', f'{len(period_out)} 件。', '取込の期間を確認してください。')

    by = defaultdict(list)
    for ln in inp.lines:
        by[(ln.kind, ln.rate)].append(ln)

    def total(kind, r=None):
        if r is None:
            return sum(ln.amount for ln in inp.lines if ln.kind == kind)
        return sum(ln.amount for ln in by[(kind, r)])

    # ------------------------------------------------------------- 売上（付表1-3 ①〜⑥）
    if inp.sales_calc == 'tsumiage':
        missing = [ln for ln in inp.lines if ln.kind == 'sales_taxable' and ln.tax is None]
        if missing:
            find('SZ_TSUMIAGE_TAX_MISSING', 'critical', '売上の積上げ計算に必要な税額がない明細があります', f'{len(missing)} 件。',
                 '適格請求書に記載した消費税額を取り込むか、割戻し計算にしてください。')
        if inp.confirmations.invoice_copies_kept is not True:
            find('SZ_TSUMIAGE_COPIES', 'critical' if inp.confirmations.invoice_copies_kept is False else 'warning',
                 '売上の積上げ計算の要件（適格請求書の写しの保存）を確認してください',
                 '積上げ計算は、交付した適格請求書等の写しを保存している場合に限られます。', '保存の状況を確認し、確認済みにしてください。')
        if inp.method == 'general' and inp.purchase_calc == 'warimodoshi':
            find('SZ_CALC_COMBINATION', 'critical', '売上を積上げ計算するときは、仕入を割戻し計算できません',
                 '消費税法施行令第46条第3項。', '仕入を請求書積上げ又は帳簿積上げにしてください。')
    taxable_excl_total = 0
    for r in RATES:
        c = COL[r]
        s_incl = total('sales_taxable', r)
        if inp.sales_calc == 'tsumiage':
            tax_sum = sum(ln.tax or 0 for ln in by[('sales_taxable', r)])
            excl = s_incl - tax_sum
            ctx.put(f'f13:1-1:{c}', excl, label=f'課税資産の譲渡等の対価の額（{COL_LABEL[c]}）', formula='Σ（税込の額−記載の税額）', basis=B['tsumiage'])
            base = floor_unit(max(excl, 0), 1000)
            ctx.put(f'f13:1:{c}', base, label=f'課税標準額（{COL_LABEL[c]}）', formula='①-1 の1,000円未満切捨て', refs=[f'f13:1-1:{c}'], basis=B['base'])
            ctx.put(f'f13:2:{c}', fl(Fraction(tax_sum) * Fraction(78, 100)), label=f'消費税額（{COL_LABEL[c]}）',
                    formula='Σ適格請求書に記載した税額 × 78/100（積上げ計算）', basis=B['tsumiage'])
        else:
            excl = fl(Fraction(s_incl) * 100 / GROSS[r])
            ctx.put(f'f13:1-1:{c}', excl, label=f'課税資産の譲渡等の対価の額（{COL_LABEL[c]}）', formula=f'税込の課税売上 {s_incl:,} × 100/{GROSS[r]}', basis=B['base'])
            base = floor_unit(max(excl, 0), 1000)
            ctx.put(f'f13:1:{c}', base, label=f'課税標準額（{COL_LABEL[c]}）', formula='①-1 の1,000円未満切捨て', refs=[f'f13:1-1:{c}'], basis=B['base'])
            ctx.put(f'f13:2:{c}', fl(Fraction(base) * NUM[r] / 100), label=f'消費税額（{COL_LABEL[c]}）',
                    formula=f'課税標準額 × {"6.24" if r == "8" else "7.8"}%', refs=[f'f13:1:{c}'], basis=B['tax'])
        taxable_excl_total += excl - fl(Fraction(total('sales_return', r)) * 100 / GROSS[r])
        ctx.put(f'f13:3:{c}', tax_of(total('bad_debt_recovered', r), r), label=f'控除過大調整税額（貸倒回収）（{COL_LABEL[c]}）',
                formula=f'貸倒回収額（税込）× {"6.24/108" if r == "8" else "7.8/110"}', basis=B['recover'])
        ctx.put(f'f13:5-1:{c}', tax_of(total('sales_return', r), r), label=f'売上げの返還等対価に係る税額（{COL_LABEL[c]}）',
                formula=f'売上の返還等（税込）× {"6.24/108" if r == "8" else "7.8/110"}', basis=B['return'])
        ctx.put(f'f13:6:{c}', tax_of(total('bad_debt', r), r), label=f'貸倒れに係る税額（{COL_LABEL[c]}）',
                formula=f'貸倒額（税込）× {"6.24/108" if r == "8" else "7.8/110"}', basis=B['baddebt'])

    export = total('sales_export')
    nontax = total('sales_nontaxable')
    sec = fl(Fraction(total('sales_securities')) * Fraction(5, 100))
    numer = taxable_excl_total + export
    denom = numer + nontax + sec
    annual_sales = fl(Fraction(numer) * 12 / months) if months else numer
    ratio = Fraction(numer, denom) if denom > 0 else Fraction(1)

    # ------------------------------------------------------------- 控除対象仕入税額
    deduct = {r: 0 for r in RATES}
    method_used = inp.method
    if inp.method == 'general':
        deduct, method_used = _general(ctx, inp, reg, by, ratio, annual_sales, numer, denom, export, nontax, sec, find)
    elif inp.method == 'simplified':
        deduct = _simplified(ctx, inp, reg, by, find)
    else:
        deduct = _niwari(ctx, inp, reg, find)

    # ------------------------------------------------------------- 付表1-3 ④〜⑨、第一表
    for r in RATES:
        c = COL[r]
        d = deduct[r]
        extra = 0
        if d < 0:  # 控除しきれない調整（控除過大調整税額へ）
            extra, d = -d, 0
        ctx.put(f'f13:4:{c}', d, label=f'控除対象仕入税額（{COL_LABEL[c]}）', formula='付表2-3・5-3・6 から', basis=B['purchase'])
        if extra:
            ctx.cells[f'f13:3:{c}'].value += extra
            ctx.note(f'f13:3:{c}', f'仕入の返還等が仕入税額を上回るため {extra:,} 円を控除過大調整税額に加えた')
    for line in ('1', '2', '3', '4', '5-1', '6'):
        ctx.put(f'f13:{line}:C', sum(ctx.val(f'f13:{line}:{COL[r]}') for r in RATES), label=f'付表1-3 {line}（合計）',
                formula='A＋B', refs=[f'f13:{line}:A', f'f13:{line}:B'], basis=['付表1-3'])

    v = ctx.val
    ctx.put('sz1:1:v', v('f13:1:C'), label='課税標準額', refs=['f13:1:C'], basis=B['base'])
    ctx.put('sz1:2:v', v('f13:2:C'), label='消費税額', refs=['f13:2:C'], basis=B['tax'])
    ctx.put('sz1:3:v', v('f13:3:C'), label='控除過大調整税額', refs=['f13:3:C'], basis=B['recover'])
    ctx.put('sz1:4:v', v('f13:4:C'), label='控除対象仕入税額', refs=['f13:4:C'], basis=B['purchase'])
    ctx.put('sz1:5:v', v('f13:5-1:C'), label='返還等対価に係る税額', refs=['f13:5-1:C'], basis=B['return'])
    ctx.put('sz1:6:v', v('f13:6:C'), label='貸倒れに係る税額', refs=['f13:6:C'], basis=B['baddebt'])
    ctx.put('sz1:7:v', v('sz1:4:v') + v('sz1:5:v') + v('sz1:6:v'), label='控除税額小計', formula='④＋⑤＋⑥',
            refs=['sz1:4:v', 'sz1:5:v', 'sz1:6:v'], basis=B['diff'])
    x = v('sz1:2:v') + v('sz1:3:v') - v('sz1:7:v')
    ctx.put('sz1:8:v', -x if x < 0 else 0, label='控除不足還付税額', formula='（⑦−②−③）', refs=['sz1:2:v', 'sz1:3:v', 'sz1:7:v'], basis=['消費税法第52条'])
    ctx.put('sz1:9:v', floor_unit(x, 100) if x > 0 else 0, label='差引税額', formula='（②＋③−⑦）100円未満切捨て',
            refs=['sz1:2:v', 'sz1:3:v', 'sz1:7:v'], basis=B['diff'])
    ctx.put('sz1:10:v', inp.interim_national, label='中間納付税額', source='input', basis=['消費税法第48条'])
    ctx.put('sz1:11:v', max(v('sz1:9:v') - v('sz1:10:v'), 0), label='納付税額', formula='⑨−⑩', refs=['sz1:9:v', 'sz1:10:v'], basis=['消費税法第49条'])
    ctx.put('sz1:12:v', max(v('sz1:10:v') - v('sz1:9:v'), 0), label='中間納付還付税額', formula='⑩−⑨', refs=['sz1:9:v', 'sz1:10:v'], basis=['消費税法第53条'])
    if inp.method == 'general':
        ctx.put('sz1:15:v', numer, label='課税資産の譲渡等の対価の額', formula='付表2-3 ④', basis=B['ratio'])
        ctx.put('sz1:16:v', denom, label='資産の譲渡等の対価の額', formula='付表2-3 ⑦', basis=B['ratio'])
    else:
        ctx.put('sz1:15:v', numer, label='この課税期間の課税売上高', formula='課税売上（税抜・返還等控除後）＋免税売上', basis=B['simplified'])
        base_ps = inp.simplified_base_period_sales if inp.method == 'simplified' else inp.niwari.base_period_sales
        ctx.put('sz1:16:v', base_ps, label='基準期間の課税売上高', source='input', basis=['消費税法第9条'])
    # 地方消費税
    ctx.put('sz1:17:v', v('sz1:8:v'), label='地方消費税の課税標準となる消費税額（控除不足還付税額）', refs=['sz1:8:v'], basis=B['local'])
    ctx.put('sz1:18:v', v('sz1:9:v'), label='地方消費税の課税標準となる消費税額（差引税額）', refs=['sz1:9:v'], basis=B['local'])
    ctx.put('sz1:19:v', fl(Fraction(v('sz1:17:v')) * Fraction(22, 78)), label='譲渡割額（還付額）', formula='⑰×22/78', refs=['sz1:17:v'], basis=B['local'])
    ctx.put('sz1:20:v', floor_unit(fl(Fraction(v('sz1:18:v')) * Fraction(22, 78)), 100), label='譲渡割額（納税額）', formula='⑱×22/78（100円未満切捨て）',
            refs=['sz1:18:v'], basis=B['local'])
    ctx.put('sz1:21:v', inp.interim_local, label='中間納付譲渡割額', source='input', basis=B['local'])
    ctx.put('sz1:22:v', max(v('sz1:20:v') - v('sz1:21:v'), 0), label='納付譲渡割額', formula='⑳−㉑', refs=['sz1:20:v', 'sz1:21:v'], basis=B['local'])
    ctx.put('sz1:23:v', max(v('sz1:21:v') - v('sz1:20:v'), 0), label='中間納付還付譲渡割額', formula='㉑−⑳', refs=['sz1:20:v', 'sz1:21:v'], basis=B['local'])
    grand = v('sz1:11:v') + v('sz1:22:v') - (v('sz1:8:v') + v('sz1:12:v') + v('sz1:19:v') + v('sz1:23:v'))
    ctx.put('sz1:26:v', grand, label='消費税及び地方消費税の合計（納付又は還付）税額', formula='（⑪＋㉒）−（⑧＋⑫＋⑲＋㉓）',
            refs=['sz1:11:v', 'sz1:22:v', 'sz1:8:v', 'sz1:12:v', 'sz1:19:v', 'sz1:23:v'], basis=['消費税法第45条', '地方税法第72条の88'])

    annual_national = v('sz1:9:v') - v('sz1:8:v')
    annual_local = v('sz1:20:v') - v('sz1:19:v')
    candidates = _candidates(ctx, inp, annual_national, annual_local, grand, find)
    summary = {
        'method': method_used, 'months': months, 'taxable_sales_ratio': str(Fraction(ratio).limit_denominator(10**9)) if denom else None,
        'taxable_sales_ratio_pct': float(ratio) * 100 if denom else None, 'annual_taxable_sales': annual_sales,
        'national_annual': annual_national, 'local_annual': annual_local, 'payable_total': grand,
        'national_payable': v('sz1:11:v') - v('sz1:8:v') - v('sz1:12:v'), 'local_payable': v('sz1:22:v') - v('sz1:19:v') - v('sz1:23:v'),
    }
    return ShohizeiResult({k: c.to_dict() for k, c in ctx.cells.items()}, [f.to_dict() for f in ctx.findings],
                          [r.to_dict() for r in ctx.rules_used.values()], summary, candidates)


def _purchase_tax(lines: list[TaxLine], r: str, calc: str, rounding: str) -> int:
    incl = sum(ln.amount for ln in lines)
    if calc == 'invoice':
        return fl(Fraction(sum(ln.tax or 0 for ln in lines)) * Fraction(78, 100))
    if calc == 'ledger':
        per = Fraction(10, 110) if r == '10' else Fraction(8, 108)
        mode = ROUND_HALF_UP if rounding == 'half_up' else ROUND_DOWN
        s = sum(int((Decimal(ln.amount) * Decimal(per.numerator) / Decimal(per.denominator)).to_integral_value(rounding=mode)) for ln in lines)
        return fl(Fraction(s) * Fraction(78, 100))
    return tax_of(incl, r)


def _general(ctx: Ctx, inp: ShohizeiInput, reg: RuleRegistry, by, ratio: Fraction, annual_sales: int, numer: int, denom: int,
             export: int, nontax: int, sec: int, find):
    """原則課税：付表2-3。"""
    conf = inp.confirmations
    if inp.purchase_calc in ('invoice', 'ledger'):
        if inp.purchase_calc == 'invoice':
            missing = [ln for ln in inp.lines if ln.kind == 'purchase_taxable' and ln.qualified and ln.tax is None]
            if missing:
                find('SZ_PURCHASE_TAX_MISSING', 'critical', '請求書積上げに必要な税額がない仕入があります', f'{len(missing)} 件。', '税額を取り込むか、割戻し計算にしてください。')
        if conf.purchase_invoices_kept is not True:
            find('SZ_PURCHASE_INVOICES', 'warning', '仕入の積上げ計算の要件（適格請求書等の保存）を確認してください', '', '保存の状況を確認し、確認済みにしてください。')
    ctx.put('f23:1:C', numer - export, label='課税売上額（税抜き）', formula='課税売上（税抜）−売上の返還等（税抜）', basis=B['ratio'])
    ctx.put('f23:2:C', export, label='免税売上額', basis=B['ratio'])
    ctx.put('f23:4:C', numer, label='課税資産の譲渡等の対価の額', formula='①＋②＋③', refs=['f23:1:C', 'f23:2:C'], basis=B['ratio'])
    ctx.put('f23:6:C', nontax + sec, label='非課税売上額', formula='非課税売上＋有価証券等の譲渡対価×5%', basis=['消費税法施行令第48条第5項'])
    ctx.put('f23:7:C', denom, label='資産の譲渡等の対価の額', formula='⑤＋⑥', refs=['f23:4:C', 'f23:6:C'], basis=B['ratio'])
    ctx.text('f23:8:C', f'{float(ratio) * 100:.4f}%', label='課税売上割合', formula='④÷⑦（端数処理しない）', basis=B['ratio'], unit='rate')

    # 仕入の明細を（税率・用途・適格かどうか・経過措置の割合）ごとに集計
    unknown_q = [ln for ln in inp.lines if ln.kind == 'purchase_taxable' and ln.qualified is None]
    if unknown_q:
        find('SZ_QUALIFIED_UNKNOWN', 'critical', '仕入先が適格請求書発行事業者か分からない課税仕入れがあります',
             f'{len(unknown_q)} 件（合計 {sum(ln.amount for ln in unknown_q):,} 円）。適格として計算しています。',
             '登録番号を確認し、税区分（控80・控70 など）を付け直してください。')
    # 経過措置の1者あたりの上限（平成28年改正法附則第52条・第53条の読替え。令和6年10月1日以後開始の課税期間から）：
    # 同じ仕入先からの適格請求書以外の課税仕入れ（税込）が課税期間で上限を超えたら、超えた部分は経過措置の対象外（控除0）。
    # 日付順に累計し、上限を超えた明細は超えた額だけ控除割合0の区分に移す。
    cap_rule = reg.for_period('invoice_transitional_cap', inp.start, inp.end)
    cap = cap_rule.values['cap'] if cap_rule else None
    if cap_rule:
        ctx.use_rule(cap_rule)
    per_partner = defaultdict(int)
    over_by: dict[str, int] = defaultdict(int)
    nq_by_ratio: dict[tuple[str, str, Fraction], list[TaxLine]] = defaultdict(list)
    q_by: dict[tuple[str, str], list[TaxLine]] = defaultdict(list)
    for ln in sorted(inp.lines, key=lambda x: x.on):
        if ln.kind != 'purchase_taxable' or ln.rate not in RATES:
            continue
        if ln.qualified is False:
            rv = reg.find('invoice_transitional', ln.on)
            ratio_tr = Fraction(rv.values['ratio']) if rv else Fraction(0)
            if rv:
                ctx.use_rule(rv)
            p = ln.partner or '（取引先なし）'
            if ratio_tr == 0:  # 経過措置の対象外の仕入れは上限の累計に入れない
                nq_by_ratio[(ln.rate, ln.usage, ratio_tr)].append(ln)
                continue
            before = per_partner[p]
            per_partner[p] += ln.amount
            if cap is not None and per_partner[p] > cap:
                excess = min(ln.amount, per_partner[p] - max(before, cap))
                over_by[p] += excess
                # 金額と税額を同じ割合で分ける（税額は上限内の側を切捨て、残りを上限超の側へ）
                tax_in = None if ln.tax is None else int(Fraction(ln.tax) * (ln.amount - excess) / ln.amount)
                tax_ex = None if ln.tax is None else ln.tax - tax_in
                if excess < ln.amount:
                    nq_by_ratio[(ln.rate, ln.usage, ratio_tr)].append(replace(ln, amount=ln.amount - excess, tax=tax_in))
                nq_by_ratio[(ln.rate, ln.usage, Fraction(0))].append(replace(ln, amount=excess, tax=tax_ex))
            else:
                nq_by_ratio[(ln.rate, ln.usage, ratio_tr)].append(ln)
        else:
            q_by[(ln.rate, ln.usage)].append(ln)
    if over_by:
        find('SZ_TRANSITIONAL_CAP', 'warning', '経過措置の1者あたりの上限を超える仕入先があります',
             '、'.join(f'{p}：{per_partner[p]:,} 円（うち上限超 {a:,} 円）' for p, a in over_by.items()) + f'（上限 {cap:,} 円）。超えた部分は控除しないで計算しました。',
             '仕入先ごとの金額を確認してください。')
    if '（取引先なし）' in per_partner and cap is not None:
        find('SZ_TRANSITIONAL_PARTNER_MISSING', 'warning', '取引先のない適格請求書以外の仕入れがあります',
             f'{per_partner["（取引先なし）"]:,} 円。1者あたりの上限の判定ができないため、まとめて1者として扱いました。', '取引先を付けてください。')
    if any(k[2] == 0 for k in nq_by_ratio):
        find('SZ_TRANSITIONAL_NONE', 'info', '経過措置の期間外の免税事業者等からの仕入れがあります', '控除できないものとして計算しました。', '')

    def bucket_tax(r: str, usage_filter) -> tuple[int, int, int]:
        q = [ln for (rr, u), ls in q_by.items() if rr == r and usage_filter(u) for ln in ls]
        qt = _purchase_tax(q, r, inp.purchase_calc, inp.ledger_rounding)
        nt = 0
        nq_incl = 0
        for (rr, u, ratio_tr), ls in nq_by_ratio.items():
            if rr == r and usage_filter(u):
                inc = sum(ln.amount for ln in ls)
                nq_incl += inc if ratio_tr > 0 else 0  # ⑪は経過措置の対象（割合>0）だけ
                nt += fl(Fraction(inc) * NUM[r] / GROSS[r] * ratio_tr)
        ret = tax_of(sum(ln.amount for ln in inp.lines if ln.kind == 'purchase_return' and ln.rate == r and usage_filter(ln.usage)), r)
        return qt, nt, ret, sum(ln.amount for ln in q), nq_incl

    deduct: dict[str, int] = {}
    totals_r: dict[str, int] = {}
    for r in RATES:
        c = COL[r]
        qt, nt, ret, q_incl, nq_incl = bucket_tax(r, lambda u: True)
        ctx.put(f'f23:9:{c}', q_incl, label=f'課税仕入れに係る支払対価の額（税込み）（{COL_LABEL[c]}）', basis=B['purchase'])
        ctx.put(f'f23:10:{c}', qt, label=f'課税仕入れに係る消費税額（{COL_LABEL[c]}）',
                formula={'warimodoshi': f'⑨×{"6.24/108" if r == "8" else "7.8/110"}', 'invoice': 'Σ請求書の税額×78/100',
                         'ledger': 'Σ（支払対価×10/110 又は 8/108 の1円未満端数処理）×78/100'}[inp.purchase_calc], refs=[f'f23:9:{c}'], basis=B['purchase'])
        ctx.put(f'f23:11:{c}', nq_incl, label=f'経過措置の適用を受ける課税仕入れに係る支払対価の額（税込み）（{COL_LABEL[c]}）', basis=B['transitional'])
        ctx.put(f'f23:12:{c}', nt, label=f'経過措置により課税仕入れに係る消費税額とみなされる額（{COL_LABEL[c]}）',
                formula='⑪×7.8/110（6.24/108）×仕入れの日の割合（80%・70%・50%・30%）', refs=[f'f23:11:{c}'], basis=B['transitional'])
        ctx.put(f'f23:16r:{c}', ret, label=f'仕入対価の返還等に係る消費税額（{COL_LABEL[c]}）', basis=B['purchase_return'])
        totals_r[r] = qt + nt - ret
        ctx.put(f'f23:17:{c}', totals_r[r], label=f'課税仕入れ等の税額の合計額（{COL_LABEL[c]}）', formula='⑩＋⑫−仕入対価の返還等',
                refs=[f'f23:10:{c}', f'f23:12:{c}', f'f23:16r:{c}'], basis=B['purchase'])

    full = ratio >= Fraction(95, 100) and annual_sales <= 500_000_000
    if full:
        for r in RATES:
            deduct[r] = totals_r[r]
            ctx.put(f'f23:18:{COL[r]}', totals_r[r], label=f'課税売上高5億円以下かつ課税売上割合95%以上の場合（{COL_LABEL[COL[r]]}）',
                    formula='⑰の全額', refs=[f'f23:17:{COL[r]}'], basis=B['full'])
        return deduct, 'general_full'

    missing_usage = [ln for ln in inp.lines if ln.kind in ('purchase_taxable', 'purchase_return') and ln.usage not in ('taxable', 'nontaxable', 'common')]
    indiv: dict[str, int] = {}
    prop: dict[str, int] = {}
    for r in RATES:
        c = COL[r]
        prop[r] = fl(Fraction(totals_r[r]) * ratio) if totals_r[r] >= 0 else -fl(Fraction(-totals_r[r]) * ratio)
        ctx.put(f'f23:22:{c}', prop[r], label=f'一括比例配分方式による控除対象仕入税額（{COL_LABEL[c]}）', formula='⑰×課税売上割合',
                refs=[f'f23:17:{c}'], basis=B['proportional'])
        if not missing_usage:
            t_qt, t_nt, t_ret, *_ = bucket_tax(r, lambda u: u == 'taxable')
            m_qt, m_nt, m_ret, *_ = bucket_tax(r, lambda u: u == 'common')
            t19, t20 = t_qt + t_nt - t_ret, m_qt + m_nt - m_ret
            ctx.put(f'f23:19:{c}', t19, label=f'個別対応方式：課税売上げにのみ要するもの（{COL_LABEL[c]}）', basis=B['individual'])
            ctx.put(f'f23:20:{c}', t20, label=f'個別対応方式：共通して要するもの（{COL_LABEL[c]}）', basis=B['individual'])
            indiv[r] = t19 + fl(Fraction(t20) * ratio)
            ctx.put(f'f23:21:{c}', indiv[r], label=f'個別対応方式による控除対象仕入税額（{COL_LABEL[c]}）', formula='⑲＋⑳×課税売上割合',
                    refs=[f'f23:19:{c}', f'f23:20:{c}'], basis=B['individual'])
    reason = '課税売上割合が95%未満' if ratio < Fraction(95, 100) else '課税売上高（12か月換算）が5億円超'
    choice = inp.allocation
    if missing_usage and choice != 'proportional':
        find('SZ_USAGE_MISSING', 'critical' if choice == 'individual' else 'warning', '課税仕入れの用途区分がない明細があります',
             f'{reason}のため個別対応方式か一括比例配分方式で計算します。用途区分のない仕入が {len(missing_usage)} 件あり、個別対応方式は計算できません。',
             '用途（課税売上のみ・非課税売上のみ・共通）を付けるか、一括比例配分方式を選んでください。')
        choice = 'proportional'
    if inp.confirmations.proportional_locked:
        if choice == 'individual':
            find('SZ_PROPORTIONAL_LOCKED', 'warning', '一括比例配分方式の2年継続中のため、個別対応方式は選べません',
                 '一括比例配分方式を選んだ課税期間の初日から2年を経過する日までの間に開始する課税期間は、一括比例配分方式を続けます（消費税法第30条第5項）。',
                 '一括比例配分方式で計算しました。継続期間を確認してください。')
        choice = 'proportional'
    if not choice:
        a, b = sum(indiv.values()), sum(prop.values())
        choice = 'individual' if a >= b else 'proportional'
        find('SZ_ALLOCATION_CHOICE', 'warning', '個別対応方式と一括比例配分方式の選択',
             f'{reason}。個別対応方式 {a:,} 円、一括比例配分方式 {b:,} 円 → {"個別対応方式" if choice == "individual" else "一括比例配分方式"}を候補にしました。',
             '一括比例配分方式は2年間継続の制限があります（消費税法第30条第5項）。方式を確定してください。')
    deduct = indiv if choice == 'individual' else prop
    return deduct, f'general_{choice}'


def _simplified(ctx: Ctx, inp: ShohizeiInput, reg: RuleRegistry, by, find) -> dict[str, int]:
    rule = reg.for_period('simplified_deemed_rates', inp.start, inp.end)
    if rule is None:
        find('SZ_RULE_MISSING', 'critical', '簡易課税のルールが未登録です', '', '')
        return {r: 0 for r in RATES}
    ctx.use_rule(rule)
    rates = {k: Fraction(v) for k, v in rule.values['rates'].items()}
    bps = inp.simplified_base_period_sales
    if bps is None:
        find('SZ_SIMPLIFIED_BASE_MISSING', 'critical', '基準期間の課税売上高がありません', '簡易課税は基準期間の課税売上高5,000万円以下が要件です。', '前々事業年度の課税売上高を入力してください。')
    elif bps > rule.values['base_limit']:
        find('SZ_SIMPLIFIED_OVER', 'critical', '簡易課税を適用できません', f'基準期間の課税売上高 {bps:,} 円が5,000万円を超えています。', '原則課税で計算してください。')
    if inp.confirmations.simplified_notice_effective is not True:
        find('SZ_SIMPLIFIED_NOTICE', 'critical' if inp.confirmations.simplified_notice_effective is False else 'warning',
             '簡易課税制度選択届出書を確認してください', '当期から効力があるか（前期末までに提出しているか）。', '届出書の控えを確認し、確認済みにしてください。')
    no_type = [ln for ln in inp.lines if ln.kind in ('sales_taxable', 'sales_return') and ln.business_type not in rates]
    if no_type:
        find('SZ_BUSINESS_TYPE_MISSING', 'critical', '事業区分がない売上があります', f'{len(no_type)} 件。区分しないと最も低いみなし仕入率になります。',
             '売上ごとに第一種〜第六種の事業区分を付けてください（消費税法施行令第57条第4項）。')
    # 事業区分ごとの売上税額（返還等控除後、税率をまたいで合計）
    tax_by_type: dict[str, int] = defaultdict(int)
    for ln in inp.lines:
        if ln.rate not in RATES:
            continue
        t = ln.business_type if ln.business_type in rates else '6'
        if ln.kind == 'sales_taxable':
            tax_by_type[t] += tax_of(ln.amount, ln.rate)
        elif ln.kind == 'sales_return':
            tax_by_type[t] -= tax_of(ln.amount, ln.rate)
    total_t = sum(v for v in tax_by_type.values() if v > 0)
    for t in sorted(rates):
        ctx.put(f'f53:type{t}:C', tax_by_type.get(t, 0), label=f'第{"一二三四五六"[int(t) - 1]}種事業の売上税額', basis=B['simplified'])
    cands: list[tuple[Fraction, str]] = []
    if total_t > 0:
        principle = sum(Fraction(max(v, 0)) * rates[t] for t, v in tax_by_type.items()) / total_t
        cands.append((principle, '原則計算'))
        types = [t for t, v in tax_by_type.items() if v > 0]
        if len(types) >= 2:
            for t in types:
                if Fraction(tax_by_type[t], total_t) >= Fraction(3, 4):
                    cands.append((rates[t], f'特例（第{t}種が75%以上）'))
            for i in types:
                for j in types:
                    if i != j and rates[i] > rates[j] and Fraction(tax_by_type[i] + tax_by_type[j], total_t) >= Fraction(3, 4):
                        eff = (Fraction(tax_by_type[i]) * rates[i] + Fraction(total_t - tax_by_type[i]) * rates[j]) / total_t
                        cands.append((eff, f'特例（第{i}種・第{j}種で75%以上）'))
    eff, how = max(cands, default=(Fraction(0), '売上なし'), key=lambda x: x[0])
    listing = '、'.join(f'{h} {float(e) * 100:.2f}%' for e, h in cands)
    if inp.simplified_choice:
        chosen = [c for c in cands if c[1] == inp.simplified_choice]
        if chosen:
            eff, how = chosen[0]
        else:
            find('SZ_SIMPLIFIED_CHOICE_INVALID', 'critical', '選んだみなし仕入率の計算方法が、この課税期間では使えません',
                 f'選んだもの：{inp.simplified_choice}。使えるもの：{listing}', '使える方法から選び直してください。')
    elif len(cands) > 1:
        # 75%特例を使うかは事業者が選ぶ（消費税法施行令第57条第3項）。システムは最も有利な候補を仮に使い、人の確認を求める
        find('SZ_SIMPLIFIED_CHOICE', 'warning', 'みなし仕入率の計算方法を選んでください（最も有利なものを仮に使っています）',
             listing, '設定 simplified_choice に使う方法の名前を入れるか、このままでよければ確認済みにしてください。')
    ctx.text('f53:rate:C', f'{float(eff) * 100:.4f}%（{how}）', label='適用するみなし仕入率',
             formula='人が選んだ方法' if inp.simplified_choice else '原則計算と75%特例のうち最も有利なもの（仮）', basis=B['simplified'], unit='rate')
    out = {}
    for r in RATES:
        c = COL[r]
        base = ctx.val(f'f13:2:{c}') + ctx.val(f'f13:3:{c}') - ctx.val(f'f13:5-1:{c}')
        out[r] = fl(Fraction(max(base, 0)) * eff)
        ctx.put(f'f53:deduct:{c}', out[r], label=f'簡易課税の控除対象仕入税額（{COL_LABEL[c]}）', formula='（②＋③−⑤）×みなし仕入率', basis=B['simplified'])
    return out


def _niwari(ctx: Ctx, inp: ShohizeiInput, reg: RuleRegistry, find) -> dict[str, int]:
    # 適用期間（令和5年10月1日〜令和8年9月30日）の日を1日でも含む課税期間が対象（平成28年改正法附則第51条の2第1項）
    rule = next((v for v in reg.versions('niwari_special')
                 if v.valid_from <= inp.end and (v.valid_to is None or inp.start <= v.valid_to)), None)
    if rule is None:
        find('SZ_NIWARI_PERIOD', 'critical', '2割特例を適用できない課税期間です',
             f'法人の2割特例は 2026年9月30日の属する課税期間までです（課税期間 {inp.start}〜{inp.end}）。', '原則課税又は簡易課税で計算してください。')
        ratio = Fraction(0)
    else:
        ctx.use_rule(rule)
        ratio = Fraction(rule.values['ratio'])
        if inp.start < date(2023, 10, 1):
            find('SZ_NIWARI_START', 'warning', '課税期間の初日が2023年10月1日より前です', '登録日以後の期間だけが対象になる場合があります。', '登録日を確認してください。')
    a = inp.niwari
    checks = [
        (a.base_period_sales, lambda x: x <= 10_000_000, '基準期間の課税売上高が1,000万円以下'),
        (a.specific_period_sales, lambda x: x <= 10_000_000, '特定期間の課税売上高（又は給与等）が1,000万円以下'),
        (a.taxable_by_registration_only, lambda x: x is True, 'インボイス登録がなければ免税事業者'),
        (a.elected_taxable_notice, lambda x: x is False, '課税事業者選択届出書による課税事業者ではない'),
        (a.new_corp_capital_10m, lambda x: x is False, '資本金1,000万円以上の新設法人・特定新規設立法人ではない'),
        (a.high_value_asset, lambda x: x is False, '調整対象固定資産・高額特定資産の取得等による制限がない'),
        (a.short_period_election, lambda x: x is False, '課税期間の短縮をしていない'),
    ]
    unknown = [label for val, ok, label in checks if val is None]
    ng = [label for val, ok, label in checks if val is not None and not ok(val)]
    if unknown:
        find('SZ_NIWARI_UNKNOWN', 'critical', '2割特例の適用判定の材料が足りません', '不明：' + '、'.join(unknown), '材料をそろえて入力してください。そろうまでは候補の計算です。')
    if ng:
        find('SZ_NIWARI_NG', 'critical', '2割特例の要件を満たしていません', '満たさない：' + '、'.join(ng), '原則課税又は簡易課税で計算してください。')
    out = {}
    for r in RATES:
        c = COL[r]
        base = ctx.val(f'f13:2:{c}') + ctx.val(f'f13:3:{c}') - ctx.val(f'f13:5-1:{c}')
        out[r] = fl(Fraction(max(base, 0)) * ratio)
        ctx.put(f'f6:deduct:{c}', out[r], label=f'特別控除税額（2割特例）（{COL_LABEL[c]}）', formula='（②＋③−⑤）×80%', basis=B['niwari'])
    return out


def _candidates(ctx: Ctx, inp: ShohizeiInput, annual_national: int, annual_local: int, grand: int, find) -> list[dict]:
    """決算整理の仕訳の候補（登録はしない）。"""
    total = annual_national + annual_local
    payable = grand  # 中間納付後の未払（負なら未収）
    cands = []
    if inp.accounting == 'exclusive':
        if inp.book_output_tax is None or inp.book_input_tax is None:
            find('SZ_BOOK_TAX_MISSING', 'warning', '仮受消費税・仮払消費税の残高がありません', '決算整理の候補（精算差額）を作れません。', '試算表の残高を取り込んでください。')
            return cands
        interim_book = inp.book_interim_paid or 0
        diff = inp.book_output_tax - inp.book_input_tax - interim_book - payable
        ctx.put('sz9:settle:diff', diff, label='消費税の精算差額（正＝雑益、負＝雑損）',
                formula='仮受消費税−仮払消費税−仮払の中間納付−（納付税額−還付税額）', source='computed', basis=['法人税法第22条（税抜経理方式の精算差額）'])
        lines = [{'side': 'debit', 'account': '仮受消費税', 'amount': inp.book_output_tax},
                 {'side': 'credit', 'account': '仮払消費税', 'amount': inp.book_input_tax}]
        if interim_book:
            lines.append({'side': 'credit', 'account': '仮払税金', 'amount': interim_book})
        if payable >= 0:
            lines.append({'side': 'credit', 'account': '未払消費税等', 'amount': payable})
        else:
            lines.append({'side': 'debit', 'account': '未収消費税等', 'amount': -payable})
        if diff > 0:
            lines.append({'side': 'credit', 'account': '雑収入', 'amount': diff})
        elif diff < 0:
            lines.append({'side': 'debit', 'account': '雑損失', 'amount': -diff})
        cands.append({'id': 'sz-settle', 'title': '消費税の精算（税抜経理）', 'lines': lines, 'pl_effect': diff,
                      'basis': '税抜経理方式：仮受・仮払消費税を精算し、差額を雑益・雑損とする'})
        if abs(diff) > max(10_000, total // 100):
            find('SZ_SETTLE_DIFF_LARGE', 'warning', '消費税の精算差額が大きいです', f'差額 {diff:,} 円。', '税区分の誤り・仮払消費税の計上漏れがないか確認してください。')
    else:
        if payable != 0:
            cands.append({'id': 'sz-accrue', 'title': '消費税の未払計上（税込経理）', 'pl_effect': -payable,
                          'lines': [{'side': 'debit', 'account': '租税公課', 'amount': payable}, {'side': 'credit', 'account': '未払消費税等', 'amount': payable}]
                          if payable > 0 else
                          [{'side': 'debit', 'account': '未収消費税等', 'amount': -payable}, {'side': 'credit', 'account': '雑収入', 'amount': -payable}],
                          'basis': '税込経理方式：申告書の納付税額を損金経理で未払計上（法人税基本通達9-6-2の考え方）。計上しない場合は翌期の申告時の損金'})
    return cands
