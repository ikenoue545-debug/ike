"""取込の標準形。取込元（freee API・freee CSV・TKC CSV）に依存しない。"""
from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from dataclasses import asdict, dataclass, field
from datetime import date
from typing import Any, Optional

CONNECTOR_VERSION = '1.0.0'


@dataclass
class TBRow:
    name: str
    opening: int
    debit: int
    credit: int
    closing: int
    code: str = ''
    heading: str = ''  # 取込元の見出し（流動資産・販売管理費など）
    group_hint: str = ''  # 取込元の区分から分かる表示区分（決算書の BS_GROUPS・PL_GROUPS のキー）


@dataclass
class JLine:
    """仕訳の1行（借方または貸方）。金額は税込。"""
    on: date
    entry_no: str
    side: str  # debit | credit
    account: str
    amount: int
    tax_code: str = ''  # 取込元の税区分（名前またはコード）
    tax_amount: Optional[int] = None  # 取込元の消費税額（あれば）
    partner: str = ''
    memo: str = ''
    counter_account: str = ''


@dataclass
class SourceMeta:
    source: str  # freee_api | freee_csv | tkc_csv
    profile: str  # 列の対応の版（例：freee-journal-2026, tkc-fx-provisional-1）
    profile_confirmed: bool  # 列の対応を実際の出力で確認済みか
    fetched_at: str
    period_start: date
    period_end: date
    files: list[dict] = field(default_factory=list)  # {name, sha256, rows}
    company_id: Optional[int] = None


@dataclass
class LedgerSnapshot:
    company_name: str
    period_start: date
    period_end: date
    tb: list[TBRow]
    journal: list[JLine]
    meta: SourceMeta
    settings: dict[str, Any] = field(default_factory=dict)  # 会社の設定（税抜/税込、簡易課税、資本金など。取込元から分かる分）
    warnings: list[dict] = field(default_factory=list)

    def counts(self) -> dict[str, Any]:
        return {'tb_rows': len(self.tb), 'journal_lines': len(self.journal),
                'journal_debit': sum(l.amount for l in self.journal if l.side == 'debit'),
                'journal_credit': sum(l.amount for l in self.journal if l.side == 'credit')}

    def fingerprint(self) -> str:
        raw = json.dumps({'tb': [asdict(t) for t in self.tb], 'j': [asdict(j) for j in self.journal],
                          'p': [self.period_start.isoformat(), self.period_end.isoformat()], 'v': CONNECTOR_VERSION},
                         default=str, sort_keys=True, ensure_ascii=False)
        return hashlib.sha256(raw.encode()).hexdigest()


# ---------------------------------------------------------------- 個人番号（マイナンバー）を持ち込まない
MYNUMBER_HEADER = re.compile(r'(個人番号|ﾏｲﾅﾝﾊﾞｰ|マイナンバー|まいなんばー|my[_\s-]?number|mynumber|individual[_\s-]?number|personal[_\s-]?number|法人番号以外の番号)', re.I)
AMOUNT_HEADER = re.compile(r'(金額|残高|税額|合計|単価|数量|amount|balance|total)', re.I)
_SEP = re.compile(r'[\s\-‐－−―ー_.,，・/]')


def _digits12(v: Any) -> bool:
    """全角・区切り（空白・ハイフン・ピリオド等）を除いて12桁の数字だけになるか。数値（int/float）も見る。"""
    if isinstance(v, bool) or v is None:
        return False
    if isinstance(v, (int, float)):
        v = f'{int(v)}' if float(v).is_integer() else str(v)
    t = _SEP.sub('', unicodedata.normalize('NFKC', str(v)))
    return len(t) == 12 and t.isdigit()


class MyNumberRejected(Exception):
    """個人番号らしい列・値を見つけたので取込を止めた。中身は例外の文に入れない。"""


def reject_mynumber_columns(header: list[str], rows: list[list[str]], where: str) -> None:
    """列名が個人番号らしい、または12桁の数字だけの値が並ぶ列があれば止める。値はどこにも残さない。"""
    for j, h in enumerate(header):
        if MYNUMBER_HEADER.search(unicodedata.normalize('NFKC', h or '')):
            raise MyNumberRejected(f'{where}：{j + 1}列目の列名が個人番号の列のようです。個人番号を含まない出力にしてください')
    if not rows:
        return
    width = max(len(r) for r in rows)
    for j in range(width):
        h = unicodedata.normalize('NFKC', header[j] if j < len(header) else '')
        if AMOUNT_HEADER.search(h):  # 金額・残高の列は12桁でも番号ではない
            continue
        vals = [r[j] for r in rows if j < len(r) and r[j]]
        if len(vals) >= 1 and sum(1 for v in vals if _digits12(v)) >= max(1, len(vals) // 2):
            raise MyNumberRejected(f'{where}：{j + 1}列目に12桁の番号が並んでいます（個人番号の可能性）。この列を含まない出力にしてください')


def drop_mynumber_keys(obj: Any) -> Any:
    """API の応答から個人番号らしいキーを捨てる（読まない・保存しない）。キー名が別名でも、値が12桁の番号なら捨てる
    （電話番号・口座番号など12桁でない値は残る。12桁の正当な値を誤って捨てる場合は、捨てたことが分かるよう None にする）。"""
    if isinstance(obj, dict):
        return {k: (None if _digits12(v) else drop_mynumber_keys(v)) for k, v in obj.items()
                if not MYNUMBER_HEADER.search(unicodedata.normalize('NFKC', str(k)))}
    if isinstance(obj, list):
        return [None if _digits12(v) else drop_mynumber_keys(v) for v in obj]
    return obj
