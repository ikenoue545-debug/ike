"""CSV 取込の共通部分（freee・TKC）。既存の取込（app/services/importer.py）の読み取りを使い、標準形に揃える。"""
from __future__ import annotations

import hashlib
import unicodedata
from datetime import date, datetime, timezone
from typing import Optional

from app.services import importer
from app.services.accounts_master import normalize

from .standard import JLine, TBRow, reject_mynumber_columns

HEADING_GROUP = {
    '流動資産': 'current_assets', '有形固定資産': 'tangible', '無形固定資産': 'intangible', '投資その他の資産': 'investments',
    '繰延資産': 'deferred', '流動負債': 'current_liabilities', '固定負債': 'fixed_liabilities', '資本金': 'capital',
    '資本剰余金': 'capital_surplus', '利益剰余金': 'retained', '自己株式': 'treasury', '評価換算差額等': 'valuation',
    '売上高': 'sales', '売上原価': 'cogs', '販売管理費': 'sga', '販売費及び一般管理費': 'sga', '営業外収益': 'non_op_income',
    '営業外費用': 'non_op_expense', '特別利益': 'extra_income', '特別損失': 'extra_loss', '法人税等': 'income_taxes',
    '法人税住民税及び事業税': 'income_taxes', '法人税等調整額': 'deferred_taxes',
}


def heading_group(h: Optional[str]) -> str:
    if not h:
        return ''
    n = normalize(h).replace('の部', '')
    for k, g in HEADING_GROUP.items():
        if n.startswith(normalize(k)):
            return g
    return ''


def file_meta(name: str, raw: bytes, rows: int) -> dict:
    return {'name': name, 'sha256': hashlib.sha256(raw).hexdigest(), 'rows': rows}


def read_tb(name: str, raw: bytes, aliases: Optional[dict[str, list[str]]] = None) -> tuple[list[TBRow], dict]:
    rows, info = importer.read_table(name, raw)
    fields = importer.FIELDS['trial_balance']
    if aliases:
        fields = {k: {**d, 'aliases': list(aliases.get(k, [])) + d['aliases']} for k, d in fields.items()}
        importer.FIELDS['trial_balance'], saved = fields, importer.FIELDS['trial_balance']
    try:
        det = importer.detect('trial_balance', rows)
    finally:
        if aliases:
            importer.FIELDS['trial_balance'] = saved
    if det['missing_required']:
        raise importer.ImportErrorJa(f'{name}：必要な列がありません（{"・".join(det["missing_required"])}）')
    reject_mynumber_columns(det['header'], rows[det['header_row'] + 1:det['header_row'] + 50], name)
    parsed = importer.parse_trial_balance(rows, det['header_row'], det['mapping'])
    out = []
    for a in parsed['accounts']:
        out.append(TBRow(name=a['name'], opening=a['opening'] or 0, debit=a['debit'] or 0, credit=a['credit'] or 0,
                         closing=a['closing'] or 0, code=a['code'] or '', heading=a['heading'] or '', group_hint=heading_group(a['heading'])))
    return out, {**file_meta(name, raw, len(out)), 'errors': parsed['errors'], 'skipped': len(parsed['skipped'])}


def read_journal(name: str, raw: bytes, aliases: Optional[dict[str, list[str]]] = None,
                 tax_amount_aliases: tuple[str, ...] = ('借方税金額', '借方消費税額', '借方税額')) -> tuple[list[JLine], dict]:
    rows, info = importer.read_table(name, raw)
    det = importer.detect('journal', rows)
    if aliases:
        header = [importer._norm_header(c) for c in rows[det['header_row']]]
        for f, al in aliases.items():
            for a in al:
                n = importer._norm_header(a)
                if n in header:
                    det['mapping'][f] = header.index(n)
                    break
    if [f for f, d in importer.FIELDS['journal'].items() if d['required'] and f not in det['mapping']]:
        raise importer.ImportErrorJa(f'{name}：仕訳帳の必要な列がありません')
    reject_mynumber_columns(rows[det['header_row']], rows[det['header_row'] + 1:det['header_row'] + 50], name)
    parsed = importer.parse_journal(rows, det['header_row'], det['mapping'])
    header = [importer._norm_header(c) for c in rows[det['header_row']]]
    tax_cols = {}
    for side, names in (('debit', tax_amount_aliases), ('credit', tuple(a.replace('借方', '貸方') for a in tax_amount_aliases))):
        for a in names:
            n = importer._norm_header(a)
            if n in header:
                tax_cols[side] = header.index(n)
                break
    out = []
    for ln in parsed['lines']:
        tax_amt = None
        j = tax_cols.get(ln['side'])
        if j is not None:
            r = rows[ln['row'] - 1]
            tax_amt = importer.parse_amount(r[j]) if j < len(r) else None
        out.append(JLine(on=ln['entry_date'], entry_no=str(ln['entry_no'] or ''), side=ln['side'], account=ln['account_name'],
                         amount=ln['amount'], tax_code=ln['tax_category'] or '', tax_amount=tax_amt, partner=ln['partner'] or '',
                         memo=ln['memo'] or '', counter_account=ln['counter_account'] or ''))
    return out, {**file_meta(name, raw, len(out)), 'errors': parsed['errors']}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def nfkc(s: str) -> str:
    return unicodedata.normalize('NFKC', s or '').strip()


def period_of(journal: list[JLine], start: Optional[date], end: Optional[date]) -> tuple[date, date]:
    if start and end:
        return start, end
    ds = [j.on for j in journal if j.on]
    if not ds:
        raise importer.ImportErrorJa('期間が分かりません（事業年度の開始日・終了日を指定してください）')
    return min(ds), max(ds)
