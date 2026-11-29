"""決算・申告の全自動化（設計書 05）。会計データ（freee/TKC の CSV）から決算書・消費税・法人税・地方税のドラフトと確認リストを作る。

外部への確定操作（申告の提出、会計ソフトへの仕訳登録、TPS9000 への取込）はここでは行わない。承認は「確認した」記録だけ。
freee API の取得は CLI（python -m autopilot）でだけ行い、この API はアップロードされたファイルだけを扱う。
"""
from __future__ import annotations

import json
import re
import uuid
from datetime import date
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from autopilot import approval, outputs
from autopilot.kessan import run
from autopilot.nencho import input_from_json, run_nencho
from connectors import freee_csv, tkc_csv
from connectors.standard import MyNumberRejected

from .. import audit
from ..models import User
from ..security import current_user, get_db, require_role

router = APIRouter(prefix='/autopilot')
SAMPLES = Path(__file__).resolve().parents[3] / 'samples' / 'autopilot'
_ID = re.compile(r'^[0-9a-f]{32}$')


def _store(request: Request) -> Path:
    p = request.app.state.settings.data_dir / 'autopilot'
    p.mkdir(parents=True, exist_ok=True)
    return p


def _load(request: Request, pid: str, user: User) -> dict:
    if not _ID.match(pid):
        raise HTTPException(404, 'パッケージが見つかりません')
    path = _store(request) / f'{pid}.json'
    if not path.exists():
        raise HTTPException(404, 'パッケージが見つかりません')
    rec = json.loads(path.read_text(encoding='utf-8'))
    if user.role != 'admin' and rec['meta']['preparer_id'] != user.id and user.role != 'reviewer':
        raise HTTPException(404, 'パッケージが見つかりません')
    return rec


def _save(request: Request, pid: str, rec: dict) -> None:
    (_store(request) / f'{pid}.json').write_text(json.dumps(rec, ensure_ascii=False, default=str), encoding='utf-8')


async def _read(request: Request, f: Optional[UploadFile]) -> Optional[tuple[str, bytes]]:
    if f is None:
        return None
    raw = await f.read()
    if len(raw) > request.app.state.settings.max_upload_mb * 1024 * 1024:
        raise HTTPException(413, 'ファイルが大きすぎます')
    if not raw:
        raise HTTPException(422, f'{f.filename} が空です')
    return (Path(f.filename or 'upload.csv').name, raw)


@router.get('/sample')
def sample(user: User = Depends(current_user)):
    """架空の会社（株式会社あおば商会）の設定と年調データ。画面の「架空データで試す」で使う。"""
    return {'settings': json.loads((SAMPLES / 'aoba' / 'settings.json').read_text(encoding='utf-8')),
            'nencho': json.loads((SAMPLES / 'nencho_aoba_2026.json').read_text(encoding='utf-8')),
            'period': {'start': '2025-10-01', 'end': '2026-09-30'}, 'company': '株式会社あおば商会（架空）'}


@router.get('/sample/files/{source}')
def sample_files(source: str, user: User = Depends(current_user)):
    if source not in ('freee', 'tkc'):
        raise HTTPException(404, 'ありません')
    d = SAMPLES / 'aoba' / source
    import base64
    return {p.name: base64.b64encode(p.read_bytes()).decode() for p in sorted(d.iterdir())}


@router.post('/kessan')
async def kessan(request: Request, source: str = Form(...), start: str = Form(...), end: str = Form(...),
                 company: str = Form(''), settings: str = Form(...),
                 trial_bs: Optional[UploadFile] = File(None), trial_pl: Optional[UploadFile] = File(None),
                 trial_balance: Optional[UploadFile] = File(None), journal: Optional[UploadFile] = File(None),
                 user: User = Depends(current_user), db: Session = Depends(get_db)):
    try:
        s = json.loads(settings)
        d0, d1 = date.fromisoformat(start), date.fromisoformat(end)
    except ValueError:
        raise HTTPException(422, '設定（JSON）または期間の形式が正しくありません')
    try:
        if source == 'freee_csv':
            files = {k: v for k, v in (('trial_bs', await _read(request, trial_bs)), ('trial_pl', await _read(request, trial_pl)),
                                         ('journal', await _read(request, journal))) if v}
            snap = freee_csv.load(company, d0, d1, files)
        elif source == 'tkc_csv':
            files = {k: v for k, v in (('trial_balance', await _read(request, trial_balance)),
                                         ('journal', await _read(request, journal))) if v}
            snap = tkc_csv.load(company, d0, d1, files)
        else:
            raise HTTPException(422, 'source は freee_csv か tkc_csv です（freee API は CLI から使います）')
    except MyNumberRejected as e:
        raise HTTPException(422, str(e))
    except (KeyError, ValueError) as e:
        raise HTTPException(422, f'ファイルを読めませんでした：{e}')
    adopted = set(s.pop('adopted_candidates', []) or []) or None
    pkg = run(snap, s, adopted).to_dict()
    pid = uuid.uuid4().hex
    rec = {'meta': {'id': pid, 'preparer_id': user.id, 'preparer': user.email, 'source': source, 'company': company},
           'package': pkg}
    _save(request, pid, rec)
    audit.log(db, user, 'autopilot.kessan', entity='autopilot_package', source=source, package_hash=pkg['hashes']['package'],
              critical=pkg['counts']['critical'])
    db.commit()
    return {'id': pid, **rec}


@router.get('/kessan/{pid}')
def get_package(pid: str, request: Request, user: User = Depends(current_user)):
    rec = _load(request, pid, user)
    return {'id': pid, **rec}


@router.get('/kessan/{pid}/check')
def check(pid: str, request: Request, user: User = Depends(current_user)):
    rec = _load(request, pid, user)
    return approval.check(rec['package'], rec['meta']['preparer'], user.email, [], rec['package']['hashes']['package'],
                          require_expert_review=not request.app.state.settings.is_dev)


class ApproveIn(BaseModel):
    confirmed: list[str] = Field(default_factory=list)
    reviewed_hash: str


@router.post('/kessan/{pid}/approve')
def approve(pid: str, body: ApproveIn, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_role(user, 'reviewer', 'admin')
    rec = _load(request, pid, user)
    try:
        rec['package'] = approval.approve(rec['package'], rec['meta']['preparer'], user.email, body.confirmed, body.reviewed_hash,
                                          require_expert_review=not request.app.state.settings.is_dev)
    except PermissionError as e:
        raise HTTPException(409, str(e))
    _save(request, pid, rec)
    audit.log(db, user, 'autopilot.approve', entity='autopilot_package', package_hash=body.reviewed_hash)
    db.commit()
    return {'id': pid, **rec}


_DL = {'xlsx': ('決算・申告パッケージ.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
       'csv': ('転記表.csv', 'text/csv; charset=utf-8'), 'html': ('確認用.html', 'text/html; charset=utf-8'),
       'posting_freee': ('登録案_freee振替伝票.json', 'application/octet-stream'), 'posting_tkc': ('登録案_TKC仕訳.csv', 'text/csv; charset=shift_jis')}


@router.get('/kessan/{pid}/download/{kind}')
def download(pid: str, kind: str, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if kind not in _DL:
        raise HTTPException(404, 'ありません')
    pkg = _load(request, pid, user)['package']
    from autopilot import posting
    try:
        raw = {'xlsx': lambda: outputs.to_xlsx(pkg), 'csv': lambda: outputs.transcription_csv(pkg),
               'html': lambda: outputs.to_html(pkg).encode('utf-8'), 'posting_freee': lambda: posting.freee_json(pkg),
               'posting_tkc': lambda: posting.tkc_csv(pkg)}[kind]()
    except posting.NotApproved as e:
        raise HTTPException(409, str(e))
    name, ctype = _DL[kind]
    audit.log(db, user, 'autopilot.download', entity='autopilot_package', kind=kind)
    db.commit()
    from urllib.parse import quote
    return Response(raw, media_type=ctype, headers={'Content-Disposition': f"attachment; filename*=UTF-8''{quote(name)}"})


# ------------------------------------------------------------------ 事務所の自動運転（設計書 07 U1）
def _office_dir(request: Request) -> Path:
    st = request.app.state.settings
    d = st.office_dir
    if d is None and st.is_dev:
        d = SAMPLES / 'office'  # 開発・テストの環境だけ、架空の事務所（samples/autopilot/office）を使う
    if d is None or not (Path(d) / '登録簿.json').exists():
        raise HTTPException(404, '登録簿がありません（環境変数 HOJINZEI_OFFICE_DIR のフォルダに 登録簿.json を置いてください）')
    return Path(d)


def _office_store(request: Request):
    from autopilot import office
    base = request.app.state.settings.data_dir
    return office.FileStore(_store(request), base / 'office' / '_state')


@router.get('/office')
def office_board(request: Request, user: User = Depends(current_user)):
    require_role(user, 'reviewer', 'admin')
    p = request.app.state.settings.data_dir / 'office' / 'ボード.json'
    if not p.exists():
        return {'schema': 'hojinzei-office-board/1', 'clients': [], 'nencho': [], 'upcoming': [], 'counts': {}, 'empty': True}
    return json.loads(p.read_text(encoding='utf-8'))


class OfficeRunIn(BaseModel):
    today: Optional[str] = None  # 開発・テストの環境だけ（デモで日付を固定する）
    only: list[str] = Field(default_factory=list)


@router.post('/office/run')
def office_run(body: OfficeRunIn, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """登録簿の全顧問先を一括で作り直す（入力が同じ顧問先は作り直さない）。外部への送信はしない（freee API の顧問先は CLI で取得する）。"""
    require_role(user, 'reviewer', 'admin')
    from autopilot import office, office_outputs
    st = request.app.state.settings
    today = None
    if body.today:
        if not st.is_dev:
            raise HTTPException(422, '日付の指定は開発・テストの環境だけです')
        today = date.fromisoformat(body.today)
    store = _office_store(request)
    try:
        board = office.run_office(_office_dir(request) / '登録簿.json', store, today, None, only=set(body.only) or None)
    except (office.RegistryError, MyNumberRejected) as e:
        raise HTTPException(422, str(e))
    out = st.data_dir / 'office'
    for r in board['nencho']:
        office_outputs.write_nencho_files(out / 'out', r)
    office_outputs.write_board(out, board)
    audit.log(db, user, 'autopilot.office.run', entity='office', clients=len(board['clients']), counts=board['counts'])
    db.commit()
    return office_outputs.public(board)


@router.get('/office/board.{kind}')
def office_board_file(kind: str, request: Request, user: User = Depends(current_user)):
    require_role(user, 'reviewer', 'admin')
    names = {'xlsx': ('ボード.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), 'html': ('ボード.html', 'text/html; charset=utf-8')}
    if kind not in names:
        raise HTTPException(404, 'ありません')
    p = request.app.state.settings.data_dir / 'office' / names[kind][0]
    if not p.exists():
        raise HTTPException(404, 'まだ一括実行していません')
    from urllib.parse import quote
    return Response(p.read_bytes(), media_type=names[kind][1], headers={'Content-Disposition': f"attachment; filename*=UTF-8''{quote(names[kind][0])}"})


@router.post('/nencho')
def nencho(body: dict, user: User = Depends(current_user), db: Session = Depends(get_db)):
    try:
        r = run_nencho(input_from_json(body))
        from autopilot import nencho_after
        r['after'] = nencho_after.run(body, json.loads(json.dumps({k: v for k, v in r.items() if k != 'files'}, ensure_ascii=False, default=str)))
    except MyNumberRejected as e:
        raise HTTPException(422, str(e))
    except (KeyError, ValueError, TypeError) as e:
        raise HTTPException(422, f'年調データを読めませんでした：{e}')
    files = r.pop('files')
    import base64
    r['files'] = {k: base64.b64encode(v).decode() for k, v in files.items()}
    audit.log(db, user, 'autopilot.nencho', entity='nencho', employees=len(r.get('employees', [])))
    db.commit()
    return json.loads(json.dumps(r, ensure_ascii=False, default=str))
