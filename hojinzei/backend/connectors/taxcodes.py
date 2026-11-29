"""税区分の読み替え：freee の税区分名・TKC の消費税区分 → 標準の税区分（taxengine.shohizei.model.KINDS）。

推測で振り分けない：対応表・規則に当たらない区分は None を返し、呼び出し側で重大エラーにする。
"""
from __future__ import annotations

import re
import unicodedata
from typing import Optional

KANJI_NUM = {'一': '1', '二': '2', '三': '3', '四': '4', '五': '5', '六': '6'}

# TKC の消費税コード（数字）は公開資料で確認できないため、初期値は空。実際の出力で確かめて登録する（profile を版で管理）。
TKC_CODE_TABLE: dict[str, dict] = {}


def _norm(s: str) -> str:
    s = unicodedata.normalize('NFKC', s or '').strip()
    return re.sub(r'\s+', '', s)


def parse_tax_code(name: str, table: Optional[dict[str, dict]] = None) -> Optional[dict]:
    """戻り値：{'kind', 'rate', 'qualified', 'usage', 'business_type'}。分からなければ None。"""
    raw = _norm(name)
    if not raw:
        return None
    if table and raw in table:
        return dict(table[raw])
    rate = '8' if re.search(r'8%|8％|軽', raw) else ('10' if re.search(r'10%|10％', raw) else '')
    bt = ''
    m = re.search(r'([一二三四五六1-6])種', raw)
    if m:
        bt = KANJI_NUM.get(m.group(1), m.group(1))
    qualified = True
    m = re.search(r'控(\d{2})', raw)
    if m:
        qualified = False
    out = lambda kind, **kw: {'kind': kind, 'rate': kw.get('rate', rate), 'qualified': kw.get('qualified', qualified),  # noqa: E731
                              'usage': kw.get('usage', ''), 'business_type': kw.get('business_type', bt)}
    if raw in ('対象外', '不課税', '対象外仕入', '対象外売上', '不課税取引'):
        return out('out_of_scope', rate='')
    if raw.startswith(('輸出売上', '免税売上', '輸出免税')):
        return out('sales_export', rate='')
    if raw.startswith(('有価証券', '非資売上')):
        return out('sales_securities', rate='')
    if raw.startswith(('非課売上', '非課税売上')):
        return out('sales_nontaxable', rate='')
    if raw.startswith(('非課仕入', '非課税仕入')):
        return out('purchase_nontaxable', rate='')
    if not rate:
        return None
    if raw.startswith(('課税売上', '課売')) and '返' not in raw:
        return out('sales_taxable')
    if raw.startswith(('課税売返', '課売返', '売上返還')):
        return out('sales_return')
    if raw.startswith(('課税貸倒', '貸倒')) and '回' not in raw:
        return out('bad_debt')
    if raw.startswith(('課税貸回', '貸倒回収')):
        return out('bad_debt_recovered')
    usage = ''
    if raw.startswith(('課対仕入', '共対仕入', '非対仕入', '課税仕入')):
        usage = {'課対': 'taxable', '共対': 'common', '非対': 'nontaxable'}.get(raw[:2], '')
        return out('purchase_taxable', usage=usage)
    if raw.startswith(('課対仕返', '共対仕返', '非対仕返', '仕入返還')):
        usage = {'課対': 'taxable', '共対': 'common', '非対': 'nontaxable'}.get(raw[:2], '')
        return out('purchase_return', usage=usage)
    return None


def to_tax_lines(journal, table: Optional[dict[str, dict]] = None, sales_basis_individual: bool = False):
    """仕訳の行から消費税の明細を作る。戻り値：(lines, unknown_codes{名前: 件数})。

    売上系の区分は貸方、仕入系は借方を正とし、反対側に出た同じ区分（取消・値引の振替など）は金額をマイナスにしない代わりに
    返還等として扱わず、件数を unknown_side に数えて要確認にする。
    """
    from taxengine.shohizei.model import SALES_KINDS, TaxLine
    lines, unknown, wrong_side = [], {}, 0
    for j in journal:
        if not j.tax_code:
            continue
        p = parse_tax_code(j.tax_code, table)
        if p is None:
            unknown[j.tax_code] = unknown.get(j.tax_code, 0) + 1
            continue
        if p['kind'] in ('out_of_scope', 'purchase_nontaxable'):
            continue
        normal = 'credit' if p['kind'] in SALES_KINDS - {'sales_return', 'bad_debt'} else 'debit'
        if p['kind'] in ('sales_return', 'bad_debt'):
            normal = 'debit'
        if p['kind'] == 'purchase_return':
            normal = 'credit'
        amount = j.amount if j.side == normal else -j.amount
        if amount < 0:
            wrong_side += 1
        lines.append(TaxLine(on=j.on, kind=p['kind'], amount=amount, rate=p['rate'], tax=j.tax_amount if j.side == normal else
                             (-j.tax_amount if j.tax_amount is not None else None),
                             usage=p['usage'], business_type=p['business_type'], qualified=p['qualified'], partner=j.partner,
                             source_ref=f'{j.on.isoformat()} #{j.entry_no} {j.account}'))
    return lines, unknown, wrong_side
