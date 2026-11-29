"""決算整理の候補の「登録案」（設計書 07 §2.3 U3・会議①#9〜11）。**freee・TKC には送らない**。

承認済みのパッケージの、採用した候補だけから作る。登録案にはパッケージのハッシュと候補 ID を入れ、
人が freee・TKC の画面で登録するときの元にする（freee への API での書き込みは、締め後の訂正の手順が決まってから別に設計する）。
- freee：振替伝票（POST /api/1/manual_journals の本文の形の JSON。account_item_id・tax_code は人が freee の科目一覧で確かめて入れる）
- TKC：仕訳の取込用 CSV（列は仮の版 tkc-fx-journal-provisional-1）
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
from typing import Any

TKC_JOURNAL_PROFILE = 'tkc-fx-journal-provisional-1'
TKC_COLS = ['伝票日付', '借方科目', '借方金額', '貸方科目', '貸方金額', '摘要', '決算整理', '登録案ID']


class NotApproved(PermissionError):
    pass


def _adopted(pkg: dict) -> list[dict]:
    a = pkg['hashes'].get('adopted', 'all')
    return [c for c in pkg['candidates'] if a == 'all' or c['id'] in a]


def plan(pkg: dict) -> dict[str, Any]:
    if pkg.get('status') != 'approved':
        raise NotApproved('登録案は、承認済みのパッケージからだけ作ります')
    ph = pkg['hashes']['package']
    appr = (pkg.get('approvals') or [{}])[-1]
    if appr.get('package_hash') != ph:
        raise NotApproved('承認の記録のハッシュとパッケージのハッシュが違います')
    entries = []
    for c in _adopted(pkg):
        lines = [l for l in c['lines'] if l['amount']]
        dr = sum(l['amount'] for l in lines if l['side'] == 'debit')
        cr = sum(l['amount'] for l in lines if l['side'] == 'credit')
        if dr != cr:
            raise ValueError(f'候補 {c["id"]} の借方と貸方が一致しません（{dr:,} / {cr:,}）')
        pid = hashlib.sha256(f'{ph}|{c["id"]}'.encode()).hexdigest()[:16]
        entries.append({'plan_id': pid, 'candidate_id': c['id'], 'title': c['title'], 'issue_date': pkg['period_end'],
                        'lines': [{'side': l['side'], 'account': l['account'], 'amount': l['amount']} for l in lines]})
    return {'schema': 'hojinzei-posting-plan/1', 'company': pkg['company_name'], 'period_end': pkg['period_end'], 'package_hash': ph,
            'approved_by': appr.get('approver'), 'approved_at': appr.get('at'), 'entries': entries,
            'notes': ['登録案です。このツールは freee・TKC に送りません。登録は人が画面で行い、登録後は決算パッケージを作り直して試算表と照合してください',
                      '税区分は決算整理仕訳として「対象外」を想定しています。事業所ごとの仕訳方針（池上さんが決める）に合わせて確認してください']}


def freee_json(pkg: dict, company_id: int | None = None) -> bytes:
    p = plan(pkg)
    bodies = []
    for e in p['entries']:
        bodies.append({'_plan_id': e['plan_id'], '_candidate': e['candidate_id'], '_package_hash': p['package_hash'],
                       'company_id': company_id, 'issue_date': e['issue_date'], 'adjustment': True,
                       'details': [{'entry_side': l['side'], 'account_item_name': l['account'], 'account_item_id': None, 'tax_code': None,
                                    'amount': l['amount'], 'description': f'{e["title"]}（決算整理・登録案 {e["plan_id"]}）'} for l in e['lines']]})
    out = {'schema': 'hojinzei-freee-manual-journals-draft/1', 'send': False, 'company': p['company'], 'package_hash': p['package_hash'],
           'approved_by': p['approved_by'], 'approved_at': p['approved_at'], 'manual_journals': bodies, 'notes': p['notes'] +
           ['account_item_id・tax_code は空です。freee の勘定科目・税区分を確かめて入れてください（名前から推測しません）']}
    return json.dumps(out, ensure_ascii=False, indent=1).encode('utf-8')


def _safe(v: Any) -> Any:
    return "'" + v if isinstance(v, str) and v[:1] in ('=', '+', '-', '@', '\t', '\r') else v


def tkc_csv(pkg: dict) -> bytes:
    """1行に借方1・貸方1。複数行の候補は、相手のない側を空にして行を分ける（諸口を使わない）。"""
    p = plan(pkg)
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator='\r\n')
    w.writerow(TKC_COLS)
    d = p['period_end'].replace('-', '/')
    for e in p['entries']:
        drs = [l for l in e['lines'] if l['side'] == 'debit']
        crs = [l for l in e['lines'] if l['side'] == 'credit']
        for i in range(max(len(drs), len(crs))):
            a = drs[i] if i < len(drs) else None
            b = crs[i] if i < len(crs) else None
            w.writerow([_safe(x) for x in [d, a['account'] if a else '', a['amount'] if a else '', b['account'] if b else '', b['amount'] if b else '',
                                            e['title'], '1', e['plan_id']]])
    return buf.getvalue().encode('cp932', errors='replace')
