"""全自動の流れの通しテスト：同じ架空の帳簿を freee CSV・TKC CSV・freee API（架空の応答）から取り込み、同じ結果になること。"""
from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import httpx
import pytest

from autopilot.kessan import run
from connectors import freee_api, freee_csv, tkc_csv
from connectors.standard import MyNumberRejected

D = Path(__file__).resolve().parents[2] / 'samples' / 'autopilot' / 'aoba'
S, E = date(2025, 10, 1), date(2026, 9, 30)
CO = '株式会社あおば商会（架空）'


def settings():
    return json.loads((D / 'settings.json').read_text(encoding='utf-8'))


def snap_freee_csv():
    return freee_csv.load(CO, S, E, {
        'trial_bs': ('bs.csv', (D / 'freee/試算表_貸借対照表_2026-09.csv').read_bytes()),
        'trial_pl': ('pl.csv', (D / 'freee/試算表_損益計算書_2026-09.csv').read_bytes()),
        'journal': ('j.csv', (D / 'freee/仕訳帳_2025-10_2026-09.csv').read_bytes())})


def snap_tkc():
    return tkc_csv.load(CO, S, E, {'trial_balance': ('tb.csv', (D / 'tkc/残高試算表_2026-09_sjis.csv').read_bytes()),
                                   'journal': ('j.csv', (D / 'tkc/仕訳_2025-10_2026-09_sjis.csv').read_bytes())})


def mock_transport(seen: list):
    A = D / 'freee_api'

    def handler(req: httpx.Request):
        seen.append((req.method, req.url.host, req.url.path, dict(req.url.params)))
        p = req.url.path
        if p == '/api/1/companies/999001':
            return httpx.Response(200, json=json.loads((A / 'company.json').read_text(encoding='utf-8')))
        if p == '/api/1/reports/trial_bs':
            return httpx.Response(200, json=json.loads((A / 'trial_bs.json').read_text(encoding='utf-8')))
        if p == '/api/1/reports/trial_pl':
            return httpx.Response(200, json=json.loads((A / 'trial_pl.json').read_text(encoding='utf-8')))
        if p == '/api/1/journals':
            return httpx.Response(202, json=json.loads((A / 'journals.json').read_text(encoding='utf-8')))
        if p == '/api/1/journals/reports/77/status':
            return httpx.Response(200, json=json.loads((A / 'journals_status.json').read_text(encoding='utf-8')))
        if p == '/api/1/journals/reports/77/download':
            return httpx.Response(200, content=(A / 'journals_download.csv').read_bytes())
        return httpx.Response(404)
    return httpx.MockTransport(handler)


def snap_api(seen=None):
    seen = [] if seen is None else seen
    c = freee_api.FreeeClient('dummy-token', 999001, {999001}, transport=mock_transport(seen), sleep=lambda s: None)
    return freee_api.load_ledger(c, S, E)


def key_figures(p):
    return {'sz': p.shohizei['summary']['payable_total'], 'sz9': p.shohizei['cells']['sz1:9:v']['value'],
            'income': p.corporate['summary']['income'], 'corp': p.corporate['summary']['national_final_total'],
            'local': p.local['summary'], 'ni': p.statements['figures']['net_income'], 'assets': p.statements['figures']['assets'],
            'cands': [c['lines'] for c in p.candidates]}


def test_freee_csv_end_to_end():
    """手計算：消費税 ⑨ 858,000・地方消費税 242,000（中間後の納付 971,800）、精算差額 0
    所得 4,872,800 ＝ 当期純利益 3,948,000 ＋ 中間の法人税等 165,400 ＋ 住民税 45,500 ＋ 納税充当金 888,900 − 前期の事業税 175,000
    法人税 4,872,000×15%＝730,800、地方法人税 75,100、事業税 186,200、特別法人事業税 68,800、住民税 27,300＋93,800
    法人税等 1,182,000、税引前 5,130,000 → 当期純利益 3,948,000"""
    p = run(snap_freee_csv(), settings())
    f = key_figures(p)
    assert f['sz9'] == 858_000 and f['sz'] == 971_800
    assert f['income'] == 4_872_800 and p.corporate['summary']['corporate_tax'] == 730_800
    assert f['local']['enterprise_total'] == 255_000 and f['local']['pref_total'] == 27_300 and f['local']['muni_total'] == 93_800
    assert f['ni'] == 3_948_000 and p.statements['figures']['pretax_income'] == 5_130_000
    assert p.critical_count == 0
    assert p.statements['figures']['assets'] == p.statements['figures']['liabilities'] + p.statements['figures']['equity']


def test_same_result_from_three_sources():
    seen = []
    a, b, c = run(snap_freee_csv(), settings()), run(snap_tkc(), settings()), run(snap_api(seen), settings())
    assert key_figures(a) == key_figures(b) == key_figures(c)
    # TKC は列の対応が仮の版なので要確認が出る
    assert any(x['code'] == 'TKC_PROFILE_PROVISIONAL' for x in b.findings)
    # freee API：GET だけ、送り先は api.freee.co.jp だけ、事業所IDは許可したものだけ
    assert {m for m, *_ in seen} == {'GET'} and {h for _, h, *_ in seen} == {'api.freee.co.jp'}
    assert all(p.get('company_id') == '999001' for *_, p in seen)


def test_freee_client_refuses_other_company_and_redirect():
    with pytest.raises(freee_api.FreeeAccessError):
        freee_api.FreeeClient('t', 12345, {999001})
    with pytest.raises(freee_api.FreeeAccessError):
        freee_api.FreeeClient('t', 999001, set())
    redirect = httpx.MockTransport(lambda r: httpx.Response(302, headers={'Location': 'https://evil.example.com/'}))
    c = freee_api.FreeeClient('t', 999001, {999001}, transport=redirect)
    with pytest.raises(freee_api.FreeeAccessError):
        c.get('/api/1/companies/999001')
    with pytest.raises(freee_api.FreeeAccessError):
        c.get('/api/1/deals', {'company_id': 1})
    assert not [n for n in dir(freee_api.FreeeClient) if n in ('post', 'put', 'delete', 'patch')]
    other = httpx.MockTransport(lambda r: httpx.Response(200, json={'trial_bs': {'company_id': 1, 'balances': []}}))
    with pytest.raises(freee_api.FreeeAccessError, match='別の事業所'):
        freee_api.FreeeClient('t', 999001, {999001}, transport=other).get('/api/1/reports/trial_bs')


def test_mynumber_column_rejected():
    raw = '取引日,借方勘定科目,借方金額,貸方勘定科目,貸方金額,個人番号\n2026/01/01,現金,1,売上高,1,123456789012\n'.encode()
    with pytest.raises(MyNumberRejected):
        freee_csv.load(CO, S, E, {'journal': ('j.csv', raw)})
    raw2 = '取引日,借方勘定科目,借方金額,貸方勘定科目,貸方金額,備考\n2026/01/01,現金,1,売上高,1,1234 5678 9012\n'.encode()
    with pytest.raises(MyNumberRejected):
        freee_csv.load(CO, S, E, {'journal': ('j.csv', raw2)})


def test_unknown_tax_code_blocks():
    snap = snap_freee_csv()
    snap.journal[0].tax_code = '謎の区分'
    p = run(snap, settings())
    assert 'TAXCODE_UNKNOWN' in {f['code'] for f in p.findings if f['severity'] == 'critical'}


def test_tb_journal_mismatch_blocks_and_hash_changes():
    base = run(snap_freee_csv(), settings())
    snap = snap_freee_csv()
    snap.journal = snap.journal[:-1]
    p = run(snap, settings())
    assert 'TB_JOURNAL_MISMATCH' in {f['code'] for f in p.findings if f['severity'] == 'critical'}
    assert p.hashes['package'] != base.hashes['package']


def test_mynumber_detection_variants():
    """全角・区切り入り・数値・別名の列・JSON の値でも個人番号らしいものを止める"""
    import pytest
    from autopilot.nencho import input_from_json
    from connectors.standard import MyNumberRejected, drop_mynumber_keys, reject_mynumber_columns
    for vals in (['１２３４５６７８９０１２'], ['1234 5678 9012'], ['1234-5678-9012'], [123456789012]):
        with pytest.raises(MyNumberRejected):
            reject_mynumber_columns(['番号'], [[v] for v in vals], 'test')
    with pytest.raises(MyNumberRejected):
        reject_mynumber_columns(['ﾏｲﾅﾝﾊﾞｰ'], [['x']], 'test')
    reject_mynumber_columns(['電話'], [['03-1234-5678']], 'test')  # 12桁でないものは通す
    assert drop_mynumber_keys({'num': '1234-5678-9012', 'MyNumber': 'x', 'a': {'b': 123456789012}, 'name': '架空'}) == \
        {'num': None, 'a': {'b': None}, 'name': '架空'}
    with pytest.raises(MyNumberRejected):
        input_from_json({'year': 2026, 'employees': [{'code': '1', 'name': '架空', 'birth': '1990-01-01', 'memo': '1234 5678 9012'}]})


def test_mynumber_lists_amount_columns_and_company_check_all_items():
    from connectors.standard import drop_mynumber_keys, reject_mynumber_columns
    assert drop_mynumber_keys({'xs': ['1234 5678 9012', 'a', 5]}) == {'xs': [None, 'a', 5]}
    reject_mynumber_columns(['借方金額'], [['123456789012']], 'test')  # 金額の列は止めない
    items = [{'company_id': 999001}] * 80 + [{'company_id': 1}]
    other = httpx.MockTransport(lambda r: httpx.Response(200, json={'deals': items}))
    with pytest.raises(freee_api.FreeeAccessError):
        freee_api.FreeeClient('t', 999001, {999001}, transport=other).get('/api/1/deals')


def test_env_must_be_known(monkeypatch):
    from app.config import load_settings
    monkeypatch.setenv('HOJINZEI_ENV', 'production')
    with pytest.raises(RuntimeError):
        load_settings()
