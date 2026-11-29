"""決算書の作成（会社法第435条、会社計算規則第59条・第72条〜第98条）。

入力は整理前の試算表（科目ごとの期首・期末の残高、残高はその科目の通常の向きで正）と、採用した決算整理の候補。
出力は表示区分ごとの金額と、検算（貸借の一致・当期純利益の一致）。
"""
from __future__ import annotations

from collections import OrderedDict, defaultdict
from dataclasses import asdict, dataclass, field
from typing import Any, Optional


BS_GROUPS = OrderedDict([
    ('current_assets', ('資産の部', '流動資産')), ('tangible', ('資産の部', '有形固定資産')), ('intangible', ('資産の部', '無形固定資産')),
    ('investments', ('資産の部', '投資その他の資産')), ('deferred', ('資産の部', '繰延資産')),
    ('current_liabilities', ('負債の部', '流動負債')), ('fixed_liabilities', ('負債の部', '固定負債')),
    ('capital', ('純資産の部', '資本金')), ('capital_surplus', ('純資産の部', '資本剰余金')), ('retained', ('純資産の部', '利益剰余金')),
    ('treasury', ('純資産の部', '自己株式')), ('valuation', ('純資産の部', '評価・換算差額等')),
])
PL_GROUPS = OrderedDict([
    ('sales', '売上高'), ('cogs', '売上原価'), ('sga', '販売費及び一般管理費'), ('non_op_income', '営業外収益'), ('non_op_expense', '営業外費用'),
    ('extra_income', '特別利益'), ('extra_loss', '特別損失'), ('income_taxes', '法人税、住民税及び事業税'), ('deferred_taxes', '法人税等調整額'),
])
GROUP_SIDE = {g: ('debit' if BS_GROUPS[g][0] == '資産の部' else 'credit') for g in BS_GROUPS}
GROUP_SIDE.update({'sales': 'credit', 'cogs': 'debit', 'sga': 'debit', 'non_op_income': 'credit', 'non_op_expense': 'debit',
                   'extra_income': 'credit', 'extra_loss': 'debit', 'income_taxes': 'debit', 'deferred_taxes': 'debit'})
GROUP_SIDE['treasury'] = 'debit'

# 標準科目表の分類（app/services/accounts_master.CATEGORIES）→ 表示区分
CATEGORY_GROUP = {
    'cash': 'current_assets', 'receivable': 'current_assets', 'inventory': 'current_assets', 'prepaid': 'current_assets',
    'suspense_payment': 'current_assets', 'suspense_tax': 'current_assets', 'refund_receivable': 'current_assets',
    'consumption_tax_paid': 'current_assets', 'other_current_asset': 'current_assets', 'allowance_bad_debt': 'current_assets',
    'tangible_fixed_asset': 'tangible', 'accumulated_depreciation': 'tangible', 'intangible_asset': 'intangible', 'investment': 'investments',
    'deferred_asset': 'deferred',
    'payable': 'current_liabilities', 'accrued_expense': 'current_liabilities', 'income_taxes_payable': 'current_liabilities',
    'consumption_tax_payable': 'current_liabilities', 'withholding_payable': 'current_liabilities', 'borrowing': 'current_liabilities',
    'officer_borrowing': 'fixed_liabilities', 'other_liability': 'current_liabilities',
    'capital': 'capital', 'capital_reserve': 'capital_surplus', 'other_capital_surplus': 'capital_surplus', 'legal_reserve': 'retained',
    'voluntary_reserve': 'retained', 'retained_earnings': 'retained', 'treasury_stock': 'treasury',
    'sales': 'sales', 'interest_income': 'non_op_income', 'dividend_income': 'non_op_income', 'misc_income': 'non_op_income',
    'gain_on_sale': 'extra_income', 'other_revenue': 'non_op_income', 'cogs': 'cogs', 'officer_compensation': 'sga', 'officer_bonus': 'sga',
    'salaries': 'sga', 'entertainment': 'sga', 'meeting': 'sga', 'donations': 'sga', 'taxes_and_dues': 'sga', 'depreciation': 'sga',
    'bad_debt': 'sga', 'interest_expense': 'non_op_expense', 'penalties': 'sga', 'loss_on_sale': 'extra_loss',
    'corporate_taxes': 'income_taxes', 'deferred_taxes': 'deferred_taxes', 'other_expense': 'sga',
}
# 科目の通常の向きと逆の残高になる評価勘定（表示区分の中で控除）
CONTRA = {'accumulated_depreciation', 'allowance_bad_debt'}
CONTRA_NAMES = ('減価償却累計額', '貸倒引当金', '売上値引', '売上戻り', '仕入値引', '仕入戻し')
# 決算整理の候補で使う科目（試算表にまだない場合の分類）
ADJ_ACCOUNT_CATEGORY = {
    '未払消費税等': 'consumption_tax_payable', '未収消費税等': 'other_current_asset', '雑収入': 'misc_income', '雑損失': 'other_expense',
    '租税公課': 'taxes_and_dues', '法人税、住民税及び事業税': 'corporate_taxes', '法人税等': 'corporate_taxes', '未払法人税等': 'income_taxes_payable',
    '仮払税金（中間納付消費税）': 'suspense_tax', '仮払税金': 'suspense_tax', '未収還付法人税等': 'refund_receivable',
}
NON_OP_EXPENSE_NAMES = ('雑損失', '雑損', '支払利息', '手形売却損', '為替差損')
NON_OP_INCOME_NAMES = ('雑収入', '雑益', '受取利息', '受取配当金', '為替差益')


@dataclass
class TBLine:
    name: str
    opening: int  # 期首残高（通常の向きで正。PL 科目は 0）
    closing: int  # 期末残高（整理前）
    category: str = ''  # 標準科目表の分類（accounts_master）
    group: str = ''  # 表示区分（会計ソフトの区分から分かる場合。BS_GROUPS / PL_GROUPS のキー）
    side: str = ''  # debit | credit（空なら区分から）


@dataclass
class Adjustment:
    """採用した決算整理の仕訳（候補のうち人が採用したもの）。"""
    id: str
    title: str
    lines: list[dict]  # {'side': 'debit'|'credit', 'account': 科目名, 'amount': int}


@dataclass
class KessanInput:
    company_name: str
    period_label: str
    lines: list[TBLine]
    adjustments: list[Adjustment] = field(default_factory=list)
    dividends: int = 0  # 当期に効力が生じた剰余金の配当
    legal_reserve_from_dividends: int = 0  # 配当に伴う利益準備金の積立て
    shares_issued: Optional[int] = None  # 発行済株式の総数（注記）
    policies: dict[str, str] = field(default_factory=dict)  # 会計方針（inventory, depreciation, allowance, consumption_tax など）
    retained_includes_ni: Optional[bool] = None  # 試算表の繰越利益剰余金に当期純損益を含むか（None＝自動判定）


def _group_of(line: TBLine) -> str:
    if line.group:
        return line.group
    g = CATEGORY_GROUP.get(line.category, '')
    if g == 'current_liabilities' and line.category == 'borrowing' and '長期' in line.name and '1年以内' not in line.name:
        return 'fixed_liabilities'
    if g == 'sga' and any(k in line.name for k in NON_OP_EXPENSE_NAMES):
        return 'non_op_expense'
    if g == 'investments' and line.name in ('長期前払費用',):
        return 'investments'
    return g


def _side(line: TBLine, group: str) -> str:
    if line.side:
        return line.side
    s = GROUP_SIDE.get(group, 'debit')
    if line.category in CONTRA or any(k in line.name for k in CONTRA_NAMES):
        return 'credit' if s == 'debit' else 'debit'
    return s


def build_statements(inp: KessanInput) -> dict[str, Any]:
    findings: list[dict] = []

    def find(code, sev, title, msg, action):
        findings.append({'code': code, 'severity': sev, 'category': '決算書', 'title': title, 'message': msg, 'action': action,
                         'targets': [{'type': 'page', 'page': 'kessansho'}]})

    # 1 整理後の残高（科目ごと、その科目の通常の向きで正）
    acc: dict[str, dict] = OrderedDict()
    for ln in inp.lines:
        g = _group_of(ln)
        if not g:
            find('KS_UNCLASSIFIED', 'critical', f'表示区分が分からない科目があります：{ln.name}', '貸借対照表・損益計算書のどこに出すか決められません。',
                 '科目の分類を設定してください。')
            continue
        acc[ln.name] = {'name': ln.name, 'group': g, 'side': _side(ln, g), 'opening': ln.opening, 'before': ln.closing, 'closing': ln.closing,
                        'category': ln.category}
    for adj in inp.adjustments:
        dr = sum(l['amount'] for l in adj.lines if l['side'] == 'debit')
        cr = sum(l['amount'] for l in adj.lines if l['side'] == 'credit')
        if dr != cr:
            find('KS_ADJ_UNBALANCED', 'critical', f'決算整理の仕訳の貸借が合いません：{adj.title}', f'借方 {dr:,}、貸方 {cr:,}。', '仕訳を確認してください。')
            continue
        for l in adj.lines:
            a = acc.get(l['account'])
            if a is None:
                cat = l.get('category') or ADJ_ACCOUNT_CATEGORY.get(l['account'], '')
                g = _group_of(TBLine(l['account'], 0, 0, cat)) if cat else ''
                if not g:
                    find('KS_ADJ_ACCOUNT', 'critical', f'決算整理の科目の区分が分かりません：{l["account"]}', '', '科目の分類を設定してください。')
                    continue
                a = acc[l['account']] = {'name': l['account'], 'group': g, 'side': GROUP_SIDE[g], 'opening': 0, 'before': 0, 'closing': 0, 'category': cat}
            a['closing'] += l['amount'] if l['side'] == a['side'] else -l['amount']

    def total(group: str, key: str = 'closing') -> int:
        s = 0
        for a in acc.values():
            if a['group'] == group:
                normal = GROUP_SIDE[group]
                s += a[key] if a['side'] == normal else -a[key]
        return s

    # 2 損益計算書（会社計算規則第88条〜第94条）
    pl = {g: total(g) for g in PL_GROUPS}
    gross = pl['sales'] - pl['cogs']
    operating = gross - pl['sga']
    ordinary = operating + pl['non_op_income'] - pl['non_op_expense']
    pretax = ordinary + pl['extra_income'] - pl['extra_loss']
    net = pretax - pl['income_taxes'] - pl['deferred_taxes']
    pl_view = {'lines': [
        ('売上高', pl['sales']), ('売上原価', pl['cogs']), ('売上総利益', gross), ('販売費及び一般管理費', pl['sga']), ('営業利益', operating),
        ('営業外収益', pl['non_op_income']), ('営業外費用', pl['non_op_expense']), ('経常利益', ordinary), ('特別利益', pl['extra_income']),
        ('特別損失', pl['extra_loss']), ('税引前当期純利益', pretax), ('法人税、住民税及び事業税', pl['income_taxes']),
        ('法人税等調整額', pl['deferred_taxes']), ('当期純利益', net)],
        'detail': {g: [{'name': a['name'], 'amount': a['closing'] if a['side'] == GROUP_SIDE[g] else -a['closing']}
                       for a in acc.values() if a['group'] == g and a['closing']] for g in PL_GROUPS}}

    # 3 貸借対照表（会社計算規則第72条〜第86条）
    bs = {g: total(g) for g in BS_GROUPS}
    assets = sum(bs[g] for g in ('current_assets', 'tangible', 'intangible', 'investments', 'deferred'))
    liabilities = bs['current_liabilities'] + bs['fixed_liabilities']
    equity_before = bs['capital'] + bs['capital_surplus'] + bs['retained'] - bs['treasury'] + bs['valuation']
    includes = inp.retained_includes_ni
    if includes is None:
        if assets == liabilities + equity_before:
            includes = True
        elif assets == liabilities + equity_before + net:
            includes = False
    add_ni = 0 if includes else net
    equity = equity_before + add_ni
    retained_closing = bs['retained'] + add_ni
    if includes is None or assets != liabilities + equity:
        find('KS_BS_UNBALANCED', 'critical', '貸借対照表の貸借が一致しません',
             f'資産 {assets:,}、負債 {liabilities:,}、純資産 {equity:,}（当期純利益 {net:,} を{"含む" if add_ni else "含めない"}）。',
             '試算表の取込（科目の漏れ・区分）と決算整理の仕訳を確認してください。')

    def bs_detail(g):
        return [{'name': a['name'], 'amount': a['closing'] if a['side'] == GROUP_SIDE[g] else -a['closing']}
                for a in acc.values() if a['group'] == g and a['closing']]
    bs_view = {'assets': assets, 'liabilities': liabilities, 'equity': equity, 'groups': {g: bs[g] for g in BS_GROUPS},
               'retained_closing': retained_closing, 'detail': {g: bs_detail(g) for g in BS_GROUPS}}
    if add_ni:
        bs_view['detail']['retained'].append({'name': '（うち当期純利益）', 'amount': net})

    # 4 株主資本等変動計算書（会社計算規則第96条）
    eq_rows = []
    for g in ('capital', 'capital_surplus', 'retained', 'treasury'):
        for a in acc.values():
            if a['group'] != g:
                continue
            sign = 1 if a['side'] == GROUP_SIDE[g] else -1
            opening, closing = sign * a['opening'], sign * a['closing']
            ni = net if (a['category'] == 'retained_earnings' or a['name'] == '繰越利益剰余金') else 0
            if ni and add_ni:
                closing += net
            div = -(inp.dividends + inp.legal_reserve_from_dividends) if ni else (inp.legal_reserve_from_dividends if a['category'] == 'legal_reserve' else 0)
            other = closing - opening - ni - div
            eq_rows.append({'name': a['name'], 'opening': opening, 'dividends': div, 'net_income': ni, 'other': other, 'closing': closing})
            if other:
                find('KS_EQUITY_OTHER', 'warning', f'純資産の科目に配当・当期純利益以外の動きがあります：{a["name"]}', f'{other:,} 円。',
                     '増資・自己株式の取得・積立金の積立て・取崩しなど、動きの内容を株主資本等変動計算書に記載してください。')
    if not any(r['net_income'] for r in eq_rows):
        find('KS_NO_RETAINED', 'warning', '繰越利益剰余金の科目が見つかりません', '当期純利益を株主資本等変動計算書に載せられません。', '科目の分類を確認してください。')

    # 5 個別注記表の下書き（会社計算規則第98条：会計監査人設置会社以外の公開会社でない株式会社の注記）
    pol = inp.policies
    notes = [
        {'title': '重要な会計方針に係る事項に関する注記', 'items': [
            ('棚卸資産の評価基準及び評価方法', pol.get('inventory') or '［要入力］例：最終仕入原価法による原価法'),
            ('固定資産の減価償却の方法', pol.get('depreciation') or '［要入力］例：有形固定資産は定率法（平成28年4月1日以後取得の建物附属設備・構築物は定額法）、無形固定資産は定額法'),
            ('引当金の計上基準', pol.get('allowance') or '［要入力］例：貸倒引当金は法人税法の規定による法定繰入率により計上'),
            ('消費税等の会計処理', pol.get('consumption_tax') or '［要入力］例：税抜方式'),
        ]},
        {'title': '株主資本等変動計算書に関する注記', 'items': [
            ('当事業年度の末日における発行済株式の数', f'{inp.shares_issued:,} 株' if inp.shares_issued else '［要入力］'),
            ('剰余金の配当', f'{inp.dividends:,} 円' if inp.dividends else 'なし'),
        ]},
    ]
    if any('［要入力］' in v for n in notes for _, v in n['items']):
        find('KS_NOTES_INPUT', 'warning', '個別注記表に入力が必要な項目があります', '会計方針・発行済株式数など。', '会社の実際の方針を入力してください。')

    sga_detail = pl_view['detail']['sga']
    return {'company': inp.company_name, 'period': inp.period_label, 'pl': pl_view, 'bs': bs_view,
            'equity_changes': eq_rows, 'notes': notes, 'sga_detail': sga_detail,
            'figures': {'net_income': net, 'pretax_income': pretax, 'income_taxes': pl['income_taxes'], 'assets': assets,
                        'liabilities': liabilities, 'equity': equity, 'retained_closing': retained_closing,
                        'retained_includes_ni': includes},
            'accounts': list(acc.values()), 'findings': findings,
            'basis': ['会社法第435条第2項', '会社計算規則第59条', '会社計算規則第72条〜第86条（貸借対照表）', '会社計算規則第87条〜第95条（損益計算書）',
                      '会社計算規則第96条（株主資本等変動計算書）', '会社計算規則第97条・第98条（個別注記表）']}
