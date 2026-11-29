"""消費税・地方税・年末調整・決算書で共通に使う、計算結果の入れ物。

法人税エンジンの Ctx（欄・指摘・使ったルール）をそのまま使い、税目ごとに
「人の確認が必要な前提（confirmations）」と「確定可能性（readiness）」を足す。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

from .cells import Ctx

READINESS = ('ready', 'needs_confirmation', 'reference_only', 'blocked')
READINESS_LABELS = {
    'ready': '承認できる状態', 'needs_confirmation': '人の確認が必要', 'reference_only': '参考計算',
    'blocked': '重大エラーあり',
}


@dataclass
class Confirmation:
    """システムで判定できず、人が確認する前提。confirmed が True になるまで承認できない。"""
    key: str
    title: str
    detail: str
    confirmed: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {'key': self.key, 'title': self.title, 'detail': self.detail, 'confirmed': self.confirmed}


@dataclass
class TaxResult:
    tax: str  # shohizei | chihozei | nencho | kessansho | hojinzei
    title: str
    cells: dict[str, dict]
    findings: list[dict]
    rules_used: list[dict]
    summary: dict[str, Any]
    views: list[dict] = field(default_factory=list)
    confirmations: list[dict] = field(default_factory=list)
    candidates: list[dict] = field(default_factory=list)
    reference_reasons: list[str] = field(default_factory=list)
    unverified_rules: list[str] = field(default_factory=list)  # 一次資料と未照合のルールの版（専門家レビューで解除できる）

    @property
    def critical_count(self) -> int:
        return sum(1 for f in self.findings if f['severity'] == 'critical')

    @property
    def readiness(self) -> str:
        return self.readiness_with()

    def readiness_with(self, expert_reviewed: frozenset[str] = frozenset()) -> str:
        """expert_reviewed：専門家レビュー済みのルールの版（rule_id@version）。未照合のルールでもレビュー済みなら参考扱いにしない。"""
        if self.critical_count:
            return 'blocked'
        if self.reference_reasons or any(r not in expert_reviewed for r in self.unverified_rules):
            return 'reference_only'
        if any(not c['confirmed'] for c in self.confirmations):
            return 'needs_confirmation'
        return 'ready'

    def to_dict(self) -> dict[str, Any]:
        return {
            'tax': self.tax, 'title': self.title, 'readiness': self.readiness,
            'readiness_label': READINESS_LABELS[self.readiness], 'critical_count': self.critical_count,
            'summary': self.summary, 'cells': self.cells, 'findings': self.findings, 'rules_used': self.rules_used,
            'views': self.views, 'confirmations': self.confirmations, 'candidates': self.candidates,
            'reference_reasons': self.reference_reasons, 'unverified_rules': self.unverified_rules,
        }


class TaxCtx(Ctx):
    """Ctx に確認事項と参考扱いの理由を足したもの。"""

    def __init__(self, confirmed: Optional[dict[str, bool]] = None):
        super().__init__()
        self.confirmed = dict(confirmed or {})
        self.confirmations: dict[str, Confirmation] = {}
        self.reference_reasons: list[str] = []
        self.unverified_rules: list[str] = []
        self.candidates: list[dict] = []

    def confirm(self, key: str, title: str, detail: str) -> bool:
        """確認事項を登録し、確認済みかを返す。"""
        if key not in self.confirmations:
            self.confirmations[key] = Confirmation(key, title, detail, bool(self.confirmed.get(key)))
        return self.confirmations[key].confirmed

    def reference(self, reason: str) -> None:
        if reason not in self.reference_reasons:
            self.reference_reasons.append(reason)

    def require_rule(self, rv, rule_id: str, what: str) -> bool:
        """ルールの版があり、使える（一次資料と照合済み）かを確かめて記録する。"""
        if rv is None:
            self.finding(f'RULE_MISSING_{rule_id}', 'critical', 'ルール', f'{what}のルールがこの期間に登録されていません',
                         f'ルール {rule_id} に該当する版がありません。', '対象外として別の方法で作成してください。',
                         [{'type': 'page', 'page': 'rules'}])
            return False
        self.use_rule(rv)
        if rv.status == 'not_applicable':
            return False
        if rv.status != 'source_checked' and rv.ref not in self.unverified_rules:
            self.unverified_rules.append(rv.ref)
        return True

    def result(self, tax: str, title: str, summary: dict[str, Any]) -> TaxResult:
        from .engine import _dedupe
        sev = {'critical': 0, 'warning': 1, 'info': 2}
        findings = sorted(_dedupe(self.findings), key=lambda f: sev[f.severity])
        return TaxResult(
            tax=tax, title=title, cells={k: c.to_dict() for k, c in self.cells.items()},
            findings=[f.to_dict() for f in findings], rules_used=[rv.to_dict() for rv in self.rules_used.values()],
            summary=summary, views=[v.to_dict() for v in self.views.values()],
            confirmations=[c.to_dict() for c in self.confirmations.values()], candidates=list(self.candidates),
            reference_reasons=list(self.reference_reasons), unverified_rules=list(self.unverified_rules),
        )
