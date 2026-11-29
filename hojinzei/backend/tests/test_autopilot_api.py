"""全自動化 API（架空の会社 あおば商会のデータだけを使う）：作成 → 確認 → 承認 → 出力、年調、権限。"""
from __future__ import annotations

import base64
import io
import json
from pathlib import Path

import openpyxl
from test_api import app, client, login  # noqa: F401

AOBA = Path(__file__).resolve().parents[2] / 'samples' / 'autopilot'


def _freee(client, h):
    d = AOBA / 'aoba' / 'freee'
    files = {'trial_bs': (('試算表_貸借対照表_2026-09.csv'), (d / '試算表_貸借対照表_2026-09.csv').read_bytes()),
             'trial_pl': ('試算表_損益計算書_2026-09.csv', (d / '試算表_損益計算書_2026-09.csv').read_bytes()),
             'journal': ('仕訳帳_2025-10_2026-09.csv', (d / '仕訳帳_2025-10_2026-09.csv').read_bytes())}
    data = {'source': 'freee_csv', 'start': '2025-10-01', 'end': '2026-09-30', 'company': '株式会社あおば商会（架空）',
            'settings': (AOBA / 'aoba' / 'settings.json').read_text(encoding='utf-8')}
    return client.post('/api/autopilot/kessan', data=data, files=files, headers=h)


def test_kessan_flow(client):
    staff, rev, other = login(client, 'staff@t.example'), login(client, 'rev@t.example'), login(client, 'other@t.example')
    r = _freee(client, staff)
    assert r.status_code == 200, r.text
    body = r.json()
    pid, pkg = body['id'], body['package']
    assert pkg['statements']['figures']['net_income'] == 3_948_000
    assert pkg['counts']['critical'] == 0
    # 他の担当者からは見えない
    assert client.get(f'/api/autopilot/kessan/{pid}', headers=other).status_code == 404
    # 担当者は承認できない
    h = pkg['hashes']['package']
    warn = [f['fingerprint'] for f in pkg['findings'] if f['severity'] == 'warning']
    assert client.post(f'/api/autopilot/kessan/{pid}/approve', json={'confirmed': warn, 'reviewed_hash': h},
                       headers=staff).status_code == 403
    # 未確認が残ると承認できない
    if warn:
        r = client.post(f'/api/autopilot/kessan/{pid}/approve', json={'confirmed': [], 'reviewed_hash': h}, headers=rev)
        assert r.status_code == 409 and '未確認' in r.json()['detail']
    # ハッシュが違うと承認できない
    assert client.post(f'/api/autopilot/kessan/{pid}/approve', json={'confirmed': warn, 'reviewed_hash': 'x'},
                       headers=rev).status_code == 409
    r = client.post(f'/api/autopilot/kessan/{pid}/approve', json={'confirmed': warn, 'reviewed_hash': h}, headers=rev)
    assert r.status_code == 200, r.text
    assert r.json()['package']['status'] == 'approved'
    x = client.get(f'/api/autopilot/kessan/{pid}/download/xlsx', headers=staff)
    wb = openpyxl.load_workbook(io.BytesIO(x.content))
    assert '転記表' in wb.sheetnames and '確認リスト' in wb.sheetnames
    assert client.get(f'/api/autopilot/kessan/{pid}/download/csv', headers=staff).status_code == 200
    assert '確認' in client.get(f'/api/autopilot/kessan/{pid}/download/html', headers=staff).text
    assert client.get('/api/autopilot/kessan/../../etc/download/csv', headers=staff).status_code == 404


def test_kessan_rejects_mynumber(client):
    h = login(client, 'staff@t.example')
    bad = '個人番号,勘定科目,期首残高,借方金額,貸方金額,期末残高\n123456789012,現金,0,0,0,0\n'.encode()
    r = client.post('/api/autopilot/kessan', headers=h,
                    data={'source': 'tkc_csv', 'start': '2025-10-01', 'end': '2026-09-30', 'settings': '{}'},
                    files={'trial_balance': ('tb.csv', bad)})
    assert r.status_code == 422


def test_nencho_api(client):
    h = login(client, 'staff@t.example')
    sample = client.get('/api/autopilot/sample', headers=h).json()
    r = client.post('/api/autopilot/nencho', json=sample['nencho'], headers=h)
    assert r.status_code == 200, r.text
    out = r.json()
    assert len(out['employees']) == 4
    assert all(base64.b64decode(v) for v in out['files'].values())
    bad = json.loads(json.dumps(sample['nencho']))
    bad['employees'][0]['my_number'] = '123456789012'
    assert client.post('/api/autopilot/nencho', json=bad, headers=h).status_code == 422


def test_prod_requires_expert_review(client, app):
    """本番（env=prod）では、専門家レビュー未了のルールを使ったパッケージは承認できない。承認済みは二度と承認・変更できない"""
    from dataclasses import replace as dc_replace
    staff, rev = login(client, 'staff@t.example'), login(client, 'rev@t.example')
    body = _freee(client, staff).json()
    pid, pkg = body['id'], body['package']
    warn = [f['fingerprint'] for f in pkg['findings'] if f['severity'] == 'warning']
    app.state.settings = dc_replace(app.state.settings, env='prod')
    r = client.post(f'/api/autopilot/kessan/{pid}/approve', json={'confirmed': warn, 'reviewed_hash': pkg['hashes']['package']}, headers=rev)
    assert r.status_code == 409 and '専門家' in r.json()['detail']
    app.state.settings = dc_replace(app.state.settings, env='test')
    ok = client.post(f'/api/autopilot/kessan/{pid}/approve', json={'confirmed': warn, 'reviewed_hash': pkg['hashes']['package']}, headers=rev)
    assert ok.status_code == 200 and ok.json()['package']['approvals'][0]['unreviewed_rules']
    again = client.post(f'/api/autopilot/kessan/{pid}/approve', json={'confirmed': warn, 'reviewed_hash': pkg['hashes']['package']}, headers=rev)
    assert again.status_code == 409


def test_office_api(client):
    """事務所ボード（設計書 07 U1）：担当者は使えない。レビュー担当者が一括実行 → ボード → パッケージを開いて承認 → 登録案（承認前は出せない）。"""
    staff, rev = login(client, 'staff@t.example'), login(client, 'rev@t.example')
    assert client.post('/api/autopilot/office/run', json={}, headers=staff).status_code == 403
    # 事務所の一括の閲覧・実行・書き出しは、管理者・レビュー担当者だけ（顧問先の一覧・期限・担当者がまとまって出るため。会議②#10）
    assert client.get('/api/autopilot/office', headers=staff).status_code == 403
    assert client.get('/api/autopilot/office/board.xlsx', headers=staff).status_code == 403
    assert client.get('/api/autopilot/office/board.html', headers=staff).status_code == 403
    assert client.get('/api/autopilot/office').status_code == 401
    assert client.get('/api/autopilot/office', headers=rev).json().get('empty')
    r = client.post('/api/autopilot/office/run', json={'today': '2026-11-29'}, headers=rev)
    assert r.status_code == 200, r.text
    b = r.json()
    by = {x['code']: x for x in b['clients']}
    assert by['C003']['status'] == 'waiting' and by['A001']['status'] == 'review'
    assert b['nencho'][0]['after']['legal_records_salary']['total']['people'] == 4
    assert client.get('/api/autopilot/office', headers=rev).json()['clients'][0]['code'] == b['clients'][0]['code']
    assert client.get('/api/autopilot/office/board.xlsx', headers=rev).status_code == 200
    pid = by['A001']['package_id']
    pkg = client.get(f'/api/autopilot/kessan/{pid}', headers=rev).json()['package']
    assert client.get(f'/api/autopilot/kessan/{pid}/download/posting_tkc', headers=rev).status_code == 409
    warn = [f['fingerprint'] for f in pkg['findings'] if f['severity'] == 'warning']
    r = client.post(f'/api/autopilot/kessan/{pid}/approve', json={'confirmed': warn, 'reviewed_hash': pkg['hashes']['package']}, headers=rev)
    assert r.status_code == 200, r.text  # 作成者は「自動作成」なので、レビュー担当者が承認できる
    x = client.get(f'/api/autopilot/kessan/{pid}/download/posting_freee', headers=rev)
    assert x.status_code == 200 and json.loads(x.content)['send'] is False
    r = client.post('/api/autopilot/office/run', json={'today': '2026-11-29', 'only': ['A001']}, headers=rev)
    assert r.json()['clients'][0]['status'] == 'approved'
    assert client.get('/api/autopilot/office', headers=staff).status_code == 403  # 作ったあとも担当者には見せない


def test_nencho_api_has_after(client):
    h = login(client, 'staff@t.example')
    body = json.loads((AOBA / 'nencho_aoba_2026.json').read_text(encoding='utf-8'))
    r = client.post('/api/autopilot/nencho', json=body, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()['after']['rule'] == 'withholding_slip_scope@2026'
