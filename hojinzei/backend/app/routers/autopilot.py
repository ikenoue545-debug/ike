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
                          require_expert_review=request.app.state.settings.env == 'prod')


class ApproveIn(BaseModel):
    confirmed: list[str] = Field(default_factory=list)
    reviewed_hash: str


@router.post('/kessan/{pid}/approve')
def approve(pid: str, body: ApproveIn, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_role(user, 'reviewer', 'admin')
    rec = _load(request, pid, user)
    try:
        rec['package'] = approval.approve(rec['package'], rec['meta']['preparer'], user.email, body.confirmed, body.reviewed_hash,
                                          require_expert_review=request.app.state.settings.env == 'prod')
    except PermissionError as e:
        raise HTTPException(409, str(e))
    _save(request, pid, rec)
    audit.log(db, user, 'autopilot.approve', entity='autopilot_package', package_hash=body.reviewed_hash)
    db.commit()
    return {'id': pid, **rec}


_DL = {'xlsx': ('決算・申告パッケージ.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
       'csv': ('転記表.csv', 'text/csv; charset=utf-8'), 'html': ('確認用.html', 'text/html; charset=utf-8')}


@router.get('/kessan/{pid}/download/{kind}')
def download(pid: str, kind: str, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if kind not in _DL:
        raise HTTPException(404, 'ありません')
    pkg = _load(request, pid, user)['package']
    raw = {'xlsx': lambda: outputs.to_xlsx(pkg), 'csv': lambda: outputs.transcription_csv(pkg),
           'html': lambda: outputs.to_html(pkg).encode('utf-8')}[kind]()
    name, ctype = _DL[kind]
    audit.log(db, user, 'autopilot.download', entity='autopilot_package', kind=kind)
    db.commit()
    from urllib.parse import quote
    return Response(raw, media_type=ctype, headers={'Content-Disposition': f"attachment; filename*=UTF-8''{quote(name)}"})


@router.post('/nencho')
def nencho(body: dict, user: User = Depends(current_user), db: Session = Depends(get_db)):
    try:
        r = run_nencho(input_from_json(body))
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
