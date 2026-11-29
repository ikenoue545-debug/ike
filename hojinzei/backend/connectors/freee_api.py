"""freee 公式 API からの取込（読み取りのみ）。

- 送る先は api.freee.co.jp だけ。リダイレクトは追わない。メソッドは GET だけ（この部品には POST・PUT・DELETE を送る関数がない）。
- 事業所IDの許可リスト（allowed_company_ids）が必須。リストにない事業所には1回も送らない（名前の部分一致には頼らない）。
- アクセストークンはこのオブジェクトの中だけに置き、ログ・例外の文・出力に出さない。
- 個人番号らしいキーは応答から捨てる（drop_mynumber_keys）。

使うエンドポイントと項目は freee 公式の OpenAPI（github.com/freee/freee-api-schema、会計 v2020_06_15・人事労務）で確認した（設計書 14）。
"""
from __future__ import annotations

import time
from datetime import date
from typing import Any, Callable, Optional
from urllib.parse import urlsplit

import httpx

from .csv_common import now_iso, read_journal
from .standard import JLine, LedgerSnapshot, SourceMeta, TBRow, drop_mynumber_keys

ALLOWED_HOSTS = {'api.freee.co.jp'}
BASE = 'https://api.freee.co.jp'
PROFILE = 'freee-api-v2020_06_15'

# freee の勘定科目カテゴリー（account_category_name）→ 決算書の表示区分
CATEGORY_GROUP = {
    '現金・預金': 'current_assets', '売上債権': 'current_assets', '有価証券': 'current_assets', '棚卸資産': 'current_assets',
    '他流動資産': 'current_assets', '流動資産': 'current_assets', '有形固定資産': 'tangible', '無形固定資産': 'intangible',
    '投資その他の資産': 'investments', '繰延資産': 'deferred', '仕入債務': 'current_liabilities', 'その他流動負債': 'current_liabilities',
    '流動負債': 'current_liabilities', '固定負債': 'fixed_liabilities', '資本金': 'capital', '新株式申込証拠金': 'capital',
    '資本剰余金': 'capital_surplus', '利益剰余金': 'retained', '自己株式': 'treasury', '自己株式申込証拠金': 'treasury',
    '評価・換算差額等': 'valuation', '新株予約権': 'valuation',
    '売上高': 'sales', '売上原価': 'cogs', '販売管理費': 'sga', '営業外収益': 'non_op_income', '営業外費用': 'non_op_expense',
    '特別利益': 'extra_income', '特別損失': 'extra_loss', '法人税等': 'income_taxes', '法人税等調整額': 'deferred_taxes',
}


class FreeeAccessError(Exception):
    pass


class FreeeClient:
    def __init__(self, token: str, company_id: int, allowed_company_ids: set[int], transport: Optional[httpx.BaseTransport] = None,
                 sleep: Callable[[float], None] = time.sleep):
        if not allowed_company_ids:
            raise FreeeAccessError('事業所IDの許可リストが空です（開発用テスト事業所のIDを設定してください）')
        if company_id not in allowed_company_ids:
            raise FreeeAccessError(f'事業所ID {company_id} は許可リストにありません。送信しませんでした')
        self.company_id = company_id
        self._sleep = sleep
        self._http = httpx.Client(base_url=BASE, headers={'Authorization': f'Bearer {token}', 'Accept': 'application/json'},
                                  follow_redirects=False, timeout=30.0, transport=transport)
        self.calls: list[str] = []  # 呼び出したパス（件数の確認用。トークンや値は入れない）

    def get(self, path: str, params: Optional[dict] = None, service: str = 'accounting', raw: bool = False) -> Any:
        url = ('/hr' if service == 'hr' else '') + path
        full = httpx.URL(BASE + url)
        if full.host not in ALLOWED_HOSTS or full.scheme != 'https':
            raise FreeeAccessError('freee 以外の送信先には送りません')
        params = dict(params or {})
        params.setdefault('company_id', self.company_id)
        if int(params['company_id']) != self.company_id:
            raise FreeeAccessError('別の事業所IDへの送信を止めました')
        self.calls.append(url)
        r = self._http.get(url, params=params)
        if r.is_redirect:
            raise FreeeAccessError('freee の応答がリダイレクトでした。追わずに止めました')
        if r.status_code == 401:
            raise FreeeAccessError('アクセストークンが無効か期限切れです（約6時間で切れます）')
        if r.status_code == 403:
            raise FreeeAccessError('この事業所・この API を使う権限がありません')
        if r.status_code == 429:
            raise FreeeAccessError('freee の API の呼び出し回数の上限に達しました。時間をおいてください')
        if r.status_code >= 400:
            raise FreeeAccessError(f'freee の API がエラーを返しました（{r.status_code}）：{url}')
        if raw:
            return r.content
        body = r.json()
        self._check_company(body)
        return drop_mynumber_keys(body)

    def _check_company(self, body: Any, depth: int = 0) -> None:
        """応答に入っている事業所IDが、頼んだ事業所と同じか確かめる（違えば中身を使わずに止める）。"""
        if depth > 2:
            return
        if isinstance(body, dict):
            cid = body.get('company_id')
            if cid is not None and int(cid) != self.company_id:
                raise FreeeAccessError('freee の応答が別の事業所のものでした。使わずに止めました')
            for v in body.values():
                if isinstance(v, (dict, list)):
                    self._check_company(v, depth + 1)
        elif isinstance(body, list):
            for v in body[:50]:
                self._check_company(v, depth + 1)

    def close(self) -> None:
        self._http.close()


def _tb_rows(balances: list[dict]) -> list[TBRow]:
    out = []
    for b in balances:
        name = b.get('account_item_name')
        if not name or b.get('total_line'):
            continue
        cat = b.get('account_category_name') or ''
        out.append(TBRow(name=name, opening=int(b.get('opening_balance') or 0), debit=int(b.get('debit_amount') or 0),
                         credit=int(b.get('credit_amount') or 0), closing=int(b.get('closing_balance') or 0),
                         heading=cat, group_hint=CATEGORY_GROUP.get(cat) or CATEGORY_GROUP.get(b.get('parent_account_category_name') or '', '')))
    return out


def load_ledger(client: FreeeClient, start: date, end: date, poll_seconds: float = 2.0, max_polls: int = 60) -> LedgerSnapshot:
    co = client.get(f'/api/1/companies/{client.company_id}', {'details': 'true'})['company']
    fy = next((f for f in co.get('fiscal_years') or [] if f.get('start_date') == start.isoformat()), None)
    settings: dict[str, Any] = {'freee_company_name': co.get('display_name') or co.get('name')}
    if fy:
        # tax_account_method：0 税込 / 1 税抜（freee の API リファレンスの値）。tax_method：課税方式。分からなければ人が設定
        settings['freee_fiscal_year'] = {k: fy.get(k) for k in ('tax_method', 'tax_account_method', 'tax_fraction', 'sales_tax_business_code', 'is_closed', 'return_code')}
    tb_params = {'start_date': start.isoformat(), 'end_date': end.isoformat()}
    bs = client.get('/api/1/reports/trial_bs', tb_params)['trial_bs']
    pl = client.get('/api/1/reports/trial_pl', tb_params)['trial_pl']
    tb = _tb_rows(bs.get('balances') or []) + _tb_rows(pl.get('balances') or [])
    # 仕訳帳：非同期のダウンロード（受付 → 状態の確認 → 取得）
    req = client.get('/api/1/journals', {'download_type': 'generic_v2', 'encoding': 'utf-8', 'start_date': start.isoformat(), 'end_date': end.isoformat()})
    jid = req['journals']['id']
    for _ in range(max_polls):
        st = client.get(f'/api/1/journals/reports/{jid}/status')['journals']
        if st.get('status') == 'uploaded':
            break
        if st.get('status') == 'failed':
            raise FreeeAccessError('freee で仕訳帳の作成に失敗しました')
        client._sleep(poll_seconds)
    else:
        raise FreeeAccessError('仕訳帳の作成が時間内に終わりませんでした')
    raw = client.get(f'/api/1/journals/reports/{jid}/download', raw=True)
    journal, jmeta = read_journal('freee_journal_generic_v2.csv', raw)
    name = settings['freee_company_name'] or ''
    snap = LedgerSnapshot(name, start, end, tb, journal,
                          SourceMeta('freee_api', PROFILE, True, now_iso(), start, end, [jmeta], company_id=client.company_id), settings)
    if 'テスト' not in name:
        snap.warnings.append({'code': 'FREEE_NOT_TEST_COMPANY', 'severity': 'warning', 'category': '取込', 'title': '事業所名に「テスト」が含まれていません',
                              'message': '許可リストにある事業所ですが、開発・検証は開発用テスト事業所で行う決まりです。', 'action': '事業所を確認してください。',
                              'targets': [{'type': 'page', 'page': 'import'}]})
    up = [r.get('message') for r in (bs.get('up_to_date_reasons') or []) if r]
    if bs.get('up_to_date') is False or up:
        snap.warnings.append({'code': 'FREEE_TB_NOT_UP_TO_DATE', 'severity': 'warning', 'category': '取込', 'title': 'freee の試算表が最新でない可能性があります',
                              'message': '、'.join(m for m in up if m) or 'up_to_date=false', 'action': '時間をおいて取り込み直してください。',
                              'targets': [{'type': 'page', 'page': 'import'}]})
    return snap


# ---------------------------------------------------------------- 人事労務：年末調整の入力
REL = {'spouse': '配偶者', 'father': '父', 'mother': '母', 'child': '子', 'grandchild': '孫', 'grandfather': '祖父', 'grandmother': '祖母',
       'father_in_law': '義父', 'mother_in_law': '義母', 'grandfather_in_law': '義祖父', 'grandmother_in_law': '義祖母', 'senior_brother': '兄',
       'junior_brother': '弟', 'senior_sister': '姉', 'junior_sister': '妹', 'great_grandfather': '曽祖父', 'great_grandmother': '曽祖母',
       'spouses_child': '配偶者の子', 'other': 'その他'}
ASCENDANT = {'father', 'mother', 'grandfather', 'grandmother', 'father_in_law', 'mother_in_law', 'grandfather_in_law', 'grandmother_in_law',
             'great_grandfather', 'great_grandmother'}
DIS = {'na': '', 'general': 'general', 'heavy': 'special'}


def _d(s: Optional[str]) -> Optional[date]:
    return date.fromisoformat(s[:10]) if s else None


def load_nencho(client: FreeeClient, year: int, limit: int = 100):
    """freee人事労務の年末調整のデータ（従業員・扶養・保険料・前職・支給の合計）から、年末調整の入力を作る。"""
    from taxengine.nencho import Dependent, Employee, Insurance, NenchoInput, Payment, PriorJob, SelfStatus, Spouse
    emps, offset = [], 0
    while True:
        page = client.get(f'/api/v1/yearend_adjustments/{year}/employees', {'year': year, 'limit': limit, 'offset': offset}, service='hr')
        emps += page.get('employees') or []
        offset += limit
        if offset >= int(page.get('total_count') or 0):
            break
    out = []
    for e in emps:
        if e.get('is_not_adjust'):
            continue
        d = client.get(f'/api/v1/yearend_adjustments/{year}/employees/{e["employee_id"]}', {'year': year}, service='hr')
        em = d.get('employee') or {}
        pb = d.get('payroll_and_bonus') or {}
        gross = sum(int(pb.get(k) or 0) for k in ('fixed_payroll', 'fixed_bonus', 'unentered_payroll_amount', 'unentered_bonus_amount'))
        social = sum(int(pb.get(k) or 0) for k in ('fixed_payroll_deduction', 'fixed_bonus_deduction', 'unentered_payroll_deduction_amount', 'unentered_bonus_deduction_amount'))
        tax = sum(int(pb.get(k) or 0) for k in ('fixed_payroll_income_tax', 'fixed_bonus_income_tax', 'unentered_payroll_income_tax_amount', 'unentered_bonus_income_tax_amount'))
        spouse, deps = None, []
        for dp in d.get('dependents') or []:
            if dp.get('social_insurance_and_tax_dependent') == 'social_insurance_only':
                continue
            nm = f'{dp.get("last_name") or ""} {dp.get("first_name") or ""}'.strip()
            birth = _d(dp.get('birth_date'))
            if birth is None:
                continue
            if dp.get('relationship') == 'spouse':
                spouse = Spouse(nm, birth, dp.get('income'), DIS.get(dp.get('disability_type') or 'na', ''), dp.get('residence_type') == 'live_in',
                                dp.get('residence_type') != 'non_resident')
                continue
            if dp.get('social_insurance_and_tax_dependent') == 'not_dependent' and (dp.get('income') or 0) > 1_230_000:
                continue
            reason = {'study_abroad': 'study', 'handicapped': 'disabled', 'over_38_man': 'remit38'}.get(dp.get('non_resident_dependents_reason') or '')
            deps.append(Dependent(nm, REL.get(dp.get('relationship'), 'その他'), birth, dp.get('income'), dp.get('residence_type') == 'live_in',
                                  DIS.get(dp.get('disability_type') or 'na', ''), dp.get('residence_type') != 'non_resident',
                                  dp.get('relationship') in ASCENDANT, reason))
        ins = Insurance()
        for i in d.get('insurances') or []:
            amt, cat, no = int(i.get('amount') or 0), i.get('category'), i.get('new_or_old')
            if cat == 'life':
                if no == 'old':
                    ins.life_old_general += amt
                else:
                    ins.life_new_general += amt
            elif cat == 'care':
                ins.life_new_care += amt
            elif cat == 'pension':
                if no == 'old':
                    ins.life_old_pension += amt
                else:
                    ins.life_new_pension += amt
            elif cat == 'earthquake':
                ins.quake += amt
            elif cat == 'old_long_term_non_life':
                ins.quake_old_long_term += amt
            elif i.get('type') == 'social_insurance':
                ins.social_declared += amt
            elif cat in ('sema', 'idc', 'cdc', 'dsma'):
                ins.small_business_mutual += amt
        pj = d.get('previous_job') or {}
        prior = [PriorJob(pj.get('company_name') or '前職', int(pj.get('income') or 0), int(pj.get('deduction') or 0), int(pj.get('withholding_tax_amount') or 0))] \
            if pj.get('income') else []
        birth = _d(em.get('birth_date'))
        if birth is None:
            raise FreeeAccessError(f'社員番号 {em.get("num")} の生年月日が取れません')
        out.append(Employee(
            code=str(em.get('num') or e.get('num') or e['employee_id']), name=f'{em.get("last_name") or ""} {em.get("first_name") or ""}'.strip(),
            birth=birth, tax_column={'kou': 'kou'}.get(em.get('payer_type') or '', 'otsu'),
            resident=True,  # 外国籍は非居住者を意味しない。非居住者は年末調整の対象外として人が除く
            payments=[Payment(date(year, 12, 31), 'salary', gross, social, tax)],  # freee の年調画面の合計（支給ごとの明細は給与明細 API）
            prior_jobs=prior, other_income=int(em.get('all_other_income') or 0),
            self_status=SelfStatus(DIS.get(em.get('disability_type') or 'na', ''), em.get('widow_type') == 'widow', em.get('widow_type') == 'one_parent',
                                   bool(em.get('is_working_student'))),
            spouse=spouse, dependents=deps, insurance=ins, housing_loan_credit=int(d.get('housing_loan_deduction') or 0),
            joined_on=_d(em.get('entry_date')), left_on=_d(em.get('retire_date'))))
    return NenchoInput(year, '', out)
