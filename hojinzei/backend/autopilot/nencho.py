"""年末調整の全自動の流れ：取込（freee人事労務 API・JSON）→ 計算 → 要判断リスト → TPS9000 の読込用 CSV・源泉徴収票の一覧。"""
from __future__ import annotations

import json
import unicodedata
from dataclasses import asdict
from datetime import date
from typing import Any

from connectors.standard import MYNUMBER_HEADER, MyNumberRejected, _digits12
from connectors.tkc_csv import TPS_PROFILE, tps9000_files
from taxengine.nencho import (Dependent, Employee, Insurance, NenchoInput, Payment, PriorJob, SelfStatus, Spouse, compute_nencho)


def _d(s):
    return date.fromisoformat(s) if s else None


def input_from_json(raw: dict) -> NenchoInput:
    """架空データ・手入力の JSON（samples/autopilot/nencho_*.json の形）から入力を作る。個人番号の項目は受け付けない。"""
    def walk(o, path='') -> None:
        if isinstance(o, dict):
            for k, v in o.items():
                if MYNUMBER_HEADER.search(unicodedata.normalize('NFKC', str(k))):
                    raise MyNumberRejected(f'{path}{k}：個人番号の項目は受け付けません')
                walk(v, f'{path}{k}.')
        elif isinstance(o, list):
            for i, v in enumerate(o):
                walk(v, f'{path}{i}.')
        elif _digits12(o):
            raise MyNumberRejected(f'{path.rstrip(".")}：12桁の番号（個人番号の可能性）は受け付けません')
    walk(raw)
    emps = []
    for e in raw['employees']:
        emps.append(Employee(
            code=str(e['code']), name=e['name'], birth=_d(e['birth']), tax_column=e.get('tax_column', 'kou'), resident=e.get('resident', True),
            payments=[Payment(_d(p['paid_on']), p.get('kind', 'salary'), p['gross'], p.get('social_insurance', 0), p.get('tax_withheld', 0)) for p in e.get('payments', [])],
            prior_jobs=[PriorJob(**j) for j in e.get('prior_jobs', [])], other_income=e.get('other_income', 0),
            self_status=SelfStatus(**e.get('self_status', {})),
            spouse=Spouse(**{**e['spouse'], 'birth': _d(e['spouse']['birth'])}) if e.get('spouse') else None,
            dependents=[Dependent(**{**d, 'birth': _d(d['birth'])}) for d in e.get('dependents', [])],
            insurance=Insurance(**e.get('insurance', {})), housing_loan_credit=e.get('housing_loan_credit', 0),
            housing_loan_first_year=e.get('housing_loan_first_year', False), joined_on=_d(e.get('joined_on')), left_on=_d(e.get('left_on')),
            flags=e.get('flags', [])))
    return NenchoInput(raw['year'], raw.get('employer', ''), emps, run_on=_d(raw.get('run_on')))


def run_nencho(inp: NenchoInput) -> dict[str, Any]:
    res = compute_nencho(inp)
    review = []
    for r in res.employees:
        for f in r.findings:
            review.append({'社員番号': r.code, '氏名': r.name, '区分': f['severity_label'], '項目': f['title'], '内容': f['message'], '対応': f['action']})
        if r.status == 'excluded':
            review.append({'社員番号': r.code, '氏名': r.name, '区分': '参考情報', '項目': '年末調整の対象外', '内容': r.status_reason, '対応': '本人に確定申告を案内する'})
    files = tps9000_files(inp, res)
    return {'year': res.year, 'employer': inp.employer, 'totals': res.totals, 'rule': {k: res.rule[k] for k in ('rule_id', 'version', 'sources', 'expert_review')},
            'employees': [asdict(r) for r in res.employees], 'review': review, 'tps9000_profile': TPS_PROFILE,
            'files': {k: v for k, v in files.items()},
            'notes': ['TPS9000 の読込用 CSV の列は仮の版（tps9000-provisional-1）。読込後、TKC の「211 年調社員情報の入力(確認)」で人が確認する',
                      '源泉徴収票の確定・法定調書の提出・freee人事労務での年末調整の確定は行わない']}
