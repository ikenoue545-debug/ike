"""事務所の自動運転（設計書 07）の架空データ：登録簿と、顧問先4社の置き場所を作る。数字・会社・人はすべて架空。

  cd hojinzei/backend && .venv/bin/python ../samples/autopilot/office/make.py
"""
from __future__ import annotations

import json
import shutil
import sys
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT.parents[1] / 'backend'))

from autopilot import handoff  # noqa: E402
from connectors import freee_csv  # noqa: E402

AOBA = ROOT / 'aoba'
START, END = date(2025, 10, 1), date(2026, 9, 30)


def reset(d: Path) -> Path:
    if d.exists():
        shutil.rmtree(d)
    d.mkdir(parents=True)
    return d


def copy(src: Path, dst: Path) -> None:
    for p in src.iterdir():
        shutil.copy(p, dst / p.name)


def handoff_json(name: str, journal, reviewer: str, complete: bool = True) -> bytes:
    dg = handoff.digest(journal)
    return json.dumps({'schema': handoff.SCHEMA, 'app': '自計化レビュー 4.4b', 'exported_at': '2026-11-20T09:00:00+09:00',
                       'company': {'name': name, 'period_start': START.isoformat(), 'period_end': END.isoformat()},
                       'final_review': {'complete': complete, 'reviewer': reviewer, 'at': '2026-11-20T08:55:00+09:00', 'token': 'demo-token'},
                       'open': {'tasks': 0 if complete else 3, 'manual': 0}, 'journal_digest': dg}, ensure_ascii=False, indent=1).encode('utf-8')


def main() -> None:
    files = {k: (p.name, p.read_bytes()) for k, p in (('journal', AOBA / 'freee' / '仕訳帳_2025-10_2026-09.csv'),
                                                    ('trial_bs', AOBA / 'freee' / '試算表_貸借対照表_2026-09.csv'),
                                                    ('trial_pl', AOBA / 'freee' / '試算表_損益計算書_2026-09.csv'))}
    snap = freee_csv.load('', START, END, files)
    dep = sum(r.debit - r.credit for r in snap.tb if r.name == '減価償却費')

    # A001 あおば商会：freee・記帳レビュー済み・固定資産台帳あり・年調あり
    a = reset(HERE / 'clients' / 'A001')
    copy(AOBA / 'freee', a)
    (a / '決算への引継ぎ.json').write_bytes(handoff_json('株式会社あおば商会（架空）', snap.journal, '確認者B（架空）'))
    (a / '固定資産台帳_2026-09.csv').write_text(
        '資産名,勘定科目,取得日,取得価額,期首帳簿価額,当期取得,当期除却,当期償却額,期末帳簿価額,償却方法\n'
        f'本社建物（架空）,建物,2016/10/01,4000000,3200000,0,0,{dep},{3200000 - dep},定額法\n'
        '複合機（架空）,工具器具備品,2026/09/20,280000,0,280000,0,0,280000,定額法\n', encoding='utf-8')
    shutil.copy(AOBA / 'settings.json', a / 'settings.json')
    nen = json.loads((ROOT / 'nencho_aoba_2026.json').read_text(encoding='utf-8'))
    for i, e in enumerate(nen['employees']):
        e['municipality'] = '架空市' if i < 3 else '架空町'
        e['officer'] = i == 0
    (a / 'nencho_2026.json').write_text(json.dumps(nen, ensure_ascii=False, indent=1), encoding='utf-8')

    # B002 みどり工房：TKC（同じ架空の帳簿を TKC の形で）
    b = reset(HERE / 'clients' / 'B002')
    copy(AOBA / 'tkc', b)
    shutil.copy(AOBA / 'settings.json', b / 'settings.json')

    # C003 さくら食堂：freee・仕訳帳だけ置いてある（試算表待ち）
    c = reset(HERE / 'clients' / 'C003')
    shutil.copy(AOBA / 'freee' / '仕訳帳_2025-10_2026-09.csv', c / '仕訳帳_2025-11_2026-10.csv')
    shutil.copy(AOBA / 'settings.json', c / 'settings.json')

    # D004 ひかり設計：freee・記帳レビューのあとに仕訳が1行変わった
    d = reset(HERE / 'clients' / 'D004')
    copy(AOBA / 'freee', d)
    changed = list(snap.journal)
    i = next(k for k, l in enumerate(changed) if l.account == '消耗品費')
    from dataclasses import replace
    changed[i] = replace(changed[i], amount=changed[i].amount - 1100)
    j = next(k for k, l in enumerate(changed) if l.entry_no == changed[i].entry_no and l.side != changed[i].side)
    changed[j] = replace(changed[j], amount=changed[j].amount - 1100)
    (d / '決算への引継ぎ.json').write_bytes(handoff_json('株式会社ひかり設計（架空）', changed, '確認者C（架空）'))
    shutil.copy(AOBA / 'settings.json', d / 'settings.json')
    s = json.loads((d / 'settings.json').read_text(encoding='utf-8'))
    s['require_review_handoff'] = True
    (d / 'settings.json').write_text(json.dumps(s, ensure_ascii=False, indent=1), encoding='utf-8')

    reg = {'schema': 'hojinzei-office/1', 'clients': [
        {'code': 'A001', 'name': '株式会社あおば商会（架空）', 'software': 'freee', 'source': 'freee_csv', 'fiscal_end': '09',
         'current_period': {'start': '2025-10-01', 'end': '2026-09-30'}, 'settings': 'clients/A001/settings.json', 'inbox': 'clients/A001',
         'prior_year': {'corporate_tax': 640000, 'months': 12, 'consumption_tax_national': 760000},
         'nencho': {'input': 'clients/A001/nencho_2026.json', 'withholding_special': True}, 'staff': '担当A（架空）'},
        {'code': 'B002', 'name': '有限会社みどり工房（架空）', 'software': 'tkc', 'source': 'tkc_csv', 'fiscal_end': '09',
         'settings': 'clients/B002/settings.json', 'inbox': 'clients/B002',
         'extensions': {'corporate': {'months': 1, 'approved_on': '2020-11-15', 'evidence': '申告期限の延長の特例の申請書の控え（架空）'},
                        'prefectural': {'months': 1, 'approved_on': '2020-11-15', 'evidence': '同（架空）'},
                        'municipal': {'months': 1, 'approved_on': '2020-11-15', 'evidence': '同（架空）'},
                        'consumption': {'filed_on': '2021-11-20', 'evidence': '消費税申告期限延長届出書の控え（架空）'}},
         'prior_year': {'corporate_tax': 4200000, 'months': 12, 'consumption_tax_national': 5200000}, 'staff': '担当B（架空）'},
        {'code': 'C003', 'name': '株式会社さくら食堂（架空）', 'software': 'freee', 'source': 'freee_csv', 'fiscal_end': '10',
         'settings': 'clients/C003/settings.json', 'inbox': 'clients/C003', 'staff': '担当A（架空）'},
        {'code': 'D004', 'name': '株式会社ひかり設計（架空）', 'software': 'freee', 'source': 'freee_csv', 'fiscal_end': '09',
         'current_period': {'start': '2025-10-01', 'end': '2026-09-30'}, 'settings': 'clients/D004/settings.json', 'inbox': 'clients/D004',
         'prior_year': {'corporate_tax': 150000, 'months': 12, 'consumption_tax_national': 300000}, 'staff': '担当C（架空）'},
    ]}
    (HERE / '登録簿.json').write_text(json.dumps(reg, ensure_ascii=False, indent=1), encoding='utf-8')
    print('ok')


if __name__ == '__main__':
    main()
