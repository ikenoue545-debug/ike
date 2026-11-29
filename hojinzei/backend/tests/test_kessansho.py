"""決算書の組み立てのテスト（架空の試算表）。"""
from __future__ import annotations

from taxengine.kessansho import Adjustment, KessanInput, TBLine, build_statements

T = TBLine


def tb():
    return [
        T('現金', 1_000_000, 5_651_800, 'cash'), T('売掛金', 1_500_000, 2_000_000, 'receivable'),
        T('仮払消費税', 0, 640_000, 'consumption_tax_paid'), T('仮払税金', 0, 228_200, 'suspense_tax'),
        T('建物', 5_000_000, 5_000_000, 'tangible_fixed_asset'), T('減価償却累計額', 800_000, 1_000_000, 'accumulated_depreciation'),
        T('買掛金', 700_000, 1_000_000, 'payable'), T('仮受消費税', 0, 1_070_000, 'consumption_tax_payable'),
        T('長期借入金', 3_000_000, 3_000_000, 'borrowing'),
        T('資本金', 1_000_000, 1_000_000, 'capital'), T('繰越利益剰余金', 2_000_000, 2_000_000, 'retained_earnings'),
        T('売上高', 0, 10_700_000, 'sales'), T('売上原価', 0, 4_000_000, 'cogs'), T('給料手当', 0, 2_000_000, 'salaries'),
        T('減価償却費', 0, 200_000, 'depreciation'), T('支払利息', 0, 50_000, 'interest_expense'),
    ]


ADJ = [
    Adjustment('sz-settle', '消費税の精算', [
        {'side': 'debit', 'account': '仮受消費税', 'amount': 1_070_000}, {'side': 'credit', 'account': '仮払消費税', 'amount': 640_000},
        {'side': 'credit', 'account': '仮払税金', 'amount': 128_200}, {'side': 'credit', 'account': '未払消費税等', 'amount': 321_800},
        {'side': 'debit', 'account': '雑損失', 'amount': 20_000}]),
    Adjustment('tax-accrue', '法人税等の計上', [
        {'side': 'debit', 'account': '法人税、住民税及び事業税', 'amount': 1_000_000}, {'side': 'credit', 'account': '仮払税金', 'amount': 100_000},
        {'side': 'credit', 'account': '未払法人税等', 'amount': 900_000}]),
]


def test_statements_balance_and_figures():
    """整理前：税引前 4,450,000。整理後：雑損失 20,000（営業外費用）→ 税引前 4,430,000、法人税等 1,000,000 → 当期純利益 3,430,000
    資産 11,651,800 ＝ 負債 5,221,800 ＋ 純資産 6,430,000"""
    r = build_statements(KessanInput('架空商事株式会社', '2025-10-01〜2026-09-30', tb(), ADJ, shares_issued=200))
    f = r['figures']
    assert f['pretax_income'] == 4_430_000 and f['net_income'] == 3_430_000
    assert f['assets'] == 11_651_800 and f['liabilities'] == 5_221_800 and f['equity'] == 6_430_000
    assert f['retained_includes_ni'] is False
    assert r['bs']['groups']['fixed_liabilities'] == 3_000_000
    assert r['bs']['groups']['tangible'] == 4_000_000
    pl = dict(r['pl']['lines'])
    assert pl['営業利益'] == 4_500_000 and pl['経常利益'] == 4_430_000
    eq = {e['name']: e for e in r['equity_changes']}
    assert eq['繰越利益剰余金']['closing'] == 5_430_000 and eq['繰越利益剰余金']['net_income'] == 3_430_000
    assert not [x for x in r['findings'] if x['severity'] == 'critical']


def test_unbalanced_and_unclassified():
    lines = tb() + [T('謎の科目', 0, 5_000, '')]
    r = build_statements(KessanInput('架空', 'x', lines))
    codes = {x['code'] for x in r['findings']}
    assert 'KS_UNCLASSIFIED' in codes
    bad = [Adjustment('x', '貸借が合わない', [{'side': 'debit', 'account': '租税公課', 'amount': 1}])]
    r = build_statements(KessanInput('架空', 'x', tb(), bad))
    assert 'KS_ADJ_UNBALANCED' in {x['code'] for x in r['findings']}
    lines = [l for l in tb() if l.name != '現金']
    r = build_statements(KessanInput('架空', 'x', lines))
    assert 'KS_BS_UNBALANCED' in {x['code'] for x in r['findings']}
