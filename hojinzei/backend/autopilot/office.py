"""事務所の自動運転（設計書 07 §2.1 U1）：登録簿の全顧問先について、置き場所の資料から決算パッケージを作り、期限ボードを出す。

- 外部への送信：freee API を選んだ顧問先だけ、許可リストの事業所 ID に GET（connectors.freee_api）。ほかは送らない
- 入力（資料の中身・設定・登録簿の行・版）が前回と同じなら作り直さない。承認済みのパッケージの資料が変わったら、新しいパッケージを作り
  「承認後に資料が変わった」と出す（承認は引き継がない）
- パッケージの作成者は「自動作成」。承認は画面でレビュー担当者・管理者が行う（PR #6 と同じ条件）
"""
from __future__ import annotations

import hashlib
import json
import re
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Optional

from app.services.importer import ImportErrorJa
from connectors import freee_csv, tkc_csv
from connectors.standard import CONNECTOR_VERSION, MYNUMBER_HEADER, MyNumberRejected, _digits12

from .deadlines import Calendar, fiscal_year, period_end
from .kessan import PIPELINE_VERSION, run

OFFICE_VERSION = '1.0.0'
AUTOPILOT_PREPARER = 'autopilot（自動作成）'
STATUS_LABEL = {
    'waiting': '資料待ち', 'import_error': '取込エラー', 'critical': '重大エラー', 'review': '確認待ち', 'ready': '承認待ち',
    'approved': '承認済み', 'changed_after_approval': '承認後に資料が変わった', 'not_applicable': '対象外',
}
STATUS_ORDER = ['import_error', 'changed_after_approval', 'critical', 'review', 'ready', 'waiting', 'approved', 'not_applicable']
_CODE = re.compile(r'^[A-Za-z0-9_-]{1,32}$')
KINDS = {
    'freee': [('journal', ('仕訳帳',)), ('trial_bs', ('貸借対照表',)), ('trial_pl', ('損益計算書',))],
    'tkc': [('journal', ('仕訳',)), ('trial_balance', ('残高試算表', '合計残高試算表', '試算表'))],
}
REQUIRED = {'freee': ('journal', 'trial_bs', 'trial_pl'), 'tkc': ('journal', 'trial_balance')}
EXTRA = [('review_handoff', ('決算への引継ぎ',), '.json'), ('fixed_assets', ('固定資産',), '.csv')]


class RegistryError(ValueError):
    pass


# ---------------------------------------------------------------- 登録簿
def _inside(base: Path, rel: Optional[str], what: str) -> Optional[Path]:
    if not rel:
        return None
    p = (base / rel).resolve()
    if base.resolve() not in (p, *p.parents):
        raise RegistryError(f'{what}：登録簿のフォルダの外は指定できません（{rel}）')
    return p


def _scan_mynumber(o: Any, path: str = '') -> None:
    if isinstance(o, dict):
        for k, v in o.items():
            if MYNUMBER_HEADER.search(unicodedata.normalize('NFKC', str(k))):
                raise MyNumberRejected(f'登録簿の {path}{k}：個人番号の項目は持てません')
            _scan_mynumber(v, f'{path}{k}.')
    elif isinstance(o, list):
        for i, v in enumerate(o):
            _scan_mynumber(v, f'{path}{i}.')
    elif _digits12(o):
        raise MyNumberRejected(f'登録簿の {path.rstrip(".")}：12桁の番号（個人番号・法人番号の可能性）は持てません')


@dataclass
class Client:
    code: str
    name: str
    software: str  # freee | tkc
    source: str  # freee_csv | tkc_csv | freee_api
    fiscal_end: str
    settings_path: Path
    inbox: Path
    raw: dict
    freee_company_id: Optional[int] = None
    base: Path = Path('.')

    @property
    def deadlines_cfg(self) -> dict:
        return self.raw.get('deadlines', {})


def load_registry(path: Path) -> list[Client]:
    path = Path(path)
    try:
        raw = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError) as e:
        raise RegistryError(f'登録簿を読めません：{e}')
    if raw.get('schema') != 'hojinzei-office/1':
        raise RegistryError('登録簿の schema は hojinzei-office/1 です')
    _scan_mynumber(raw)
    base = path.parent
    out, seen = [], set()
    for i, c in enumerate(raw.get('clients', [])):
        code = str(c.get('code', ''))
        if not _CODE.match(code) or code in seen:
            raise RegistryError(f'{i + 1}件目：顧問先コードが不正か重複しています（英数字・-・_ の32文字まで）')
        seen.add(code)
        sw = c.get('software')
        src = c.get('source') or ('freee_csv' if sw == 'freee' else 'tkc_csv')
        if sw not in ('freee', 'tkc') or src not in ('freee_csv', 'tkc_csv', 'freee_api') or (sw == 'tkc') != (src == 'tkc_csv'):
            raise RegistryError(f'{code}：software と source の組合せが不正です')
        if src == 'freee_api' and not isinstance(c.get('freee_company_id'), int):
            raise RegistryError(f'{code}：freee API には freee_company_id（許可リストに入れる事業所 ID）が必要です')
        out.append(Client(code, str(c.get('name', code)), sw, src, str(c.get('fiscal_end', '')),
                          _inside(base, c.get('settings'), f'{code} の設定'), _inside(base, c.get('inbox') or code, f'{code} の置き場所'),
                          c, c.get('freee_company_id'), base))
    return out


# ---------------------------------------------------------------- 置き場所
def scan_inbox(client: Client) -> tuple[dict[str, Path], list[str]]:
    """置き場所のファイルを種類ごとに振り分ける。同じ種類が2つ以上なら、どれを使うか決めずに止める（理由を返す）。"""
    found: dict[str, list[Path]] = {}
    problems: list[str] = []
    if not client.inbox or not client.inbox.is_dir():
        return {}, []
    root = client.inbox.resolve()
    for p in sorted(client.inbox.iterdir()):
        if p.name.startswith(('.', '~$')):
            continue
        # リンク（シンボリックリンク・ジャンクション）は、置き場所の外を読まないように使わない（会議②#4）
        try:
            real = p.resolve(strict=True)
        except (OSError, RuntimeError):
            continue
        if p.is_symlink() or real.parent != root or not real.is_file():
            if p.is_symlink() or (p.exists() and real.parent != root):
                problems.append(f'{p.name}：リンク（ショートカット）は使えません。ファイルそのものを置き場所に入れてください')
            continue
        n = unicodedata.normalize('NFKC', p.name)
        kind = None
        for k, words, ext in EXTRA:
            if p.suffix.lower() == ext and any(w in n for w in words):
                kind = k
        if kind is None and p.suffix.lower() in ('.csv', '.txt'):
            for k, words in KINDS[client.software]:
                if any(w in n for w in words):
                    kind = k
                    break
        if kind:
            found.setdefault(kind, []).append(p)
    out = {}
    for k, ps in found.items():
        if len(ps) > 1:
            problems.append(f'同じ種類の資料が {len(ps)} 個あります（{"、".join(p.name for p in ps)}）。古いものを置き場所から外してください')
        else:
            out[k] = ps[0]
    return out, problems


def input_hash(client: Client, files: dict[str, Path], settings_raw: bytes, fy: tuple[date, date]) -> str:
    h = hashlib.sha256()
    for part in (OFFICE_VERSION, PIPELINE_VERSION, CONNECTOR_VERSION, fy[0].isoformat(), fy[1].isoformat(),
                 json.dumps(client.raw, sort_keys=True, ensure_ascii=False)):
        h.update(part.encode() + b'\0')
    h.update(hashlib.sha256(settings_raw).digest())
    for k in sorted(files):
        h.update(k.encode() + b'\0' + hashlib.sha256(files[k].read_bytes()).digest())
    return h.hexdigest()


# ---------------------------------------------------------------- 保存先
class FileStore:
    """パッケージの記録（画面の API と同じ形：{'meta': …, 'package': …}）と、顧問先ごとの前回の状態。"""

    def __init__(self, packages_dir: Path, state_dir: Path):
        self.packages_dir, self.state_dir = Path(packages_dir), Path(state_dir)
        self.packages_dir.mkdir(parents=True, exist_ok=True)
        self.state_dir.mkdir(parents=True, exist_ok=True)

    def load(self, pid: str) -> Optional[dict]:
        if not re.fullmatch(r'[0-9a-f]{32}', pid or ''):
            return None
        p = self.packages_dir / f'{pid}.json'
        return json.loads(p.read_text(encoding='utf-8')) if p.exists() else None

    def save(self, pid: str, rec: dict) -> None:
        (self.packages_dir / f'{pid}.json').write_text(json.dumps(rec, ensure_ascii=False, default=str), encoding='utf-8')

    def state(self, code: str) -> dict:
        p = self.state_dir / f'{code}.json'
        return json.loads(p.read_text(encoding='utf-8')) if p.exists() else {}

    def set_state(self, code: str, st: dict) -> None:
        (self.state_dir / f'{code}.json').write_text(json.dumps(st, ensure_ascii=False, default=str, indent=1), encoding='utf-8')


# ---------------------------------------------------------------- 1社
def _snapshot(client: Client, fy: tuple[date, date], files: dict[str, Path], freee_token: Optional[str], freee_factory):
    def b(k):
        return (files[k].name, files[k].read_bytes())
    if client.source == 'freee_csv':
        return freee_csv.load(client.name, fy[0], fy[1], {k: b(k) for k in ('trial_bs', 'trial_pl', 'journal') if k in files})
    if client.source == 'tkc_csv':
        return tkc_csv.load(client.name, fy[0], fy[1], {k: b(k) for k in ('trial_balance', 'journal') if k in files})
    from connectors import freee_api
    if not freee_token:
        raise ImportErrorJa('freee API のトークンがありません（環境変数 FREEE_ACCESS_TOKEN）')
    client_obj = (freee_factory or freee_api.FreeeClient)(freee_token, client.freee_company_id, {client.freee_company_id})
    return freee_api.load_ledger(client_obj, fy[0], fy[1])


def _status_of(pkg: dict) -> str:
    if pkg.get('status') == 'approved':
        return 'approved'
    c = pkg['counts']
    if c['critical']:
        return 'critical'
    return 'review' if c['warning'] else 'ready'


def _next_action(status: str, row: dict) -> str:
    return {
        'waiting': '置き場所に資料（' + '・'.join(row.get('missing', [])) + '）を入れてください',
        'import_error': '資料を出力し直して置き場所を入れ替えてください：' + (row.get('error') or ''),
        'critical': '重大エラーを直してください（パッケージを開いて確認リストの上から）',
        'review': f'要確認 {row.get("warning", 0)} 件を確認して、レビュー担当者が承認してください',
        'ready': 'レビュー担当者が承認してください',
        'approved': '申告書ソフトへの転記・提出（人）',
        'changed_after_approval': '承認したあとに資料が変わりました。新しいパッケージを確認し直してください',
        'not_applicable': row.get('note', ''),
    }[status]


def run_client(client: Client, today: date, store: FileStore, freee_token: Optional[str] = None, freee_factory=None,
               cal: Optional[Calendar] = None) -> dict:
    cal = cal or Calendar(on=today)
    row: dict[str, Any] = {'code': client.code, 'name': client.name, 'software': client.software, 'source': client.source,
                           'staff': client.raw.get('staff', '')}
    row['uncertain'] = []
    try:
        cp = client.raw.get('current_period')
        if cp:
            fy = (date.fromisoformat(cp['start']), date.fromisoformat(cp['end']))
            if fy[1] < fy[0] or (fy[1] - fy[0]).days > 366:
                raise ValueError('current_period の期間が不正です（1年を超える・逆転）')
        else:
            fy = fiscal_year(client.fiscal_end, today)
            row['uncertain'].append('事業年度を決算月から推定しました（設立初年度・決算期の変更なら登録簿の current_period を指定してください）')
    except (ValueError, KeyError, TypeError) as e:
        row.update(status='import_error', error=f'事業年度を決められません：{e}')
        return _finish(row)
    row['period_start'], row['period_end'] = fy[0].isoformat(), fy[1].isoformat()
    deadlines = cal.final_returns(fy[1], client.raw.get('extensions'))
    nxt_start = fy[1] + timedelta(days=1)  # 中間申告は、今の（決算後の）事業年度の分
    nxt_end = period_end(nxt_start, 12)
    pr = client.raw.get('prior_year') or {}
    deadlines += cal.interim(nxt_start, nxt_end, pr.get('corporate_tax'), pr.get('months', 12), pr.get('consumption_tax_national'),
                             bool(pr.get('voluntary_consumption_interim', False)))
    deadlines.sort(key=lambda d: d.due)
    row['deadlines'] = [d.to_dict() for d in deadlines]
    final = next(d for d in deadlines if d.kind == 'final_corporate')
    row['due'] = final.due
    row['days_left'] = (date.fromisoformat(final.due) - today).days
    upcoming = [d for d in deadlines if date.fromisoformat(d.due) >= today]
    row['next_deadline'] = upcoming[0].to_dict() if upcoming else None
    ft = client.raw.get('filed_through')
    if ft and fy[1] <= date.fromisoformat(ft):
        row.update(status='not_applicable', note=f'{ft} までの事業年度は申告済み（登録簿の filed_through）。次の決算は期末後に作ります')
        return _finish(row)
    if client.source == 'freee_api':
        allowed = {int(x) for x in re.findall(r'\d+', __import__('os').environ.get('HOJINZEI_FREEE_TEST_COMPANIES', ''))}
        if client.freee_company_id not in allowed:
            row.update(status='import_error', error='freee API で取得できるのは、環境変数 HOJINZEI_FREEE_TEST_COMPANIES に入れた開発用テスト事業所だけです')
            return _finish(row)

    prev = store.state(client.code)
    try:
        if client.settings_path is None or not client.settings_path.exists():
            raise ImportErrorJa('顧問先の設定（settings）がありません')
        settings_raw = client.settings_path.read_bytes()
        settings = json.loads(settings_raw.decode('utf-8'))
        _scan_mynumber(settings)
        files, problems = scan_inbox(client)
        if problems:
            raise ImportErrorJa('；'.join(problems))
        missing = [k for k in REQUIRED[client.software] if k not in files] if client.source != 'freee_api' else []
        if missing:
            labels = {'journal': '仕訳帳', 'trial_bs': '試算表（貸借対照表）', 'trial_pl': '試算表（損益計算書）', 'trial_balance': '残高試算表'}
            row.update(status='waiting', missing=[labels[m] for m in missing])
            prev_pkg = store.load(prev.get('package_id', '')) if prev.get('package_id') else None
            if prev_pkg and prev.get('period_end') == row['period_end']:
                row['package_id'] = prev['package_id']
            return _finish(row)
        ih = input_hash(client, files, settings_raw, fy)
        if client.source == 'freee_api':
            ih = hashlib.sha256((ih + '|api|' + today.isoformat()).encode()).hexdigest()  # API は毎日取り直す
        row['input_hash'] = ih
        rec = store.load(prev['package_id']) if prev.get('input_hash') == ih and prev.get('package_id') else None
        if rec is None:
            snap = _snapshot(client, fy, files, freee_token, freee_factory)
            attachments = {k: (files[k].name, files[k].read_bytes()) for k, _, _ in EXTRA if k in files}
            adopted = set(settings.pop('adopted_candidates', []) or []) or None
            pkg = run(snap, settings, adopted, attachments=attachments).to_dict()
            pid = uuid.uuid4().hex
            rec = {'meta': {'id': pid, 'preparer_id': None, 'preparer': AUTOPILOT_PREPARER, 'source': client.source, 'company': client.name,
                            'client_code': client.code, 'input_hash': ih, 'created_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
                            'supersedes': prev.get('package_id')}, 'package': pkg}
            store.save(pid, rec)
            row['rebuilt'] = True
            prev_rec = store.load(prev.get('package_id', '')) if prev.get('package_id') else None
            if prev.get('period_end') == row['period_end']:
                if prev_rec and prev_rec['package'].get('status') == 'approved':
                    row['changed_after_approval'] = prev['package_id']
                elif prev.get('changed_after_approval'):  # 承認後に変わり、まだ承認し直していないうちにまた変わった
                    row['changed_after_approval'] = prev['changed_after_approval']
        else:
            row['rebuilt'] = False
            pid = prev['package_id']
            row['changed_after_approval'] = prev.get('changed_after_approval')
        pkg = rec['package']
        row['package_id'] = pid
        row.update(critical=pkg['counts']['critical'], warning=pkg['counts']['warning'], info=pkg['counts']['info'],
                   package_hash=pkg['hashes']['package'], net_income=pkg['statements']['figures'].get('net_income'),
                   tax_total=next((c['pl_effect'] for c in pkg['candidates'] if c['id'] == 'tax-accrue'), None))
        status = _status_of(pkg)
        if row.get('changed_after_approval') and status != 'approved':
            status = 'changed_after_approval'
        row['status'] = status
        handoff = next((f for f in pkg['findings'] if f['code'].startswith('HANDOFF_')), None)
        if handoff:
            row['review_handoff'] = {'code': handoff['code'], 'severity': handoff['severity'], 'title': handoff['title']}
    except MyNumberRejected as e:
        row.update(status='import_error', error=str(e))
    except (ImportErrorJa, KeyError, ValueError, OSError) as e:
        row.update(status='import_error', error=f'{type(e).__name__ if not isinstance(e, ImportErrorJa) else ""}{e}'.strip())
    finally:
        if row.get('status') == 'import_error':
            # 読めなかった回は、前回のパッケージとの結び付き（承認後の変更の判定に使う）を消さない
            if prev:
                store.set_state(client.code, {**prev, 'last_error': row.get('error'), 'run_at': datetime.now(timezone.utc).isoformat(timespec='seconds')})
        elif row.get('status') and row['status'] != 'waiting':
            store.set_state(client.code, {k: row.get(k) for k in ('package_id', 'input_hash', 'status', 'period_end', 'changed_after_approval')}
                            | {'run_at': datetime.now(timezone.utc).isoformat(timespec='seconds')})
    return _finish(row)


def _finish(row: dict) -> dict:
    row['status_label'] = STATUS_LABEL[row['status']]
    row['next_action'] = _next_action(row['status'], row)
    return row


def run_nencho_task(client: Client, today: date) -> Optional[dict]:
    """年末調整の行（決算とは別のタスク。会議①#15）。入力があるときだけ計算する。日付だけで自動実行しない。"""
    cfg = client.raw.get('nencho')
    if not cfg:
        return None
    from . import nencho_after
    from .nencho import input_from_json, run_nencho
    row: dict[str, Any] = {'code': client.code, 'name': client.name, 'task': 'nencho', 'staff': client.raw.get('staff', '')}
    try:
        p = _inside(client.base, cfg.get('input'), f'{client.code} の年調の入力') if cfg.get('input') else None
    except RegistryError as e:
        row.update(status='import_error', error=str(e))
        return _finish_n(row)
    if p is None or not p.exists():
        row.update(status='waiting', missing=['年末調整の入力（扶養控除等申告書・保険料控除申告書などから作ったもの）'])
        return _finish_n(row)
    try:
        raw_bytes = p.read_bytes()
        raw = json.loads(raw_bytes.decode('utf-8-sig'))
        res = run_nencho(input_from_json(raw))
        files = res.pop('files')
        res = json.loads(json.dumps(res, ensure_ascii=False, default=str))
        after = nencho_after.run(raw, res, cfg.get('withholding_special'))
    except MyNumberRejected as e:
        row.update(status='import_error', error=str(e))
        return _finish_n(row)
    except (KeyError, ValueError, TypeError) as e:
        row.update(status='import_error', error=f'年調の入力を読めません：{e}')
        return _finish_n(row)
    crit = sum(1 for e in res['employees'] for f in e['findings'] if f['severity'] == 'critical') + sum(1 for f in after['findings'] if f['severity'] == 'critical')
    warn = sum(1 for e in res['employees'] for f in e['findings'] if f['severity'] == 'warning') + sum(1 for f in after['findings'] if f['severity'] == 'warning')
    cal = Calendar(on=today)
    dls = cal.year_end(res['year'], bool(after['payment']['withholding_special']))
    row.update(year=res['year'], totals=res['totals'], after={k: after[k] for k in ('legal_records_salary', 'salary_report', 'payment', 'rule')},
               critical=crit, warning=warn, deadlines=[d.to_dict() for d in dls], due=min(d.due for d in dls),
               finalized_on=cfg.get('finalized_on'), status='critical' if crit else ('review' if warn else 'ready'))
    # 確定の照合（会議②#2）：入力・計算の結果・ルールの版のハッシュを「確認番号」とし、確定したときの番号（登録簿 nencho.finalized_hash）と比べる
    nh = nencho_hash(raw_bytes, res, after)
    row['nencho_hash'] = nh
    fh = str(cfg.get('finalized_hash') or '').strip().lower()
    if cfg.get('finalized_on'):
        if not fh:
            row['status'] = 'review'
            row['finalize_problem'] = 'no_hash'
        elif len(fh) < 12 or not re.fullmatch(r'[0-9a-f]+', fh):
            row['status'] = 'review'
            row['finalize_problem'] = 'bad_hash'
        elif nh.startswith(fh):
            row['status'] = 'approved'
        else:
            row['status'] = 'changed_after_approval'
    row['days_left'] = (date.fromisoformat(row['due']) - today).days
    row['_files'] = files
    row['_result'] = res
    row['_after'] = after
    return _finish_n(row)


def nencho_hash(raw_bytes: bytes, res: dict, after: dict) -> str:
    """年調の確認番号：入力のファイル・計算の結果・後工程の集計（ルールの版を含む）・この仕組みの版のハッシュ。"""
    h = hashlib.sha256()
    h.update(OFFICE_VERSION.encode() + b'\0' + hashlib.sha256(raw_bytes).digest())
    h.update(json.dumps({'result': res, 'after': {k: v for k, v in after.items() if k != 'findings'}}, sort_keys=True, ensure_ascii=False, default=str).encode())
    return h.hexdigest()


def _finish_n(row: dict) -> dict:
    row['status_label'] = {'waiting': '入力待ち', 'import_error': '取込エラー', 'critical': '重大エラー', 'review': '確認待ち', 'ready': '計算済み（確認待ち）',
                           'approved': '年調確定済み', 'changed_after_approval': '確定後に入力が変わった'}[row['status']]
    short = (row.get('nencho_hash') or '')[:16]
    if row.get('finalize_problem'):
        row['status_label'] = '確定の記録が不完全'
        row['next_action'] = (f'確定したときの確認番号を登録簿の nencho.finalized_hash に書いてください（今の確認番号：{short}。12桁以上）。'
                              '書くまでは確定済みとして扱いません')
        return row
    row['next_action'] = {'waiting': '年調の入力を置いてください', 'import_error': row.get('error', ''), 'critical': '年末調整の重大エラーを直してください',
                          'review': f'要確認 {row.get("warning", 0)} 件を確認し、TPS9000 への取込・源泉徴収票の確定（人）',
                          'ready': f'TPS9000 への取込・源泉徴収票の確定（人）。確定したら確定日と確認番号（{short}）を登録簿に書く',
                          'approved': '法定調書合計表・給与支払報告書の提出、1月の納付（人）',
                          'changed_after_approval': f'確定したあとに年調の入力か計算が変わりました。差分を確かめて確定し直し、確認番号（{short}）を登録簿に書き直してください'}[row['status']]
    return row


def run_office(registry: Path, store: FileStore, today: Optional[date] = None, freee_token: Optional[str] = None,
               freee_factory=None, only: Optional[set[str]] = None, on_progress: Optional[Callable[[dict], None]] = None) -> dict:
    today = today or date.today()
    clients = load_registry(registry)
    cal = Calendar(on=today)
    rows, nencho_rows = [], []
    for c in clients:
        if only and c.code not in only:
            continue
        try:
            r = run_client(c, today, store, freee_token, freee_factory, cal)
        except Exception as e:  # 1社の想定外の失敗で、ほかの顧問先を止めない
            r = _finish({'code': c.code, 'name': c.name, 'software': c.software, 'source': c.source, 'staff': c.raw.get('staff', ''),
                         'uncertain': [], 'status': 'import_error', 'error': f'想定外のエラー（{type(e).__name__}）。開発者に連絡してください'})
        rows.append(r)
        if on_progress:
            on_progress(r)
        n = run_nencho_task(c, today)
        if n:
            nencho_rows.append(n)
            if on_progress:
                on_progress(n)
    rows.sort(key=lambda r: (STATUS_ORDER.index(r['status']), r.get('due') or '9999', r['code']))
    counts = {s: sum(1 for r in rows if r['status'] == s) for s in STATUS_ORDER}
    soon = sorted(({**d, 'code': r['code'], 'name': r['name']} for r in rows + nencho_rows for d in r.get('deadlines', [])
                   if 0 <= (date.fromisoformat(d['due']) - today).days <= 60), key=lambda d: d['due'])
    return {'schema': 'hojinzei-office-board/1', 'today': today.isoformat(), 'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
            'office_version': OFFICE_VERSION, 'deadline_rule': cal.rule.ref, 'deadline_rule_expert_review': cal.rule.expert_review,
            'counts': counts, 'clients': rows, 'nencho': nencho_rows, 'upcoming': soon,
            'notes': ['期限は登録簿の指定（延長の特例・届出・前期の税額）から計算した目安です。期限のルールは専門家レビュー未です',
                      '承認は確認の記録です。申告書の提出・納付・会計ソフトへの登録は人が行います']}
