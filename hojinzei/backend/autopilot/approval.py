"""パッケージの承認条件（設計書 9・12 #14）。承認しても外部には何も送らない。

承認できるのは次のすべてを満たすとき：
  1 重大エラーが0件
  2 要確認はすべて確認済み（確認した指摘の fingerprint の一覧に入っている）
  3 作成者と承認者が別の人
  4 承認の対象のパッケージ（入力・設定・ルールの版・コネクタの版・採用した候補のハッシュ）が、確認したものと同じ
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Iterable


def check(pkg: dict, preparer: str, approver: str, confirmed: Iterable[str], reviewed_hash: str) -> dict:
    confirmed = set(confirmed)
    reasons = []
    crit = [f for f in pkg['findings'] if f['severity'] == 'critical']
    if crit:
        reasons.append(f'重大エラーが {len(crit)} 件あります')
    left = [f for f in pkg['findings'] if f['severity'] == 'warning' and f['fingerprint'] not in confirmed]
    if left:
        reasons.append(f'未確認の要確認が {len(left)} 件あります')
    if not approver or approver == preparer:
        reasons.append('作成者と承認者は別の人にしてください')
    if reviewed_hash != pkg['hashes']['package']:
        reasons.append('確認したときから入力・設定・ルールの版が変わりました。作り直して確認し直してください')
    return {'ok': not reasons, 'reasons': reasons, 'unconfirmed': [f['fingerprint'] for f in left]}


def approve(pkg: dict, preparer: str, approver: str, confirmed: Iterable[str], reviewed_hash: str) -> dict:
    res = check(pkg, preparer, approver, confirmed, reviewed_hash)
    if not res['ok']:
        raise PermissionError('；'.join(res['reasons']))
    pkg = dict(pkg)
    pkg['status'] = 'approved'
    pkg['approvals'] = list(pkg.get('approvals') or []) + [{
        'approver': approver, 'preparer': preparer, 'at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'package_hash': pkg['hashes']['package'], 'confirmed': sorted(set(confirmed)),
        'note': '承認は確認の記録です。申告書の提出・納付・会計ソフトへの登録は人が行います。'}]
    return pkg
