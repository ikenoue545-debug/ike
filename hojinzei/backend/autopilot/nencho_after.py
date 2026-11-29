"""年末調整の後工程（設計書 07 §2.5 U5・会議①#6・13・14・15）。集計表を作るだけで、提出用の様式・電子データではない。

1 源泉徴収票の税務署への提出要否（年分でルール withholding_slip_scope の版を選ぶ）と、法定調書合計表（給与の欄）の集計
2 給与支払報告書（総括表）の市区町村ごとの集計（1月1日の住所の市区町村は入力の municipality。なければ要確認、自動で割り当てない）
3 年末調整の過不足と、12月分（納期の特例なら7月〜12月分）の源泉所得税の納付額の計算表

判定に要る項目（役員 officer・弁護士等 professional・扶養控除等申告書の提出 dependents_form・退職日 left_on・災害猶予 disaster）が
入力にないときは、推測せずに要確認にする。
"""
from __future__ import annotations

import hashlib
from datetime import date
from typing import Any, Optional

from taxengine.rules.registry import RuleRegistry, default_registry


def _f(code, sev, title, msg, action, emp: str = '') -> dict:
    return {'code': code, 'severity': sev, 'severity_label': {'critical': '重大エラー', 'warning': '要確認', 'info': '参考情報'}[sev],
            'category': '年末調整の後工程', 'title': title, 'message': msg, 'action': action,
            'targets': [{'type': 'employee', 'id': emp}] if emp else [], 'fingerprint': hashlib.sha256(f'{code}|{emp}|{title}'.encode()).hexdigest()[:16]}


def _yes(v: Any) -> Optional[bool]:
    return None if v is None else bool(v)


def _slip_required(rule_values: dict, e: dict, adjusted: bool, pay: int, left: bool) -> tuple[Optional[bool], str]:
    """(提出するか, 理由)。判定に要る項目がなければ (None, 理由)。"""
    v = rule_values
    if v['mode'] == 'all_except_small_leavers':
        if left and pay <= v['left_max_excluded']:
            return False, f'年の中途で退職し、支払金額 {v["left_max_excluded"]:,} 円以下'
        return True, '令和8年分からは、年中途退職者の30万円以下を除きすべて提出（給与支払報告書の提出で税務署への提出とみなされる）'
    officer, prof = _yes(e.get('officer')), _yes(e.get('professional'))
    if adjusted:
        if officer is None:
            return None, '役員かどうか（officer）が入力にありません'
        if officer:
            return pay > v['adjusted_officer'], f'年末調整をした役員：{v["adjusted_officer"]:,} 円超'
        if prof is None:
            return None, '弁護士・税理士等かどうか（professional）が入力にありません'
        if prof:
            return pay > v['adjusted_professional'], f'年末調整をした弁護士等：{v["adjusted_professional"]:,} 円超'
        return pay > v['adjusted_other'], f'年末調整をした者：{v["adjusted_other"]:,} 円超'
    form = e.get('dependents_form')
    if form is None:
        form = e.get('tax_column', 'kou') == 'kou'
    if not form:
        return pay > v['otsu_hei'], f'扶養控除等申告書の提出がない者（乙欄・丙欄）：{v["otsu_hei"]:,} 円超'
    if pay > 20_000_000:
        return True, '主たる給与が2,000万円超で年末調整をしなかった者：すべて'
    if left or e.get('disaster'):
        if officer is None:
            return None, '役員かどうか（officer）が入力にありません'
        lim = v['not_adjusted_left_or_disaster_officer'] if officer else v['not_adjusted_left_or_disaster']
        return pay > lim, f'年の中途で退職した者・災害減免の猶予：{"役員 " if officer else ""}{lim:,} 円超'
    return None, '年末調整をしなかった理由が分かりません'


def run(raw_input: dict, result: dict, withholding_special: Optional[bool] = None, registry: Optional[RuleRegistry] = None) -> dict:
    """raw_input：年調の入力 JSON（run_nencho に渡したもの）。result：run_nencho の戻り値。"""
    reg = registry or default_registry()
    year = int(result['year'])
    rule = reg.find('withholding_slip_scope', date(year, 12, 31))
    if rule is None:
        raise ValueError(f'{year}年分の源泉徴収票の提出範囲のルールが未登録です')
    raw_by = {str(e['code']): e for e in raw_input.get('employees', [])}
    findings: list[dict] = []
    rows = []
    total = {'people': 0, 'pay': 0, 'tax': 0}
    submit = {'people': 0, 'pay': 0, 'tax': 0}
    by_adj = {True: {'people': 0, 'pay': 0, 'tax': 0}, False: {'people': 0, 'pay': 0, 'tax': 0}}
    officers = {'people': 0, 'pay': 0, 'tax': 0}
    muni: dict[str, dict[str, int]] = {}
    special = withholding_special if withholding_special is not None else bool(raw_input.get('withholding_special', False))
    base_months = set(range(7, 13)) if special else {12}
    withheld_base = 0
    refund = shortfall = 0
    paid_months: set[int] = set()
    blocked: list[str] = []
    for r in result['employees']:
        e = raw_by.get(str(r['code']), {})
        pays = [p for p in e.get('payments', []) if str(p.get('paid_on', '')).startswith(str(year))]
        pay = sum(int(p.get('gross', 0)) for p in pays)
        withheld_this = sum(int(p.get('tax_withheld', 0)) for p in pays)
        withheld_base += sum(int(p.get('tax_withheld', 0)) for p in pays if int(str(p['paid_on'])[5:7]) in base_months)
        paid_months |= {int(str(p['paid_on'])[5:7]) for p in pays}
        adjusted = r['status'] == 'adjusted'
        prior_w = sum(int(j.get('tax_withheld', 0)) for j in e.get('prior_jobs', []))
        if adjusted:
            diff = int(r['summary']['diff'])
            tax = int(r['summary']['annual']) - prior_w  # この支払者の源泉徴収税額（年税額−前職分）
            refund += max(0, -diff)
            shortfall += max(0, diff)
        else:
            tax = withheld_this
        if r['status'] == 'blocked':
            blocked.append(f'{r["code"]} {r["name"]}')
            findings.append(_f('AFTER_BLOCKED', 'critical', '年末調整が止まっている人がいます（集計に入れていません）', f'{r["code"]} {r["name"]}：{r.get("status_reason", "")}',
                               '年末調整の重大エラーを先に直してください。', r['code']))
            continue
        if e.get('prior_jobs'):
            findings.append(_f('AFTER_PRIOR_JOB', 'warning', '前職分を含めて年末調整した人がいます', f'{r["code"]} {r["name"]}：合計表の支払金額は、この支払者が支払った分（{pay:,} 円）で集計しました。',
                               '源泉徴収票の支払金額（前職分を含む）と合計表の金額の扱いを確認してください。', r['code']))
        left_on = e.get('left_on')
        left = bool(left_on) and str(left_on) <= f'{year}-12-31'
        req, why = _slip_required(rule.values, e, adjusted, pay, left)
        if req is None:
            findings.append(_f('AFTER_SLIP_UNKNOWN', 'warning', '源泉徴収票の提出要否を判定できない人がいます', f'{r["code"]} {r["name"]}：{why}',
                               '入力に項目を足すか、人が判定してください。', r['code']))
        for bucket in (total, by_adj[adjusted]):
            bucket['people'] += 1
            bucket['pay'] += pay
            bucket['tax'] += tax
        if e.get('officer'):
            officers['people'] += 1
            officers['pay'] += pay
            officers['tax'] += tax
        if req:
            submit['people'] += 1
            submit['pay'] += pay
            submit['tax'] += tax
        # 給与支払報告書：在職者はすべて、退職者は30万円超（地方税法第317条の6第3項）
        report = not left or pay > rule.values['salary_report_left_min']
        m = (e.get('municipality') or '').strip()
        if report:
            if not m:
                findings.append(_f('AFTER_MUNI_MISSING', 'warning', '給与支払報告書の提出先（1月1日の住所の市区町村）が分からない人がいます',
                                   f'{r["code"]} {r["name"]}', '住所の市区町村を確認してください（自動では割り当てません）。', r['code']))
                m = '（未入力）'
            g = muni.setdefault(m, {'people': 0, 'in_service': 0, 'left': 0, 'pay': 0})
            g['people'] += 1
            g['left' if left else 'in_service'] += 1
            g['pay'] += pay
        rows.append({'社員番号': r['code'], '氏名': r['name'], '年末調整': '済' if adjusted else 'なし', '役員': {True: '○', False: '', None: '?'}[_yes(e.get('officer'))],
                     '退職日': left_on or '', '支払金額': pay, '源泉徴収税額': tax, '税務署への提出': {True: '提出', False: '不要', None: '要確認'}[req], '判定の理由': why,
                     '給与支払報告書': ('提出：' + m) if report else '不要（退職者30万円以下）'})
    # 検算：人ごとの合計＝区分の合計
    if total['pay'] != by_adj[True]['pay'] + by_adj[False]['pay'] or total['tax'] != by_adj[True]['tax'] + by_adj[False]['tax']:
        findings.append(_f('AFTER_SUM', 'critical', '集計の検算が合いません', '区分ごとの合計が総額と一致しません。', '開発者に連絡してください。'))
    due = withheld_base + shortfall - refund
    # 見込みの理由（会議②#5）：年調が止まっている人の過不足が入っていない、支払のない月がある、超過額が残る
    review: list[str] = []
    if blocked:
        review.append(f'年末調整が止まっている人（{"、".join(blocked)}）の過不足が入っていません（源泉徴収税額だけ入れています）')
    no_pay = sorted(base_months - paid_months)
    if no_pay:
        review.append(f'給与の支払が入力にない月があります（{"・".join(f"{m}月" for m in no_pay)}）。支払がなかった月か、入力の漏れかを確かめてください')
        findings.append(_f('AFTER_PAY_MONTHS', 'warning', '納付の集計の対象の月に、給与の支払が入力にない月があります',
                           '、'.join(f'{m}月' for m in no_pay), '支払がなかった月か、入力の漏れかを確かめてください。'))
    if due < 0:
        review.append(f'年末調整の超過額が {-due:,} 円残ります。翌月以降の源泉所得税への充当・還付の請求の額は計算していません')
    payment = {'withholding_special': special, 'period': f'{year}年7月〜12月' if special else f'{year}年12月',
               'withheld_salary': withheld_base, 'nencho_shortfall': shortfall, 'nencho_refund': refund,
               'due': max(0, due), 'refund_carry': max(0, -due), 'confirmed': not review, 'review': review,
               'note': '給与分だけの計算です（報酬・退職手当などの源泉は入っていません）。納付書に書く前に、給与の支払の記録（7〜12月分または12月分）と照らしてください。'
                       '超過額が残るときは「納付額」ではなく繰越額（要確認）です'}
    if due < 0:
        findings.append(_f('AFTER_REFUND_CARRY', 'warning', '年末調整の超過額が、納付する源泉所得税より多くなります',
                           f'{-due:,} 円が残ります。', '翌月以降の源泉所得税に充当するか、還付の請求をするかを決めてください。'))
    findings.append(_f('AFTER_RULE', 'warning', '源泉徴収票の提出範囲のルールは専門家レビュー未です', f'{rule.ref}：{rule.applies_to}', '税理士等が確認してください。'))
    if rule.values['mode'] == 'all_except_small_leavers':
        findings.append(_f('AFTER_NEW_SCOPE', 'info', '令和8年分から源泉徴収票の提出範囲が変わりました',
                           '年中途退職者の30万円以下を除き、すべて提出の対象です。市区町村へ給与支払報告書を出せば、税務署に出したものとみなされます。', ''))
    return {'year': year, 'rule': rule.ref, 'rule_expert_review': rule.expert_review,
            'legal_records_salary': {'total': total, 'adjusted': by_adj[True], 'not_adjusted': by_adj[False], 'officers': officers, 'submit': submit},
            'salary_report': [{'municipality': k, **v} for k, v in sorted(muni.items())], 'payment': payment, 'rows': rows, 'findings': findings,
            'notes': ['集計表です。法定調書合計表・給与支払報告書の様式、e-Tax・eLTAX のデータは作りません。提出・納付は人が行います']}
