"""固定資産台帳との照合（設計書 07 §2.4 U4・会議①#12）。読み取りと照合だけ。償却限度額（別表十六）は計算しない。

台帳の CSV（freee 固定資産台帳・TKC の書き出し。列の対応は仮の版 fa-provisional-1）を資産ごとに読み、
(a) 期首簿価＋当期取得−当期除却−当期償却＝期末簿価 の検算、(b) 期中取得で当期償却が0の資産、
(c) 台帳の当期償却額の合計と試算表の減価償却費の差、を出す。どれも要確認か参考情報（重大エラーにはしない）。
"""
from __future__ import annotations

import hashlib
import unicodedata
from datetime import date
from typing import Optional

from app.services import importer
from app.services.accounts_master import normalize
from connectors.standard import LedgerSnapshot, reject_mynumber_columns

PROFILE = 'fa-provisional-1'
COLS = {
    'name': ('資産名', '資産の名称', '名称', '品名'),
    'account': ('勘定科目', '科目', '資産の種類'),
    'acquired_on': ('取得日', '取得年月日', '事業供用日', '供用開始日'),
    'cost': ('取得価額', '取得価格'),
    'opening': ('期首帳簿価額', '期首簿価', '期首残高'),
    'additions': ('当期取得', '当期増加額', '期中増加'),
    'disposals': ('当期除却', '当期減少額', '期中減少', '除却・売却'),
    'depreciation': ('当期償却額', '当期償却費', '普通償却額', '償却額'),
    'closing': ('期末帳簿価額', '期末簿価', '期末残高', '未償却残高'),
    'method': ('償却方法',),
}
REQUIRED = ('name', 'depreciation')
DEP_ACCOUNTS = ('減価償却費', '一括償却資産償却', '少額減価償却資産償却')


def _f(code, sev, title, msg, action) -> dict:
    return {'code': code, 'severity': sev, 'category': '固定資産', 'title': title, 'message': msg, 'action': action,
            'targets': [{'type': 'page', 'page': 'kessansho'}], 'fingerprint': hashlib.sha256(f'{code}|{title}'.encode()).hexdigest()[:16]}


def _n(h: str) -> str:
    return unicodedata.normalize('NFKC', h or '').replace(' ', '').replace('　', '')


def read(name: str, raw: bytes) -> list[dict]:
    rows, _ = importer.read_table(name, raw)
    hdr_i, mapping = None, {}
    for i, r in enumerate(rows[:20]):
        cells = [_n(c) for c in r]
        m = {}
        for k, al in COLS.items():
            for a in al:
                if _n(a) in cells:
                    m[k] = cells.index(_n(a))
                    break
        if all(k in m for k in REQUIRED):
            hdr_i, mapping = i, m
            break
    if hdr_i is None:
        raise importer.ImportErrorJa(f'{name}：固定資産台帳の列（資産名・当期償却額）が見つかりません')
    reject_mynumber_columns(rows[hdr_i], rows[hdr_i + 1:], name)
    out = []
    for r in rows[hdr_i + 1:]:
        def g(k):
            j = mapping.get(k)
            return r[j] if j is not None and j < len(r) else ''
        nm = (g('name') or '').strip()
        if not nm or nm.startswith(('合計', '計')):
            continue
        rec = {'name': nm, 'account': (g('account') or '').strip(), 'method': (g('method') or '').strip()}
        for k in ('cost', 'opening', 'additions', 'disposals', 'depreciation', 'closing'):
            v = g(k)
            rec[k] = importer.parse_amount(v) if (v or '').strip() else None
        d = (g('acquired_on') or '').strip()
        try:
            rec['acquired_on'] = importer.parse_date(d) if d else None
        except Exception:
            rec['acquired_on'] = None
        out.append(rec)
    return out


def check(snap: LedgerSnapshot, attachment: Optional[tuple[str, bytes]]) -> tuple[list[dict], Optional[dict]]:
    if attachment is None:
        return [], None
    name, raw = attachment
    try:
        assets = read(name, raw)
    except importer.ImportErrorJa as e:
        return [_f('FA_INVALID', 'warning', '固定資産台帳を読めません', str(e), '列名を確認するか、台帳を出力し直してください。')], None
    out = [_f('FA_PROFILE', 'warning', '固定資産台帳の列の対応が仮の版です', f'版：{PROFILE}。', '取込結果の資産数・当期償却額の合計を、元の台帳と突き合わせてください。')]
    roll_bad, zero_new = [], []
    for a in assets:
        if None not in (a['opening'], a['closing'], a['depreciation']):
            expect = (a['opening'] or 0) + (a['additions'] or 0) - (a['disposals'] or 0) - (a['depreciation'] or 0)
            if expect != a['closing']:
                roll_bad.append(f'{a["name"]}（計算 {expect:,}、台帳 {a["closing"]:,}）')
        acq = a.get('acquired_on')
        if isinstance(acq, date) and snap.period_start <= acq <= snap.period_end and not a['depreciation']:
            zero_new.append(a['name'])
    if roll_bad:
        out.append(_f('FA_ROLL', 'warning', '期首簿価・増減・償却と期末簿価が合わない資産があります', '、'.join(roll_bad[:10]) + (f' ほか {len(roll_bad) - 10} 件' if len(roll_bad) > 10 else ''),
                      '台帳の除却・売却・減損の入力を確認してください。'))
    if zero_new:
        out.append(_f('FA_NEW_ZERO', 'warning', '当期に取得した資産で、当期の償却が0円のものがあります', '、'.join(zero_new[:10]),
                      '事業供用日・償却方法（少額減価償却資産・一括償却資産の扱いを含む）を確認してください。'))
    ledger_dep = sum(a['depreciation'] or 0 for a in assets)
    keys = {normalize(n) for n in DEP_ACCOUNTS}
    book = sum(r.debit - r.credit for r in snap.tb if normalize(r.name) in keys)
    if ledger_dep != book:
        out.append(_f('FA_DEP_DIFF', 'warning', '固定資産台帳の当期償却額と、試算表の減価償却費が違います',
                      f'台帳 {ledger_dep:,} 円、試算表 {book:,} 円（差 {book - ledger_dep:,} 円）。',
                      '減価償却の仕訳の計上漏れ・二重計上・台帳の未更新を確認してください（会計上の償却と税務上の償却の差は、ここでは判定しません）。'))
    else:
        out.append(_f('FA_DEP_OK', 'info', '固定資産台帳の当期償却額と試算表の減価償却費が一致しました', f'{ledger_dep:,} 円（{len(assets)} 資産）。', ''))
    small = [a['name'] for a in assets if (a['cost'] or 0) and a['cost'] < 300_000 and isinstance(a.get('acquired_on'), date)
             and snap.period_start <= a['acquired_on'] <= snap.period_end]
    if small:
        out.append(_f('FA_SMALL', 'info', '当期に取得した取得価額30万円未満の資産があります（少額減価償却資産の特例の確認対象）', '、'.join(small[:10]),
                      '特例の適用の可否（対象法人・合計の上限・別表十六（七））を人が確認してください。ここでは判定しません。'))
    return out, {'profile': PROFILE, 'assets': len(assets), 'ledger_depreciation': ledger_dep, 'book_depreciation': book, 'file': name}
