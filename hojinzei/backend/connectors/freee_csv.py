"""freee会計の CSV（試算表の貸借対照表・損益計算書、仕訳帳）からの取込。"""
from __future__ import annotations

from datetime import date
from typing import Optional

from .csv_common import now_iso, read_journal, read_tb
from .standard import LedgerSnapshot, SourceMeta

PROFILE = 'freee-csv-2026'  # 既存の自計化レビュー・法人税申告書アシスタントと同じ列名（実際の freee の出力で確認済み）


def load(company_name: str, start: date, end: date, files: dict[str, bytes], settings: Optional[dict] = None) -> LedgerSnapshot:
    """files：{'trial_bs': (名前, bytes), 'trial_pl': ..., 'journal': ...} の形の辞書（値は (name, raw)）。"""
    tb, metas = [], []
    for key in ('trial_bs', 'trial_pl'):
        if key in files:
            name, raw = files[key]
            rows, meta = read_tb(name, raw)
            tb += rows
            metas.append(meta)
    journal = []
    if 'journal' in files:
        name, raw = files['journal']
        journal, meta = read_journal(name, raw)
        metas.append(meta)
    return LedgerSnapshot(company_name, start, end, tb, journal,
                          SourceMeta('freee_csv', PROFILE, True, now_iso(), start, end, metas), dict(settings or {}))
