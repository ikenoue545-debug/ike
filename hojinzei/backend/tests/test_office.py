"""事務所の自動運転・記帳レビューの引継ぎ・固定資産台帳・年調の後工程・登録案（設計書 07）。すべて架空データ。"""
from __future__ import annotations

import json
import hashlib
import shutil
from dataclasses import replace
from datetime import date
from pathlib import Path

import pytest

from autopilot import approval, fixed_assets, handoff, nencho_after, office, office_outputs, posting
from autopilot.kessan import run
from autopilot.nencho import input_from_json, run_nencho
from connectors.standard import MyNumberRejected
from test_autopilot import CO, D, E, S, settings, snap_freee_csv

OFFICE = Path(__file__).resolve().parents[2] / 'samples' / 'autopilot' / 'office'
TODAY = date(2026, 11, 29)


@pytest.fixture()
def office_dir(tmp_path):
    import subprocess
    import sys
    subprocess.run([sys.executable, str(OFFICE / 'make.py')], check=True, capture_output=True)
    dst = tmp_path / 'office'
    shutil.copytree(OFFICE, dst, ignore=shutil.ignore_patterns('make.py'))
    return dst


def store(tmp_path):
    return office.FileStore(tmp_path / 'pk', tmp_path / 'st')


# ------------------------------------------------------------------ U2 引継ぎ
def ho(journal, name=CO, complete=True, **kw):
    dg = handoff.digest(journal)
    d = {'schema': handoff.SCHEMA, 'app': 't', 'exported_at': '2026-11-20T00:00:00Z',
         'company': {'name': name, 'period_start': S.isoformat(), 'period_end': E.isoformat()},
         'final_review': {'complete': complete, 'reviewer': '確認者', 'at': '2026-11-20T00:00:00Z', 'token': 't'},
         'open': {'tasks': 0, 'manual': 0}, 'journal_digest': dg}
    d.update(kw)
    return ('決算への引継ぎ.json', json.dumps(d, ensure_ascii=False).encode())


def codes(fs):
    return {f['code'] for f in fs}


def test_handoff_match_and_required():
    snap = snap_freee_csv()
    fs, sm = handoff.check(snap, ho(snap.journal), True)
    assert codes(fs) == {'HANDOFF_OK'} and sm['matched']
    fs, _ = handoff.check(snap, None, True)
    assert codes(fs) == {'HANDOFF_MISSING'} and fs[0]['severity'] == 'critical'
    fs, _ = handoff.check(snap, None, False)
    assert fs[0]['severity'] == 'info'


def test_handoff_detects_changes():
    snap = snap_freee_csv()
    j = list(snap.journal)
    i = next(k for k, l in enumerate(j) if l.account == '消耗品費')
    k = next(k for k, l in enumerate(j) if l.entry_no == j[i].entry_no and l.side != j[i].side)
    j[i], j[k] = replace(j[i], amount=j[i].amount - 100), replace(j[k], amount=j[k].amount - 100)
    fs, sm = handoff.check(snap, ho(j), False)
    assert 'HANDOFF_DIGEST' in codes(fs) and not sm['matched']
    # 科目×月の合計は同じで中身が違う：1行の日付を同じ月の別の日にする
    a = next(k for k, l in enumerate(snap.journal) if l.account == '売上高')
    j2 = list(snap.journal)
    j2[a] = replace(j2[a], on=j2[a].on.replace(day=1 if j2[a].on.day != 1 else 2))
    fs, _ = handoff.check(snap, ho(j2), False)
    assert any('行の中身' in f['message'] for f in fs if f['code'] == 'HANDOFF_DIGEST')


def test_handoff_rejects_bad_files():
    snap = snap_freee_csv()
    name, raw = ho(snap.journal)
    d = json.loads(raw)
    d['journal_digest']['cells'][0][2] += 1  # ハッシュと中身が合わない
    fs, _ = handoff.check(snap, (name, json.dumps(d).encode()), False)
    assert codes(fs) == {'HANDOFF_INVALID'}
    fs, _ = handoff.check(snap, ho(snap.journal, extra='x'), False)
    assert codes(fs) == {'HANDOFF_INVALID'}
    fs, _ = handoff.check(snap, ho(snap.journal, final_review={'complete': True, 'reviewer': '123456789012', 'at': '', 'token': ''}), False)
    assert codes(fs) == {'HANDOFF_INVALID'} and '個人番号' in fs[0]['message']
    fs, _ = handoff.check(snap, ho(snap.journal, name='別の会社（架空）'), False)
    assert 'HANDOFF_COMPANY' in codes(fs)
    fs, _ = handoff.check(snap, ho(snap.journal, complete=False), False)
    assert 'HANDOFF_INCOMPLETE' in codes(fs)


def test_handoff_is_in_package_hash():
    snap = snap_freee_csv()
    p1 = run(snap, settings()).to_dict()
    p2 = run(snap, settings(), attachments={'review_handoff': ho(snap.journal)}).to_dict()
    assert p1['hashes']['package'] != p2['hashes']['package']
    assert p2['validation']['review_handoff']['reviewer'] == '確認者'


def test_handoff_digest_has_no_partner_or_memo():
    snap = snap_freee_csv()
    raw = ho(snap.journal)[1].decode()
    partners = {l.partner for l in snap.journal if l.partner} | {l.memo for l in snap.journal if l.memo}
    assert partners and not any(p in raw for p in partners)


# ------------------------------------------------------------------ U4 固定資産台帳
def fa_csv(dep, extra=''):
    return ('固定資産台帳.csv', ('資産名,勘定科目,取得日,取得価額,期首帳簿価額,当期取得,当期除却,当期償却額,期末帳簿価額\n'
                                f'建物A,建物,2016/10/01,4000000,3200000,0,0,{dep},{3200000 - dep}\n' + extra).encode())


def test_fixed_assets():
    snap = snap_freee_csv()
    book = sum(r.debit - r.credit for r in snap.tb if r.name == '減価償却費')
    fs, sm = fixed_assets.check(snap, fa_csv(book))
    assert 'FA_DEP_OK' in codes(fs) and sm['ledger_depreciation'] == book
    fs, _ = fixed_assets.check(snap, fa_csv(book - 1000))
    assert 'FA_DEP_DIFF' in codes(fs)
    fs, _ = fixed_assets.check(snap, fa_csv(book, 'PC,器具備品,2026/04/01,250000,0,250000,0,0,250000\n壊れた行,器具備品,,100,100,0,0,10,50\n'))
    assert {'FA_NEW_ZERO', 'FA_SMALL', 'FA_ROLL'} <= codes(fs)
    assert all(f['severity'] != 'critical' for f in fs)
    fs, _ = fixed_assets.check(snap, ('x.csv', '名前,金額\nA,1\n'.encode()))
    assert codes(fs) == {'FA_INVALID'}
    with pytest.raises(MyNumberRejected):
        fixed_assets.check(snap, ('x.csv', '資産名,当期償却額,個人番号\nA,1,123456789012\n'.encode()))


# ------------------------------------------------------------------ U5 年調の後工程
def nencho_raw():
    return json.loads((D.parent / 'nencho_aoba_2026.json').read_text(encoding='utf-8'))


def after_of(raw, as_year=None, **kw):
    r = run_nencho(input_from_json(raw))
    r.pop('files')
    r = json.loads(json.dumps(r, default=str))
    if as_year:  # 旧基準の判定だけを確かめる（年税額の計算は令和8年分の表のまま）
        r['year'] = as_year
        raw = json.loads(json.dumps(raw))
        for e in raw['employees']:
            for p in e.get('payments', []):
                p['paid_on'] = str(as_year) + p['paid_on'][4:]
    return nencho_after.run(raw, r, **kw)


def test_after_2026_scope_and_sums():
    raw = nencho_raw()
    a = after_of(raw)
    lr = a['legal_records_salary']
    assert a['rule'] == 'withholding_slip_scope@2026'
    assert lr['total']['people'] == lr['adjusted']['people'] + lr['not_adjusted']['people']
    assert lr['total']['pay'] == sum(r['支払金額'] for r in a['rows'])
    assert lr['submit']['people'] == lr['total']['people']  # 令和8年分：退職者30万円以下を除きすべて
    assert 'AFTER_MUNI_MISSING' in codes(a['findings'])
    assert a['salary_report'][0]['municipality'] == '（未入力）'


def test_after_2025_thresholds():
    raw = nencho_raw()
    for e in raw['employees']:
        e['municipality'] = '架空市'
    # officer・professional がない → 年末調整をした者は要確認
    a = after_of(raw, 2025)
    assert a['rule'] == 'withholding_slip_scope@2016'
    assert 'AFTER_SLIP_UNKNOWN' in codes(a['findings'])
    for e in raw['employees']:
        e['officer'] = False
        e['professional'] = False
    a = after_of(raw, 2025)
    adj = [r for r in a['rows'] if r['年末調整'] == '済']
    for r in adj:
        assert r['税務署への提出'] == ('提出' if r['支払金額'] > 5_000_000 else '不要')
    raw['employees'][0]['officer'] = True
    a = after_of(raw, 2025)
    r0 = next(r for r in a['rows'] if r['社員番号'] == raw['employees'][0]['code'])
    assert r0['税務署への提出'] == ('提出' if r0['支払金額'] > 1_500_000 else '不要')


def test_after_small_leaver_and_payment():
    raw = nencho_raw()
    e = raw['employees'][-1]
    e['left_on'] = '2026-03-31'
    e['payments'] = [p for p in e['payments'] if p['paid_on'] <= '2026-03-31'][:1]
    a = after_of(raw)
    row = next(r for r in a['rows'] if r['社員番号'] == e['code'])
    if row['支払金額'] <= 300_000:
        assert row['税務署への提出'] == '不要' and row['給与支払報告書'].startswith('不要')
    p = a['payment']
    assert p['due'] - p['refund_carry'] == p['withheld_salary'] + p['nencho_shortfall'] - p['nencho_refund']


# ------------------------------------------------------------------ U3 登録案
def approved_pkg():
    p = run(snap_freee_csv(), settings()).to_dict()
    p['findings'] = [f for f in p['findings'] if f['severity'] != 'critical']
    return approval.approve(p, 'a', 'b', [f['fingerprint'] for f in p['findings'] if f['severity'] == 'warning'], p['hashes']['package'],
                            require_expert_review=False)


def test_posting_requires_approval_and_balances():
    p = run(snap_freee_csv(), settings()).to_dict()
    with pytest.raises(posting.NotApproved):
        posting.plan(p)
    ap = approved_pkg()
    pl = posting.plan(ap)
    assert pl['entries'] and pl['package_hash'] == ap['hashes']['package']
    for e in pl['entries']:
        assert sum(l['amount'] for l in e['lines'] if l['side'] == 'debit') == sum(l['amount'] for l in e['lines'] if l['side'] == 'credit')
    fj = json.loads(posting.freee_json(ap, 999001))
    assert fj['send'] is False and all(b['adjustment'] and b['details'][0]['account_item_id'] is None for b in fj['manual_journals'])
    csv_txt = posting.tkc_csv(ap).decode('cp932')
    assert csv_txt.splitlines()[0].startswith('伝票日付') and '2026/09/30' in csv_txt
    bad = dict(ap)
    bad['approvals'] = [{**ap['approvals'][-1], 'package_hash': 'x'}]
    with pytest.raises(posting.NotApproved):
        posting.plan(bad)


def test_posting_module_has_no_network():
    import inspect
    src = inspect.getsource(posting)
    assert 'httpx' not in src and 'requests' not in src and 'urllib' not in src


# ------------------------------------------------------------------ U1 事務所の自動運転
def test_office_board(office_dir, tmp_path):
    st = store(tmp_path)
    b = office.run_office(office_dir / '登録簿.json', st, TODAY)
    by = {r['code']: r for r in b['clients']}
    assert by['A001']['status'] == 'review' and by['A001']['review_handoff']['code'] == 'HANDOFF_OK'
    assert by['B002']['due'] == '2027-01-04'  # 延長1か月：12/31 → 年末年始を越えて 1/4
    assert by['B002']['uncertain']  # 事業年度を推定
    assert by['C003']['status'] == 'waiting' and '試算表（貸借対照表）' in by['C003']['missing']
    assert by['D004']['review_handoff']['code'] == 'HANDOFF_DIGEST'
    assert b['nencho'][0]['code'] == 'A001' and b['nencho'][0]['after']['payment']['withholding_special']
    # 2回目：入力が同じなら作り直さない
    b2 = office.run_office(office_dir / '登録簿.json', st, TODAY)
    assert all(not r.get('rebuilt') for r in b2['clients'] if r['status'] != 'waiting')
    assert {r['code']: r['package_id'] for r in b2['clients'] if r.get('package_id')} == {r['code']: r['package_id'] for r in b['clients'] if r.get('package_id')}
    out = tmp_path / 'out'
    office_outputs.write_board(out, b)
    pb = json.loads((out / 'ボード.json').read_text(encoding='utf-8'))
    assert all(not k.startswith('_') for r in pb['nencho'] for k in r)
    assert '事務所ボード' in (out / 'ボード.html').read_text(encoding='utf-8')


def test_office_changed_after_approval(office_dir, tmp_path):
    st = store(tmp_path)
    b = office.run_office(office_dir / '登録簿.json', st, TODAY, only={'A001'})
    pid = b['clients'][0]['package_id']
    rec = st.load(pid)
    pkg = rec['package']
    rec['package'] = approval.approve(pkg, office.AUTOPILOT_PREPARER, 'reviewer@example.invalid',
                                      [f['fingerprint'] for f in pkg['findings'] if f['severity'] == 'warning'], pkg['hashes']['package'], require_expert_review=False)
    st.save(pid, rec)
    b = office.run_office(office_dir / '登録簿.json', st, TODAY, only={'A001'})
    assert b['clients'][0]['status'] == 'approved'
    out = tmp_path / 'out'
    made = office_outputs.write_client_files(out, b['clients'][0], st.load(pid))
    assert '登録案_TKC仕訳.csv' in made
    # 資料を変える → 新しいパッケージ・承認後に資料が変わった
    j = office_dir / 'clients' / 'A001' / '仕訳帳_2025-10_2026-09.csv'
    j.write_bytes(j.read_bytes() + b'\n')
    b = office.run_office(office_dir / '登録簿.json', st, TODAY, only={'A001'})
    r = b['clients'][0]
    assert r['rebuilt'] and r['package_id'] != pid and r['status'] == 'changed_after_approval'
    assert st.load(r['package_id'])['meta']['supersedes'] == pid


def test_office_error_keeps_link_to_approved(office_dir, tmp_path):
    st = store(tmp_path)
    b = office.run_office(office_dir / '登録簿.json', st, TODAY, only={'A001'})
    pid = b['clients'][0]['package_id']
    rec = st.load(pid)
    pkg = rec['package']
    rec['package'] = approval.approve(pkg, office.AUTOPILOT_PREPARER, 'r', [f['fingerprint'] for f in pkg['findings'] if f['severity'] == 'warning'],
                                      pkg['hashes']['package'], require_expert_review=False)
    st.save(pid, rec)
    a = office_dir / 'clients' / 'A001'
    shutil.copy(a / '仕訳帳_2025-10_2026-09.csv', a / '仕訳帳_重複.csv')
    assert office.run_office(office_dir / '登録簿.json', st, TODAY, only={'A001'})['clients'][0]['status'] == 'import_error'
    (a / '仕訳帳_重複.csv').unlink()
    j = a / '仕訳帳_2025-10_2026-09.csv'
    j.write_bytes(j.read_bytes() + b'\n')
    assert office.run_office(office_dir / '登録簿.json', st, TODAY, only={'A001'})['clients'][0]['status'] == 'changed_after_approval'
    # 承認し直す前にもう一度変わっても、承認後に変わった印は消えない
    j.write_bytes(j.read_bytes() + b'\n')
    r = office.run_office(office_dir / '登録簿.json', st, TODAY, only={'A001'})['clients'][0]
    assert r['rebuilt'] and r['status'] == 'changed_after_approval' and r['changed_after_approval'] == pid


def test_office_import_errors(office_dir, tmp_path):
    shutil.copy(office_dir / 'clients' / 'C003' / '仕訳帳_2025-11_2026-10.csv', office_dir / 'clients' / 'C003' / '仕訳帳_古い.csv')
    b = office.run_office(office_dir / '登録簿.json', store(tmp_path), TODAY, only={'C003'})
    assert b['clients'][0]['status'] == 'import_error' and '同じ種類の資料' in b['clients'][0]['error']


def test_office_registry_guards(office_dir, tmp_path):
    reg = json.loads((office_dir / '登録簿.json').read_text(encoding='utf-8'))
    def save(r):
        (office_dir / 'r.json').write_text(json.dumps(r, ensure_ascii=False), encoding='utf-8')
        return office_dir / 'r.json'
    bad = json.loads(json.dumps(reg))
    bad['clients'][0]['inbox'] = '../../etc'
    with pytest.raises(office.RegistryError):
        office.load_registry(save(bad))
    bad = json.loads(json.dumps(reg))
    bad['clients'][1]['code'] = bad['clients'][0]['code']
    with pytest.raises(office.RegistryError):
        office.load_registry(save(bad))
    bad = json.loads(json.dumps(reg))
    bad['clients'][0]['memo'] = '1234-5678-9012'
    with pytest.raises(MyNumberRejected):
        office.load_registry(save(bad))
    # freee API：テスト事業所の許可リストにない事業所は取りに行かない
    api = json.loads(json.dumps(reg))
    api['clients'] = [{**reg['clients'][0], 'source': 'freee_api', 'freee_company_id': 999001}]
    b = office.run_office(save(api), store(tmp_path), TODAY)
    assert b['clients'][0]['status'] == 'import_error' and 'HOJINZEI_FREEE_TEST_COMPANIES' in b['clients'][0]['error']
    # 申告済みの期は対象外
    fl = json.loads(json.dumps(reg))
    fl['clients'] = [{**reg['clients'][0], 'filed_through': '2026-09-30'}]
    b = office.run_office(save(fl), store(tmp_path), TODAY)
    assert b['clients'][0]['status'] == 'not_applicable'


def test_handoff_written_by_review_app_matches():
    """自計化レビュー（JS、src/v44/handoff.js）が同じ freee の仕訳帳から書き出した引継ぎ（tests/ui-handoff.js で作成）と、決算側の集計が一致する。"""
    raw = (D / '決算への引継ぎ_自計化レビューで書き出し.json').read_bytes()
    snap = snap_freee_csv()
    fs, sm = handoff.check(snap, ('x.json', raw), False)
    assert sm['matched'], [f['message'] for f in fs]
    assert codes(fs) == {'HANDOFF_INCOMPLETE'}  # 最終確認をしないで書き出したもの
    assert json.loads(raw)['journal_digest']['lines_sha256'] == handoff.digest(snap.journal)['lines_sha256']


def test_handoff_normalization_vectors_shared_with_review_app():
    """正規化の共通テストベクトル（自計化レビュー側の tests/ui-handoff.js と同じファイル）。会議②#8。"""
    from app.services.importer import parse_amount
    from connectors.standard import JLine
    V = json.loads((Path(__file__).parent / 'fixtures' / 'handoff' / 'norm_vectors.json').read_text(encoding='utf-8'))
    assert [handoff.norm_account(a) for a, _ in V['account']] == [b for _, b in V['account']]
    assert [handoff.norm_tax(a) for a, _ in V['tax']] == [b for _, b in V['tax']]
    assert [handoff.norm_company(a) for a, _ in V['company']] == [b for _, b in V['company']]
    assert [parse_amount(a) for a, _ in V['tax_amount']] == [b for _, b in V['tax_amount']]
    L = V['line_key']['line']
    j = JLine(on=date.fromisoformat(L['date']), entry_no='1', side=L['side'], account=L['account'], amount=L['amount'], tax_code=L['tax'],
              tax_amount=parse_amount(L['tax_amount']))
    key = json.dumps(handoff.line_key(j), ensure_ascii=False, separators=(',', ':'))
    assert key == V['line_key']['json']
    assert hashlib.sha256(key.encode()).hexdigest() == V['line_key']['sha256']


def test_handoff_tax_change_is_detected_and_missing_tax_is_unmatchable():
    """税区分だけ・税額だけの変更も「仕訳が変わった」になる。片方に税額の列がなければ「照合不能」。会議②#3。"""
    import dataclasses
    snap = snap_freee_csv()
    i = next(k for k, l in enumerate(snap.journal) if l.tax_code)
    good = handoff.digest(snap.journal)

    def export(journal):
        dg = handoff.digest(journal)
        return json.dumps({'schema': handoff.SCHEMA, 'company': {'name': snap.company_name, 'period_start': snap.period_start.isoformat(),
                           'period_end': snap.period_end.isoformat()}, 'final_review': {'complete': True}, 'open': {}, 'journal_digest': dg},
                          ensure_ascii=False).encode()
    changed = list(snap.journal)
    changed[i] = dataclasses.replace(changed[i], tax_code='対象外' if changed[i].tax_code != '対象外' else '課税売上10%')
    fs, sm = handoff.check(snap, ('x.json', export(changed)), False)
    assert not sm['matched'] and 'HANDOFF_DIGEST' in codes(fs)
    assert handoff.digest(changed)['cells'] == good['cells']  # 科目×月の合計は同じ
    no_tax = [dataclasses.replace(l, tax_amount=None) for l in snap.journal]
    fs, sm = handoff.check(snap, ('x.json', export(no_tax)), False)
    assert {'HANDOFF_TAX_UNAVAILABLE', 'HANDOFF_DIGEST'} <= codes(fs) and not sm['matched']


# ------------------------------------------------------------------ 会議②の指摘の確認
@pytest.mark.parametrize('pay,submit', [(300_000, False), (300_001, True)])
def test_2026_small_leaver_boundary(pay, submit):
    """令和8年分：年の中途で退職した人は、支払金額30万円以下なら税務署への提出も給与支払報告書も不要（No.7411）。"""
    raw = nencho_raw()
    e = raw['employees'][-1]
    e.update(left_on='2026-03-31', municipality='架空市', payments=[{'paid_on': '2026-03-25', 'gross': pay, 'tax_withheld': 0}])
    row = next(r for r in after_of(raw)['rows'] if r['社員番号'] == e['code'])
    assert row['税務署への提出'] == ('提出' if submit else '不要')
    assert row['給与支払報告書'].startswith('提出' if submit else '不要')


def test_payment_is_provisional_when_months_missing_or_refund_remains():
    raw = nencho_raw()
    a = after_of(raw, withholding_special=True)
    assert a['payment']['confirmed'] == (not a['payment']['review'])
    for x in raw['employees']:
        x['payments'] = [p for p in x['payments'] if p['paid_on'][5:7] != '08']
    a = after_of(raw, withholding_special=True)
    assert not a['payment']['confirmed'] and any('8月' in w for w in a['payment']['review'])
    assert 'AFTER_PAY_MONTHS' in codes(a['findings'])
    # 超過額が源泉より多い：納付額は0、残りは繰越（要確認）
    r = run_nencho(input_from_json(nencho_raw()))
    r.pop('files')
    r = json.loads(json.dumps(r, default=str))
    for x in r['employees']:
        if x['status'] == 'adjusted':
            x['summary']['diff'] = -10_000_000
    a = nencho_after.run(nencho_raw(), r, True)
    assert a['payment']['due'] == 0 and a['payment']['refund_carry'] > 0 and not a['payment']['confirmed']


def _nencho_registry(office_dir, **cfg):
    reg = json.loads((office_dir / '登録簿.json').read_text(encoding='utf-8'))
    for c in reg['clients']:
        if c.get('nencho'):
            c['nencho'].update(cfg)
    p = office_dir / '登録簿.json'
    p.write_text(json.dumps(reg, ensure_ascii=False), encoding='utf-8')
    return p, next(c for c in reg['clients'] if c.get('nencho'))


def test_nencho_finalized_needs_hash_and_detects_change(office_dir, tmp_path):
    """年調の確定：確定日だけでは確定済みにしない。確認番号が今の入力・計算と合えば確定済み、合わなければ「確定後に入力が変わった」（会議②#2）。"""
    p, c = _nencho_registry(office_dir, finalized_on='2026-12-10')
    n = office.run_office(p, store(tmp_path), TODAY)['nencho'][0]
    assert n['status'] == 'review' and 'finalized_hash' in n['next_action']
    h = n['nencho_hash']
    p, c = _nencho_registry(office_dir, finalized_on='2026-12-10', finalized_hash=h[:16])
    assert office.run_office(p, store(tmp_path), TODAY)['nencho'][0]['status'] == 'approved'
    p, c = _nencho_registry(office_dir, finalized_on='2026-12-10', finalized_hash=h[:8])  # 短すぎる番号は使わない
    assert office.run_office(p, store(tmp_path), TODAY)['nencho'][0]['status'] == 'review'
    # 確定したあとに入力が変わる
    p, c = _nencho_registry(office_dir, finalized_on='2026-12-10', finalized_hash=h[:16])
    ip = office_dir / c['nencho']['input']
    raw = json.loads(ip.read_text(encoding='utf-8'))
    raw['employees'][0]['payments'][0]['gross'] += 1000
    ip.write_text(json.dumps(raw, ensure_ascii=False), encoding='utf-8')
    n = office.run_office(p, store(tmp_path), TODAY)['nencho'][0]
    assert n['status'] == 'changed_after_approval' and n['status_label'] == '確定後に入力が変わった' and n['nencho_hash'] != h


def test_inbox_rejects_links_outside(office_dir, tmp_path):
    """置き場所のリンクは使わない（置き場所の外のファイルを読まない。会議②#4）。"""
    reg = json.loads((office_dir / '登録簿.json').read_text(encoding='utf-8'))
    c = reg['clients'][0]
    inbox = office_dir / (c.get('inbox') or c['code'])
    outside = tmp_path / '外のファイル'
    outside.mkdir()
    secret = outside / '固定資産台帳_外.csv'
    secret.write_text('資産名,当期償却額\nA,1\n', encoding='utf-8')
    (inbox / '固定資産台帳_リンク.csv').symlink_to(secret)
    r = next(x for x in office.run_office(office_dir / '登録簿.json', store(tmp_path), TODAY)['clients'] if x['code'] == c['code'])
    assert r['status'] == 'import_error' and 'リンク' in r['error']


def test_fixed_assets_duplicates_missing_and_account_totals():
    snap = snap_freee_csv()
    book = sum(r.debit - r.credit for r in snap.tb if r.name == '減価償却費')
    # 同じ資産の行が2つ・金額の欄が空・科目ごとの期末簿価が試算表と違う
    fs, _ = fixed_assets.check(snap, fa_csv(book, 'PC,器具備品,2020/04/01,500000,100000,0,0,,\nPC,器具備品,2020/04/01,500000,100000,0,0,,\n'))
    assert {'FA_DUP', 'FA_MISSING'} <= codes(fs)
    tb = {r.name: r for r in snap.tb}
    acc = next((n for n in ('建物', '工具器具備品', '器具備品', '車両運搬具') if n in tb), None)
    if acc:
        line = f'X,{acc},2016/10/01,1,{tb[acc].closing},0,0,0,{tb[acc].closing}\n'
        fs, _ = fixed_assets.check(snap, ('固定資産台帳.csv', ('資産名,勘定科目,取得日,取得価額,期首帳簿価額,当期取得,当期除却,当期償却額,期末帳簿価額\n' + line).encode()))
        assert 'FA_ACCOUNT_DIFF' not in codes(fs)
        fs, _ = fixed_assets.check(snap, ('固定資産台帳.csv', ('資産名,勘定科目,取得日,取得価額,期首帳簿価額,当期取得,当期除却,当期償却額,期末帳簿価額\n' + line.replace(f',{tb[acc].closing}\n', f',{tb[acc].closing - 1}\n')).encode()))
        assert 'FA_ACCOUNT_DIFF' in codes(fs)
