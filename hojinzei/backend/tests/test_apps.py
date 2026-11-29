"""会計アプリの統合（設計書 09）：ホームの一覧、HTML アプリの配信（許可リストだけ・別オリジン用のヘッダー）、道具の ZIP。"""
from __future__ import annotations

import io
import zipfile

import pytest

from app.routers import apps as A
from test_api import app, client, login  # noqa: F401


def test_list_requires_login_and_shows_every_app(client):
    assert client.get('/api/apps').status_code == 401
    staff = login(client, 'staff@t.example')
    d = client.get('/api/apps', headers=staff).json()
    ids = {a['id'] for a in d['apps']}
    assert {'review-link', 'kicho-gas', 'freee-fetch', 'kicho-review', 'jikeika-review', 'claude-bridge', 'kessan', 'nencho', 'office'} <= ids
    by = {a['id']: a for a in d['apps']}
    assert by['jikeika-review']['available'] and by['jikeika-review']['url'].endswith('/apps/jikeika-review')
    assert by['jikeika-review']['version'] == '4.4b' and len(by['jikeika-review']['sha256']) == 64
    assert by['kicho-review']['available'] and by['kicho-review']['version'] == '0.2.0'
    assert all(by[i]['available'] for i in ('review-link', 'kicho-gas', 'freee-fetch', 'claude-bridge')), [by[i].get('missing') for i in by]
    assert by['office']['allowed'] is False  # 担当者には事務所ボードを開かせない
    rev = login(client, 'rev@t.example')
    assert {a['id']: a for a in client.get('/api/apps', headers=rev).json()['apps']}['office']['allowed']


def test_html_apps_served_with_isolation_headers(client):
    for app_id, mark in (('jikeika-review', 'ReviewHandoff'), ('kicho-review', '記帳レビュー')):
        r = client.get(f'/apps/{app_id}')
        assert r.status_code == 200 and r.headers['content-type'].startswith('text/html')
        assert mark in r.text
        for k, v in A.HTML_HEADERS.items():
            assert r.headers[k] == v
        # アプリ自身の CSP（外部への通信の禁止）が残っている
        assert "connect-src" in r.text


@pytest.mark.parametrize('bad', ['../README', '..%2F..%2Fetc%2Fpasswd', 'review-link', 'kessan', 'JIKEIKA-REVIEW', 'x' * 41, 'jikeika-review.html'])
def test_html_rejects_other_ids_and_paths(client, bad):
    assert client.get(f'/apps/{bad}').status_code == 404


def test_zip_has_only_listed_files_and_no_tests(client):
    staff = login(client, 'staff@t.example')
    assert client.get('/api/apps/download/review-link').status_code == 401
    for app_id in ('review-link', 'kicho-gas', 'freee-fetch', 'claude-bridge'):
        r = client.get(f'/api/apps/download/{app_id}', headers=staff)
        assert r.status_code == 200, r.text
        names = zipfile.ZipFile(io.BytesIO(r.content)).namelist()
        assert names and len(names) == len(A.BY_ID[app_id].files)
        assert not any('/tests/' in n or n.split('/')[-1].startswith('.') for n in names)
    m = zipfile.ZipFile(io.BytesIO(client.get('/api/apps/download/review-link', headers=staff).content))
    assert 'extension/manifest.json' in m.namelist()
    assert 'http://127.0.0.1:8000/apps/jikeika-review' in m.read('extension/manifest.json').decode()
    for bad in ('jikeika-review', 'kessan', 'nope', '%2E%2E'):
        assert client.get(f'/api/apps/download/{bad}', headers=staff).status_code == 404


def test_zip_refuses_secrets_and_denied_names(tmp_path):
    (tmp_path / 't').mkdir()
    (tmp_path / 't' / 'a.py').write_text('client_secret = "abcdefghijklmnopqrstuvwxyz"\n', encoding='utf-8')
    (tmp_path / 't' / 'ok.py').write_text('print(1)\n', encoding='utf-8')
    e = A.AppEntry('x', 'x', 's', 'download', '', files=('t/a.py',))
    with pytest.raises(Exception) as ex:
        A.build_zip(e, tmp_path)
    assert '秘密情報' in str(ex.value.detail)
    for rel in ('t/.env', 't/tests/ok.py', 't/credentials.json', 't/ok.exe'):
        with pytest.raises(Exception) as ex:
            A.build_zip(A.AppEntry('x', 'x', 's', 'download', '', files=(rel,)), tmp_path)
        assert '入れてはいけない' in str(ex.value.detail)
    assert zipfile.ZipFile(io.BytesIO(A.build_zip(A.AppEntry('x', 'x', 's', 'download', '', files=('t/ok.py',)), tmp_path))).namelist() == ['t/ok.py']


def test_symlink_outside_is_not_served(tmp_path, monkeypatch, client):
    (tmp_path / 'dist').mkdir()
    outside = tmp_path.parent / 'outside_secret.html'
    outside.write_text('<html>secret</html>', encoding='utf-8')
    (tmp_path / 'dist' / '自計化レビュー_v4.4b.html').symlink_to(outside)
    monkeypatch.setenv('HOJINZEI_APPS_DIR', str(tmp_path))
    assert client.get('/apps/jikeika-review').status_code == 404
