"""TKC（FXクラウド・OMSクラウド）の CSV からの取込と、TPS9000 への読込用 CSV の出力。

TKC は一般に公開された API がないため、TKC の正式な CSV 入出力（切出し・読込み）を使う（設計書 4）。
列の形は公開資料で確認できないため、列の対応を「版」として持ち、初期値（tkc-fx-provisional-1）は**仮**：
実際の出力（架空データ）で確認するまで、全自動の結果の承認時に「列の対応を確認」の要確認が出る。
"""
from __future__ import annotations

import csv
import io
from datetime import date
from typing import Optional

from .csv_common import now_iso, read_journal, read_tb
from .standard import LedgerSnapshot, SourceMeta
from .taxcodes import TKC_CODE_TABLE

PROFILE = 'tkc-fx-provisional-1'
PROFILE_CONFIRMED = False
# TKC の列名の候補（仮）。既存の取込の候補に足して使う。
TB_ALIASES = {
    'account_name': ['科目名称', '勘定科目名称', '科目'],
    'account_code': ['科目コード', '科目CD'],
    'opening': ['前期繰越', '期首残高', '繰越残高'],
    'debit': ['借方発生', '当期借方', '借方'],
    'credit': ['貸方発生', '当期貸方', '貸方'],
    'closing': ['当期残高', '残高', '期末残高'],
}
JOURNAL_ALIASES = {
    'date': ['伝票日付', '日付', '計上日'],
    'entry_no': ['伝票番号', '仕訳番号'],
    'debit_account': ['借方科目名称', '借方科目名', '借方科目'],
    'credit_account': ['貸方科目名称', '貸方科目名', '貸方科目'],
    'debit_amount': ['借方金額'],
    'credit_amount': ['貸方金額'],
    'debit_tax': ['借方消費税区分', '借方税区分', '借方消費税コード'],
    'credit_tax': ['貸方消費税区分', '貸方税区分', '貸方消費税コード'],
    'debit_partner': ['借方取引先名', '取引先名'],
    'credit_partner': ['貸方取引先名'],
    'memo': ['摘要', '摘要文'],
}


def load(company_name: str, start: date, end: date, files: dict[str, tuple[str, bytes]], settings: Optional[dict] = None) -> LedgerSnapshot:
    tb, metas = [], []
    if 'trial_balance' in files:
        name, raw = files['trial_balance']
        tb, meta = read_tb(name, raw, TB_ALIASES)
        metas.append(meta)
    journal = []
    if 'journal' in files:
        name, raw = files['journal']
        journal, meta = read_journal(name, raw, JOURNAL_ALIASES, ('借方消費税額', '借方税額', '借方消費税'))
        metas.append(meta)
    snap = LedgerSnapshot(company_name, start, end, tb, journal,
                          SourceMeta('tkc_csv', PROFILE, PROFILE_CONFIRMED, now_iso(), start, end, metas), dict(settings or {}))
    snap.settings.setdefault('tax_code_table', TKC_CODE_TABLE)
    if not PROFILE_CONFIRMED:
        snap.warnings.append({'code': 'TKC_PROFILE_PROVISIONAL', 'severity': 'warning', 'category': '取込',
                              'title': 'TKC の CSV の列の対応は仮の版です',
                              'message': f'列の対応（{PROFILE}）は、TKC の実際の出力で確認していません。',
                              'action': '取込結果の件数・合計を TKC の画面の試算表と突き合わせて確認してください。',
                              'targets': [{'type': 'page', 'page': 'import'}]})
    return snap


# ---------------------------------------------------------------- TPS9000（給与計算・年末調整）の読込用 CSV
# 既存の年末調整スキル（OMSクラウド → 給与計算・年調 → 152 で 社員情報 → 扶養情報 → 支給実績等 の順に読込）に合わせた3種。
# 区分コード：性別 1=男性 2=女性、税表区分 1=甲 2=乙（『TKC変換』Excel で確認済み）。その他のコードは仮。
TPS_PROFILE = 'tps9000-provisional-1'
EMPLOYEE_COLS = ['部課番号', '社員番号', '氏名', 'フリガナ', '生年月日', '性別', '税表区分', '入社年月日', '退職年月日', '障害者区分', '寡婦ひとり親区分', '勤労学生']
DEPENDENT_COLS = ['部課番号', '社員番号', '家族番号', '氏名', '続柄', '生年月日', '同居区分', '障害者区分', '控除区分', '所得見積額', '居住者区分']
PAYMENT_COLS = ['部課番号', '社員番号', '支給区分', '支給年月日', '課税支給額', '社会保険料', '源泉所得税']
KIND_CODE = {'specified': '特定', 'elderly': '老人', 'elderly_cohabit_parent': '同居老親', 'general': '一般', 'under16': '年少',
             'specified_relative': '特定親族', 'excluded': '対象外', 'unknown': '要確認'}


def _csv(rows: list[list]) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator='\r\n')
    for r in rows:
        w.writerow(['' if v is None else v for v in r])
    return buf.getvalue().encode('cp932', errors='replace')


def tps9000_files(nencho_input, nencho_result, dept: str = '1', sex: Optional[dict[str, str]] = None) -> dict[str, bytes]:
    """年末調整の入力と結果から、TPS9000 の読込用 CSV（Shift_JIS）を作る。個人番号の列は作らない。"""
    res_by = {r.code: r for r in nencho_result.employees}
    emp_rows, dep_rows, pay_rows = [EMPLOYEE_COLS], [DEPENDENT_COLS], [PAYMENT_COLS]
    for e in nencho_input.employees:
        ss = e.self_status
        emp_rows.append([dept, e.code, e.name, '', e.birth.strftime('%Y/%m/%d'), (sex or {}).get(e.code, ''),
                         '1' if e.tax_column == 'kou' else '2', e.joined_on.strftime('%Y/%m/%d') if e.joined_on else '',
                         e.left_on.strftime('%Y/%m/%d') if e.left_on else '', {'': '0', 'general': '1', 'special': '2'}[ss.disability],
                         '2' if ss.single_parent else ('1' if ss.widow else '0'), '1' if ss.working_student else '0'])
        r = res_by.get(e.code)
        kinds = {d.name: d.kind for d in (r.dependents if r else [])}
        for i, d in enumerate(e.dependents, start=1):
            dep_rows.append([dept, e.code, i, d.name, d.relation, d.birth.strftime('%Y/%m/%d'), '1' if d.cohabit else '0',
                             {'': '0', 'general': '1', 'special': '2'}[d.disability], KIND_CODE.get(kinds.get(d.name, 'unknown'), '要確認'),
                             '' if d.income is None else d.income, '1' if d.resident else '2'])
        for p in e.payments:
            pay_rows.append([dept, e.code, '1' if p.kind == 'salary' else '2', p.paid_on.strftime('%Y/%m/%d'), p.gross, p.social_insurance, p.tax_withheld])
    return {'社員情報.csv': _csv(emp_rows), '扶養情報.csv': _csv(dep_rows), '支給実績.csv': _csv(pay_rows)}
