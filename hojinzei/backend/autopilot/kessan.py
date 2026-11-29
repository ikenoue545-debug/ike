"""決算・申告パッケージの全自動の流れ（設計書 2・13）。

  取込（標準形）→ 1 検証 → 2 消費税 → 3 決算整理の候補（消費税）→ 4 税引前当期純利益
  → 5 法人税（既存エンジン）⇄ 6 地方税（法人税額から）→ 7 法人税等の候補 → 8 決算書（整理後）→ 9 検算・承認条件

外部には何も送らない。freee・TKC への登録もしない。決算整理は「候補」で、人が採否を確定する（自動では「採用した前提」で計算し、
その前提を確認リストの要確認にする）。
"""
from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from datetime import date
from typing import Any, Optional

from app.services.accounts_master import classify, normalize
from connectors.standard import CONNECTOR_VERSION, LedgerSnapshot
from connectors.taxcodes import parse_tax_code, to_tax_lines
from taxengine import __version__ as ENGINE_VERSION
from taxengine.chihozei import LocalRates, LocalTaxInput, compute_local_tax
from taxengine.engine import compute_return
from taxengine.kessansho import Adjustment as KsAdjustment, KessanInput, TBLine, build_statements
from taxengine.model import (Financials, LossCarryforward, Opening, OpeningRetainedItem, Period, Profile, ReserveRow, ReturnInput,
                             TaxInputs, TaxPayment)
from taxengine.rules.registry import default_registry
from taxengine.shohizei import Confirmations, NiwariAnswers, ShohizeiInput, compute_shohizei

PIPELINE_VERSION = '1.0.0'
SEV_ORDER = {'critical': 0, 'warning': 1, 'info': 2}


def _f(code, sev, cat, title, msg, action, page='autopilot') -> dict:
    fp = hashlib.sha256(f'{code}|{title}'.encode()).hexdigest()[:16]
    return {'code': code, 'severity': sev, 'severity_label': {'critical': '重大エラー', 'warning': '要確認', 'info': '参考情報'}[sev],
            'category': cat, 'title': title, 'message': msg, 'action': action, 'targets': [{'type': 'page', 'page': page}], 'fingerprint': fp}


def _tag(findings: list[dict], stage: str) -> list[dict]:
    out = []
    for f in findings:
        g = dict(f)
        g['stage'] = stage
        g.setdefault('fingerprint', hashlib.sha256(f'{stage}|{g["code"]}|{g["title"]}'.encode()).hexdigest()[:16])
        g['fingerprint'] = f'{stage}:{g["fingerprint"]}'
        g.setdefault('severity_label', {'critical': '重大エラー', 'warning': '要確認', 'info': '参考情報'}[g['severity']])
        out.append(g)
    return out


@dataclass
class Package:
    company_name: str
    period_start: str
    period_end: str
    source: dict
    validation: dict
    shohizei: dict
    corporate: dict
    local: dict
    statements: dict
    candidates: list[dict]
    findings: list[dict]
    hashes: dict
    status: str = 'draft'  # draft | approved | filed
    approvals: list[dict] = field(default_factory=list)
    nencho: Optional[dict] = None

    @property
    def critical_count(self) -> int:
        return sum(1 for f in self.findings if f['severity'] == 'critical')

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d['counts'] = {s: sum(1 for f in self.findings if f['severity'] == s) for s in SEV_ORDER}
        return d


# ------------------------------------------------------------------ 1 検証
def validate(snap: LedgerSnapshot, exclusive: bool = True) -> tuple[dict, list[dict]]:
    out: list[dict] = []
    tb_dr = sum(r.debit for r in snap.tb)
    tb_cr = sum(r.credit for r in snap.tb)
    if tb_dr != tb_cr:
        out.append(_f('TB_DRCR', 'critical', '検証', '試算表の借方合計と貸方合計が一致しません', f'借方 {tb_dr:,}、貸方 {tb_cr:,}。',
                      '試算表を全科目で出力し直してください。', 'import'))
    j_dr = sum(l.amount for l in snap.journal if l.side == 'debit')
    j_cr = sum(l.amount for l in snap.journal if l.side == 'credit')
    if j_dr != j_cr:
        out.append(_f('JOURNAL_DRCR', 'critical', '検証', '仕訳帳の借方合計と貸方合計が一致しません', f'借方 {j_dr:,}、貸方 {j_cr:,}。', '仕訳帳を出力し直してください。', 'import'))
    outside = [l for l in snap.journal if not (snap.period_start <= l.on <= snap.period_end)]
    if outside:
        out.append(_f('JOURNAL_PERIOD', 'critical', '検証', '事業年度の外の日付の仕訳があります', f'{len(outside)} 行。', '期間を指定して出力し直してください。', 'import'))
    # 科目ごとに、試算表の借方・貸方の発生額と仕訳帳の合計を照合（期首の繰越は仕訳帳にない）
    mism = []
    if snap.journal:
        sums: dict[str, list[int]] = defaultdict(lambda: [0, 0])
        tax_acc = {name: normalize(name) for name in ('仮受消費税', '仮払消費税')}
        for l in snap.journal:
            i = 0 if l.side == 'debit' else 1
            if exclusive and l.tax_amount:
                # 税抜経理：仕訳帳の金額は税込、税額は仮受・仮払消費税へ（freee・TKC の仕訳帳の出し方）
                p = parse_tax_code(l.tax_code, snap.settings.get('tax_code_table'))
                is_sales = p and p['kind'] in ('sales_taxable', 'sales_return', 'bad_debt', 'bad_debt_recovered')
                sums[normalize(l.account)][i] += l.amount - l.tax_amount
                sums[tax_acc['仮受消費税' if is_sales else '仮払消費税']][i] += l.tax_amount
            else:
                sums[normalize(l.account)][i] += l.amount
        for r in snap.tb:
            dr, cr = sums.get(normalize(r.name), [0, 0])
            if (dr, cr) != (r.debit, r.credit):
                mism.append(f'{r.name}（試算表 借方{r.debit:,}/貸方{r.credit:,}、仕訳帳 借方{dr:,}/貸方{cr:,}）')
        names = {normalize(r.name) for r in snap.tb}
        for n in sums:
            if n not in names:
                mism.append(f'{n}（試算表にない科目）')
    if mism:
        out.append(_f('TB_JOURNAL_MISMATCH', 'critical', '検証', '試算表と仕訳帳が一致しない科目があります', '、'.join(mism[:10]) + (f' ほか {len(mism) - 10} 科目' if len(mism) > 10 else ''),
                      '同じ時点・同じ期間で出力し直してください（未承認の仕訳の扱いもそろえる）。', 'import'))
    # 残高の検算：期首＋借方−貸方＝期末（通常の向きで）
    bad = []
    for r in snap.tb:
        c = classify(r.name, r.heading)
        debit_normal = c['section'] in ('asset', 'expense') if c['section'] else None
        if debit_normal is None:
            continue
        expect = r.opening + (r.debit - r.credit if debit_normal else r.credit - r.debit)
        contra = c['category'] in ('accumulated_depreciation', 'allowance_bad_debt')
        if contra:
            expect = r.opening + r.credit - r.debit
        if expect != r.closing:
            bad.append(r.name)
    if bad:
        out.append(_f('TB_ROLL', 'warning', '検証', '期首＋借方−貸方が期末と合わない科目があります', '、'.join(bad[:10]), '試算表の向き・期首残高を確認してください。', 'import'))
    if not snap.meta.profile_confirmed:
        out.append(_f('PROFILE_UNCONFIRMED', 'warning', '取込', '取込の列の対応が確認済みの版ではありません', f'版：{snap.meta.profile}', '取込結果の件数・合計を元のソフトの画面と突き合わせてください。', 'import'))
    info = {'counts': snap.counts(), 'tb_debit': tb_dr, 'tb_credit': tb_cr, 'mismatched_accounts': len(mism)}
    return info, out + _tag(snap.warnings, 'import')


# ------------------------------------------------------------------ 決算書の入力
def _kessan_lines(snap: LedgerSnapshot) -> list[TBLine]:
    out = []
    for r in snap.tb:
        c = classify(r.name, r.heading)
        out.append(TBLine(r.name, r.opening, r.closing, c['category'] or '', r.group_hint))
    return out


def _tb_balance(snap: LedgerSnapshot, *names: str) -> Optional[int]:
    keys = {normalize(n) for n in names}
    vals = [r.closing for r in snap.tb if normalize(r.name) in keys]
    return sum(vals) if vals else None


# ------------------------------------------------------------------ 法人税の入力
def _return_input(snap: LedgerSnapshot, s: dict, net_income: int, tax_total: int, finals: dict, interim_all: int) -> ReturnInput:
    prior = s.get('prior', {})
    it = s.get('interim', {})
    payments = []
    for tax, key in (('national', 'national'), ('prefectural', 'pref'), ('municipal', 'muni'), ('enterprise', 'enterprise')):
        amt = prior.get(key, 0)
        if amt:
            payments.append(TaxPayment(tax, 'prior', '前期確定分', opening_unpaid=amt, paid_provision=amt))
    nat_interim = it.get('corporate', 0) + it.get('local_corporate', 0) + it.get('defense', 0)
    for tax, amt in (('national', nat_interim), ('prefectural', it.get('pref', 0)), ('municipal', it.get('muni', 0)),
                     ('enterprise', it.get('enterprise', 0) + it.get('special', 0))):
        if amt:
            # 中間納付は仮払税金で払い、期末に法人税等へ振り替える（＝損金経理による納付）
            payments.append(TaxPayment(tax, 'interim', '当期中間分', accrued=amt, paid_expense=amt))
    ret = s.get('retained_open')
    re_open = _tb_balance(snap, '繰越利益剰余金')
    fin = Financials(net_income=net_income, dividends=s.get('dividends', 0), retained_earnings_open=ret if ret is not None else re_open,
                     retained_earnings_close=None, tax_provision_open=prior.get('provision_open', 0), tax_provision_close=tax_total - interim_all,
                     capital_rows=[ReserveRow('資本金又は出資金', s.get('capital', 0), s.get('capital', 0))])
    if fin.retained_earnings_open is not None:
        fin.retained_earnings_close = fin.retained_earnings_open + net_income - s.get('dividends', 0)
    taxes = TaxInputs(payments=payments, interim_corporate_tax=it.get('corporate', 0), interim_local_corporate_tax=it.get('local_corporate', 0),
                      interim_defense_tax=it.get('defense', 0), provision_charged=tax_total - interim_all,
                      final_prefectural=finals.get('pref'), final_municipal=finals.get('muni'), final_enterprise=finals.get('enterprise'))
    opening = Opening(retained_items=[OpeningRetainedItem(**i) for i in prior.get('retained_items', [])],
                      prior_retained_total=prior.get('prior_retained_total'), prior_unpaid_national=prior.get('national'),
                      losses=[LossCarryforward(date.fromisoformat(l['fy_start']), date.fromisoformat(l['fy_end']), l['amount']) for l in prior.get('losses', [])],
                      losses_confirmed=prior.get('losses_confirmed', False))
    prof = s.get('profile', {})
    return ReturnInput(company_name=snap.company_name, period=Period(snap.period_start, snap.period_end),
                       profile=Profile(capital_end=s.get('capital'), large_corp_subsidiary=prof.get('large_corp_subsidiary', False),
                                       tekiyo_jogai=prof.get('tekiyo_jogai', False)),
                       financials=fin, taxes=taxes, opening=opening)


def _cell(res, key: str) -> int:
    c = res.cells.get(key)
    return (c or {}).get('value') or 0


def _b1_9(res) -> Optional[int]:
    c = res.cells.get('b1:9:value')
    return c['value'] if c else None


# ------------------------------------------------------------------ 本体
def run(snap: LedgerSnapshot, settings: dict[str, Any], adopted: Optional[set[str]] = None,
        attachments: Optional[dict[str, tuple[str, bytes]]] = None) -> Package:
    """全自動で決算・申告パッケージ（ドラフト）を作る。adopted：採用する決算整理の候補ID（None＝すべて採用した前提で計算）。
    attachments：{'review_handoff': (名前, bytes), 'fixed_assets': (名前, bytes)}（設計書 07 U2・U4。照合だけで計算には使わない）。"""
    from . import fixed_assets, handoff
    s = settings
    att = attachments or {}
    validation, findings = validate(snap, s.get('consumption', {}).get('accounting', 'exclusive') == 'exclusive')
    hf, hsum = handoff.check(snap, att.get('review_handoff'), bool(s.get('require_review_handoff', False)))
    fa, fsum = fixed_assets.check(snap, att.get('fixed_assets'))
    findings += _tag(hf, 'handoff') + _tag(fa, 'fixed_assets')
    validation['review_handoff'] = hsum
    validation['fixed_assets'] = fsum
    reg = default_registry()

    # 2 消費税
    cs = s.get('consumption', {})
    tax_lines, unknown, wrong_side = to_tax_lines(snap.journal, snap.settings.get('tax_code_table'))
    if unknown:
        findings.append(_f('TAXCODE_UNKNOWN', 'critical', '消費税', '対応表にない税区分があります', '、'.join(f'{k}（{v} 行）' for k, v in unknown.items()),
                           '税区分の対応表に登録してください（推測では振り分けません）。', 'shohizei'))
    if wrong_side:
        findings.append(_f('TAXCODE_SIDE', 'warning', '消費税', '通常と逆の側に出た税区分があります', f'{wrong_side} 行（取消・振替の可能性。差し引いて計算）。',
                           '内容を確認してください。', 'shohizei'))
    it = s.get('interim', {})
    sz_in = ShohizeiInput(snap.company_name, snap.period_start, snap.period_end, method=cs.get('method', 'general'),
                          accounting=cs.get('accounting', 'exclusive'), sales_calc=cs.get('sales_calc', 'warimodoshi'),
                          purchase_calc=cs.get('purchase_calc', 'warimodoshi'), allocation=cs.get('allocation', ''), lines=tax_lines,
                          interim_national=cs.get('interim_national', 0), interim_local=cs.get('interim_local', 0),
                          niwari=NiwariAnswers(**cs.get('niwari', {})), simplified_base_period_sales=cs.get('simplified_base_period_sales'), simplified_choice=cs.get('simplified_choice'),
                          confirmations=Confirmations(**cs.get('confirmations', {})),
                          book_output_tax=_tb_balance(snap, '仮受消費税', '仮受消費税等'), book_input_tax=_tb_balance(snap, '仮払消費税', '仮払消費税等'),
                          book_interim_paid=(cs.get('interim_national', 0) + cs.get('interim_local', 0)) if cs.get('interim_in_suspense', True) else 0)
    sz = compute_shohizei(sz_in, reg)
    findings += _tag(sz.findings, 'shohizei')
    candidates = list(sz.candidates)

    def adopted_adjs(extra: list[dict]) -> list[KsAdjustment]:
        out = []
        for c in candidates + extra:
            if adopted is None or c['id'] in adopted:
                out.append(KsAdjustment(c['id'], c['title'], c['lines']))
        return out

    # 4 税引前当期純利益（消費税の整理後）
    ks_lines = _kessan_lines(snap)
    pre = build_statements(KessanInput(snap.company_name, '', ks_lines, adopted_adjs([]), retained_includes_ni=s.get('retained_includes_ni')))
    pretax = pre['figures']['pretax_income'] - pre['figures']['income_taxes']  # 試算表に既にある法人税等は戻す
    booked_taxes = pre['figures']['income_taxes']
    if booked_taxes:
        findings.append(_f('TAXES_ALREADY_BOOKED', 'warning', '決算書', '試算表に法人税等が計上済みです', f'{booked_taxes:,} 円。中間納付の振替などの可能性。',
                           '二重計上にならないよう、候補の金額から差し引いて計算しました。内容を確認してください。', 'kessansho'))

    # 5・6 法人税 ⇄ 地方税（所得は法人税等の額に依存しない＝数回で収束。設計書 13）
    interim_all = sum(it.get(k, 0) for k in ('corporate', 'local_corporate', 'defense', 'pref', 'muni', 'enterprise', 'special'))
    rates = LocalRates(**s['local_rates']) if s.get('local_rates') else None
    tax_total, finals, corp, local, incomes = interim_all, {}, None, None, []
    for _ in range(4):
        corp = compute_return(_return_input(snap, s, pretax - tax_total, tax_total, finals, interim_all), reg)
        income = corp.summary['income']
        incomes.append(income)
        local = compute_local_tax(LocalTaxInput(snap.period_start, snap.period_end, _b1_9(corp), income, s.get('capital'), s.get('capital_amount', s.get('capital')),
                                                s.get('employees'), rates=rates, interim_pref=it.get('pref', 0), interim_muni=it.get('muni', 0),
                                                interim_enterprise=it.get('enterprise', 0), interim_special=it.get('special', 0),
                                                income_tax_credit_addback=_cell(corp, 'b4:29:total')), reg)
        ls = local.summary
        new_finals = {'pref': ls.get('pref_due'), 'muni': ls.get('muni_due'), 'enterprise': ls.get('enterprise_due')}
        national = (corp.summary['national_final_total'] or 0) + it.get('corporate', 0) + it.get('local_corporate', 0) + it.get('defense', 0)
        new_total = national + ls.get('pref_total', 0) + ls.get('muni_total', 0) + ls.get('enterprise_total', 0)
        if new_total == tax_total and new_finals == finals:
            break
        tax_total, finals = new_total, new_finals
    if len(set(incomes[1:])) > 1:
        findings.append(_f('INCOME_NOT_STABLE', 'critical', '法人税', '法人税等の額によって所得金額が変わりました', f'所得金額の推移：{incomes}',
                           '税務調整（損金経理した税の扱い）を確認してください。', 'return'))
    # 法人税エンジン単体の「地方税は手入力・作成しない」の指摘は、この流れでは地方税を計算しているので置き換える
    replaced = {'B5_2_LOCAL_MANUAL_PREFECTURAL', 'B5_2_LOCAL_MANUAL_MUNICIPAL', 'B5_2_LOCAL_MANUAL_ENTERPRISE', 'REQ_地方税'}
    findings += _tag([f for f in corp.findings if f['code'] not in replaced], 'corporate') + _tag(local.findings, 'local')
    findings.append(_f('LOCAL_FORMS', 'info', '地方税', '地方税は税額まで計算しました（申告書の様式は作りません）',
                       '法人住民税・事業税・特別法人事業税の税額を、転記表（TKC・eLTAX への入力用）に出します。', '', 'local'))

    # 7 法人税等の候補
    if booked_taxes > interim_all:
        findings.append(_f('TAXES_BOOKED_OVER', 'critical', '決算書', '試算表の法人税等が中間納付額を超えています',
                           f'計上済み {booked_taxes:,}、中間納付 {interim_all:,}。', '計上の内容を確認してください。', 'kessansho'))
    moved = min(booked_taxes, interim_all)  # 中間納付を既に法人税等へ振り替えた分
    tax_cand = {'id': 'tax-accrue', 'title': '法人税、住民税及び事業税の計上', 'pl_effect': -(tax_total - moved),
                'basis': '法人税・地方法人税・防衛特別法人税（別表一）＋住民税・事業税・特別法人事業税（地方税の計算）。中間納付（仮払税金）を振り替え、残りを未払法人税等に',
                'lines': [l for l in [
                    {'side': 'debit', 'account': '法人税、住民税及び事業税', 'amount': tax_total - moved},
                    {'side': 'credit', 'account': '仮払税金', 'amount': interim_all - moved},
                    {'side': 'credit', 'account': '未払法人税等', 'amount': tax_total - interim_all} if tax_total >= interim_all else
                    {'side': 'debit', 'account': '未収還付法人税等', 'amount': interim_all - tax_total}] if l['amount']]}
    if tax_cand['lines']:
        candidates.append(tax_cand)

    # 8 決算書（整理後）
    st = build_statements(KessanInput(snap.company_name, f'{snap.period_start.isoformat()}〜{snap.period_end.isoformat()}', ks_lines, adopted_adjs([]),
                                      dividends=s.get('dividends', 0), shares_issued=s.get('shares_issued'), policies=s.get('policies', {}),
                                      retained_includes_ni=s.get('retained_includes_ni')))
    findings += _tag(st['findings'], 'kessansho')
    # 9 検算：決算書の当期純利益と、法人税の計算に使った当期純利益
    ni_used = pretax - tax_total
    if adopted is None or 'tax-accrue' in (adopted or set()):
        if st['figures']['net_income'] != ni_used:
            findings.append(_f('NI_MISMATCH', 'critical', '検算', '決算書の当期純利益と、法人税の計算に使った当期純利益が違います',
                               f'決算書 {st["figures"]["net_income"]:,}、法人税 {ni_used:,}。', '決算整理の候補の採否を確認してください。', 'kessansho'))
    if adopted is None:
        findings.append(_f('CANDIDATES_ASSUMED', 'warning', '決算整理', '決算整理の候補をすべて採用した前提で計算しています',
                           '、'.join(c['title'] for c in candidates) or 'なし', '候補ごとに採否を確定してください（freee・TKC への登録は人が行います）。', 'kessansho'))
    unreviewed = sorted({r['rule_id'] for r in (corp.rules_used + sz.rules_used + local.rules_used) if r.get('expert_review', '未') == '未'})
    if unreviewed:
        findings.append(_f('EXPERT_REVIEW', 'warning', 'ルール', '専門家のレビューを受けていないルールを使っています', '、'.join(unreviewed),
                           '税理士等が根拠資料と計算を確認してください。', 'rules'))

    findings.sort(key=lambda f: SEV_ORDER[f['severity']])
    rules_used = {r['rule_id'] + '@' + r['version'] for r in corp.rules_used + sz.rules_used + local.rules_used}
    hashes = {'snapshot': snap.fingerprint(), 'settings': hashlib.sha256(json.dumps(s, sort_keys=True, default=str, ensure_ascii=False).encode()).hexdigest(),
              'rules': sorted(rules_used), 'engine': ENGINE_VERSION, 'connector': CONNECTOR_VERSION, 'pipeline': PIPELINE_VERSION,
              'adopted': sorted(adopted) if adopted is not None else 'all',
              'attachments': {k: hashlib.sha256(v[1]).hexdigest() for k, v in sorted(att.items())}}
    hashes['package'] = hashlib.sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest()
    return Package(snap.company_name, snap.period_start.isoformat(), snap.period_end.isoformat(),
                   {'source': snap.meta.source, 'profile': snap.meta.profile, 'profile_confirmed': snap.meta.profile_confirmed,
                    'fetched_at': snap.meta.fetched_at, 'files': snap.meta.files, 'company_id': snap.meta.company_id},
                   validation, sz.to_dict(), corp.to_dict(), local.to_dict(), st, candidates, findings, hashes)
