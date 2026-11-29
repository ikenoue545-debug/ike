"""全自動の流れの架空データ（株式会社あおば商会（架空））を、freee CSV・TKC CSV・freee API の応答の3通りで作る。

数字はすべて架空。同じ帳簿から作るので、どの取込でも同じ結果になることをテストで確かめる。
  python3 samples/autopilot/generate.py
"""
from __future__ import annotations

import csv
import io
import json
from collections import OrderedDict, defaultdict
from pathlib import Path

OUT = Path(__file__).resolve().parent / 'aoba'
CO = '株式会社あおば商会（架空）'
START, END = '2025-10-01', '2026-09-30'

# 期首残高（通常の向きで正）
OPENING = OrderedDict([
    ('普通預金', 6_000_000), ('売掛金', 1_100_000), ('仮払消費税', 0), ('仮払税金', 0), ('建物', 4_000_000), ('減価償却累計額', 800_000),
    ('買掛金', 550_000), ('仮受消費税', 0), ('未払消費税等', 400_000), ('未払法人税等', 600_000), ('長期借入金', 3_000_000),
    ('資本金', 3_000_000), ('繰越利益剰余金', 2_750_000),
])
BS_HEAD = {  # 科目 → (部, 区分)
    '普通預金': ('資産の部', '流動資産'), '売掛金': ('資産の部', '流動資産'), '仮払消費税': ('資産の部', '流動資産'), '仮払税金': ('資産の部', '流動資産'),
    '建物': ('資産の部', '有形固定資産'), '減価償却累計額': ('資産の部', '有形固定資産'),
    '買掛金': ('負債の部', '流動負債'), '仮受消費税': ('負債の部', '流動負債'), '未払消費税等': ('負債の部', '流動負債'), '未払法人税等': ('負債の部', '流動負債'),
    '長期借入金': ('負債の部', '固定負債'), '資本金': ('純資産の部', '資本金'), '繰越利益剰余金': ('純資産の部', '利益剰余金'),
}
PL_HEAD = OrderedDict([('売上高', '売上高'), ('仕入高', '売上原価'), ('給料手当', '販売管理費'), ('法定福利費', '販売管理費'), ('地代家賃', '販売管理費'),
                       ('外注費', '販売管理費'), ('消耗品費', '販売管理費'), ('減価償却費', '販売管理費'), ('支払利息', '営業外費用')])
DEBIT_NORMAL = {'普通預金', '売掛金', '仮払消費税', '仮払税金', '建物', '仕入高', '給料手当', '法定福利費', '地代家賃', '外注費', '消耗品費', '減価償却費', '支払利息'}


def entries():
    """(日付, 借方科目, 借方税区分, 貸方科目, 貸方税区分, 税込金額, 税額, 取引先, 摘要)"""
    e = []
    for m in range(12):
        y, mo = (2025, 10 + m) if m < 3 else (2026, m - 2)
        d = f'{y}/{mo:02d}/25'
        e.append((d, '売掛金', '', '売上高', '課税売上10%', 1_650_000, 150_000, '架空商事株式会社', f'{mo}月分 売上'))
        e.append((d, '普通預金', '', '売掛金', '', 1_650_000, 0, '架空商事株式会社', '売掛金の回収'))
        e.append((d, '給料手当', '対象外', '普通預金', '', 400_000, 0, '', f'{mo}月分 給与'))
        e.append((d, '地代家賃', '課対仕入10%', '普通預金', '', 110_000, 10_000, '架空不動産株式会社', '事務所家賃'))
    e += [
        ('2025/11/10', '普通預金', '', '売上高', '課税売上8%（軽）', 1_080_000, 80_000, '架空食品株式会社', '食品の販売'),
        ('2025/12/05', '売上高', '課税売返10%', '売掛金', '', 110_000, 10_000, '架空商事株式会社', '返品'),
        ('2026/01/20', '仕入高', '課対仕入10%', '買掛金', '', 5_500_000, 500_000, '架空物産株式会社', '商品の仕入'),
        ('2026/02/20', '買掛金', '', '普通預金', '', 5_500_000, 0, '架空物産株式会社', '買掛金の支払'),
        ('2026/03/15', '外注費', '課対仕入（控80）10%', '普通預金', '', 1_100_000, 80_000, '架空工房（免税事業者）', 'デザインの外注'),
        ('2026/04/10', '仕入高', '課対仕入8%（軽）', '普通預金', '', 540_000, 40_000, '架空青果', '食品の仕入'),
        ('2026/05/10', '消耗品費', '課対仕入10%', '普通預金', '', 330_000, 30_000, '架空文具', '事務用品'),
        ('2026/03/31', '法定福利費', '非課仕入', '普通預金', '', 700_000, 0, '', '社会保険料（会社負担）'),
        ('2026/09/30', '支払利息', '非課仕入', '普通預金', '', 50_000, 0, '架空銀行', '借入金の利息'),
        ('2026/09/30', '減価償却費', '対象外', '減価償却累計額', '', 200_000, 0, '', '建物の減価償却'),
        ('2025/11/28', '未払法人税等', '', '普通預金', '', 600_000, 0, '', '前期分の法人税等の納付'),
        ('2025/11/28', '未払消費税等', '', '普通預金', '', 400_000, 0, '', '前期分の消費税等の納付'),
        ('2026/05/29', '仮払税金', '', '普通預金', '', 293_100, 0, '', '中間申告（法人税150,000・地方法人税15,400・住民税45,500・事業税60,000・特別法人事業税22,200）'),
        ('2026/05/29', '仮払税金', '', '普通預金', '', 128_200, 0, '', '中間申告（消費税100,000・地方消費税28,200）'),
    ]
    return sorted(e, key=lambda x: x[0])


def split(entry):
    """税抜経理：税額を仮受・仮払消費税に分けた借方・貸方の行。"""
    d, dr, drt, cr, crt, amt, tax, partner, memo = entry
    lines = []
    if tax and drt:  # 借方に税区分（仕入・売上返還）
        lines += [(dr, 'debit', amt - tax), ('仮払消費税' if not drt.startswith('課税売返') else '仮受消費税', 'debit', tax), (cr, 'credit', amt)]
    elif tax and crt:
        lines += [(dr, 'debit', amt), (cr, 'credit', amt - tax), ('仮受消費税', 'credit', tax)]
    else:
        lines += [(dr, 'debit', amt), (cr, 'credit', amt)]
    return lines


def tb():
    mv = defaultdict(lambda: [0, 0])
    for e in entries():
        for acct, side, a in split(e):
            mv[acct][0 if side == 'debit' else 1] += a
    rows = []
    for name in list(OPENING) + list(PL_HEAD):
        o = OPENING.get(name, 0)
        dr, cr = mv[name]
        if name in DEBIT_NORMAL:
            c = o + dr - cr
        else:
            c = o + cr - dr
        rows.append((name, o, dr, cr, c))
    return rows


def _csv(rows, enc='utf-8-sig'):
    buf = io.StringIO()
    w = csv.writer(buf, quoting=csv.QUOTE_ALL, lineterminator='\r\n')
    for r in rows:
        w.writerow(r)
    return buf.getvalue().encode(enc)


def freee_tb_csv(kind):
    t = {r[0]: r for r in tb()}
    rows = [[f'試算表（{"貸借対照表" if kind == "bs" else "損益計算書"}）_{CO}（期間：2025年10月〜2026年09月、表示単位：円）'],
            ['勘定科目', '期首残高', '借方金額', '貸方金額', '期末残高', '構成比']]
    if kind == 'bs':
        cur = (None, None)
        for name in OPENING:
            part, sec = BS_HEAD[name]
            if cur[0] != part:
                rows.append([part, '', '', '', '', ''])
            if cur[1] != sec:
                rows.append([sec, '', '', '', '', ''])
            cur = (part, sec)
            _, o, dr, cr, c = t[name]
            rows.append([name, o, dr, cr, c, ''])
    else:
        cur = None
        for name, sec in PL_HEAD.items():
            if cur != sec:
                rows.append([sec, '', '', '', '', ''])
                cur = sec
            _, o, dr, cr, c = t[name]
            rows.append([name, 0, dr, cr, c, ''])
    return _csv(rows)


def freee_journal_csv():
    rows = [['取引日', '伝票番号', '借方勘定科目', '借方金額', '借方税区分', '借方税金額', '借方取引先', '貸方勘定科目', '貸方金額', '貸方税区分', '貸方税金額', '貸方取引先', '摘要']]
    for i, (d, dr, drt, cr, crt, amt, tax, partner, memo) in enumerate(entries(), start=1):
        rows.append([d, i, dr, amt, drt, tax if drt and tax else '', partner, cr, amt, crt, tax if crt and tax else '', partner, memo])
    return _csv(rows)


def tkc_files():
    t = tb()
    tbrows = [['科目コード', '科目名称', '前期繰越', '借方発生', '貸方発生', '当期残高']]
    for i, (name, o, dr, cr, c) in enumerate(t, start=1):
        tbrows.append([f'{i:04d}', name, o, dr, cr, c])
    jrows = [['伝票日付', '伝票番号', '借方科目名称', '借方金額', '借方消費税区分', '借方消費税額', '貸方科目名称', '貸方金額', '貸方消費税区分', '貸方消費税額', '摘要']]
    for i, (d, dr, drt, cr, crt, amt, tax, partner, memo) in enumerate(entries(), start=1):
        jrows.append([d.replace('/', ''), i, dr, amt, drt, tax if drt and tax else '', cr, amt, crt, tax if crt and tax else '', f'{partner} {memo}'.strip()])
    return _csv(tbrows, 'cp932'), _csv(jrows, 'cp932')


def freee_api():
    t = tb()
    bal = lambda rows, heads: [{'account_item_id': i, 'account_item_name': n, 'account_category_name': heads(n), 'hierarchy_level': 3,  # noqa: E731
                                'opening_balance': o, 'debit_amount': dr, 'credit_amount': cr, 'closing_balance': c, 'total_line': False}
                               for i, (n, o, dr, cr, c) in enumerate(rows, start=1)]
    bs_rows = [r for r in t if r[0] in OPENING]
    pl_rows = [r for r in t if r[0] in PL_HEAD]
    cat = {'普通預金': '現金・預金', '売掛金': '売上債権', '仮払消費税': '他流動資産', '仮払税金': '他流動資産', '建物': '有形固定資産', '減価償却累計額': '有形固定資産',
           '買掛金': '仕入債務', '仮受消費税': 'その他流動負債', '未払消費税等': 'その他流動負債', '未払法人税等': 'その他流動負債', '長期借入金': '固定負債',
           '資本金': '資本金', '繰越利益剰余金': '利益剰余金'}
    return {
        'company': {'company': {'id': 999001, 'name': f'開発用テスト事業所 {CO}', 'display_name': f'開発用テスト事業所 {CO}',
                                'fiscal_years': [{'id': 1, 'start_date': START, 'end_date': END, 'tax_method': 0, 'tax_account_method': 1, 'tax_fraction': 0,
                                                  'sales_tax_business_code': None, 'is_closed': False}]}},
        'trial_bs': {'trial_bs': {'company_id': 999001, 'start_date': START, 'end_date': END,
                                  'balances': [{'account_category_name': '資産', 'total_line': True, 'hierarchy_level': 1, 'opening_balance': 0, 'debit_amount': 0,
                                                'credit_amount': 0, 'closing_balance': 0}] + bal(bs_rows, lambda n: cat[n])}, 'up_to_date': True},
        'trial_pl': {'trial_pl': {'company_id': 999001, 'start_date': START, 'end_date': END, 'balances': bal(pl_rows, lambda n: PL_HEAD[n])}, 'up_to_date': True},
        'journals': {'journals': {'id': 77, 'status_url': 'https://api.freee.co.jp/api/1/journals/reports/77/status', 'company_id': 999001}},
        'journals_status': {'journals': {'id': 77, 'status': 'uploaded', 'download_url': 'https://api.freee.co.jp/api/1/journals/reports/77/download'}},
    }


SETTINGS = {
    'capital': 3_000_000, 'capital_amount': 3_000_000, 'employees': 3, 'shares_issued': 60, 'dividends': 0,
    'profile': {'large_corp_subsidiary': False, 'tekiyo_jogai': False},
    'consumption': {'method': 'general', 'accounting': 'exclusive', 'sales_calc': 'warimodoshi', 'purchase_calc': 'warimodoshi',
                    'interim_national': 100_000, 'interim_local': 28_200, 'interim_in_suspense': True},
    'interim': {'corporate': 150_000, 'local_corporate': 15_400, 'pref': 11_500, 'muni': 34_000, 'enterprise': 60_000, 'special': 22_200},
    'prior': {'provision_open': 600_000, 'national': 330_000, 'pref': 25_000, 'muni': 70_000, 'enterprise': 175_000,
              'prior_retained_total': 2_925_000, 'retained_items': [], 'losses': [], 'losses_confirmed': True},
    'local_rates': {'prefecture': '架空県', 'municipality': '架空市', 'confirmed': True, 'source': '架空市・架空県の税率表（標準税率。架空）', 'confirmed_by': '（架空）'},
    'policies': {'inventory': '最終仕入原価法による原価法', 'depreciation': '定額法（建物）', 'allowance': '計上していない', 'consumption_tax': '税抜方式'},
}


def main():
    (OUT / 'freee').mkdir(parents=True, exist_ok=True)
    (OUT / 'tkc').mkdir(parents=True, exist_ok=True)
    (OUT / 'freee_api').mkdir(parents=True, exist_ok=True)
    (OUT / 'freee' / '試算表_貸借対照表_2026-09.csv').write_bytes(freee_tb_csv('bs'))
    (OUT / 'freee' / '試算表_損益計算書_2026-09.csv').write_bytes(freee_tb_csv('pl'))
    (OUT / 'freee' / '仕訳帳_2025-10_2026-09.csv').write_bytes(freee_journal_csv())
    t1, t2 = tkc_files()
    (OUT / 'tkc' / '残高試算表_2026-09_sjis.csv').write_bytes(t1)
    (OUT / 'tkc' / '仕訳_2025-10_2026-09_sjis.csv').write_bytes(t2)
    for k, v in freee_api().items():
        (OUT / 'freee_api' / f'{k}.json').write_text(json.dumps(v, ensure_ascii=False, indent=1), encoding='utf-8')
    (OUT / 'freee_api' / 'journals_download.csv').write_bytes(freee_journal_csv())
    (OUT / 'settings.json').write_text(json.dumps(SETTINGS, ensure_ascii=False, indent=1), encoding='utf-8')
    print('wrote', OUT)


if __name__ == '__main__':
    main()
