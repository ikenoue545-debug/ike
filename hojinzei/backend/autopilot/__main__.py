"""コマンドで全自動の流れを動かす（ネットワークは freee API を選んだときだけ、api.freee.co.jp にだけ送る）。

  python -m autopilot kessan --source freee_csv --bs BS.csv --pl PL.csv --journal 仕訳帳.csv --settings settings.json --start 2025-10-01 --end 2026-09-30 --company 名前 --out 出力先
  python -m autopilot kessan --source tkc_csv --tb 残高試算表.csv --journal 仕訳.csv ...
  python -m autopilot kessan --source freee_api --company-id 999001 --allow 999001 ...   （トークンは環境変数 FREEE_ACCESS_TOKEN）
  python -m autopilot nencho --input 年調.json --out 出力先
  python -m autopilot office --registry 登録簿.json --out 出力先 [--store パッケージの保存先] [--today 2026-11-29]
      （全顧問先の一括実行と事務所ボード。設計書 07 U1。freee API の顧問先は HOJINZEI_FREEE_TEST_COMPANIES の事業所だけ）
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import date
from pathlib import Path

from connectors import freee_api, freee_csv, tkc_csv
from connectors.standard import MyNumberRejected

from . import outputs
from .kessan import run
from .nencho import input_from_json, run_nencho


def _b(p):
    return (Path(p).name, Path(p).read_bytes())


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog='autopilot')
    sub = ap.add_subparsers(dest='cmd', required=True)
    k = sub.add_parser('kessan')
    k.add_argument('--source', choices=['freee_csv', 'tkc_csv', 'freee_api'], required=True)
    k.add_argument('--company', default='')
    k.add_argument('--start', required=True)
    k.add_argument('--end', required=True)
    k.add_argument('--bs')
    k.add_argument('--pl')
    k.add_argument('--tb')
    k.add_argument('--journal')
    k.add_argument('--company-id', type=int)
    k.add_argument('--allow', type=int, action='append', default=[])
    k.add_argument('--settings', required=True)
    k.add_argument('--out', required=True)
    n = sub.add_parser('nencho')
    n.add_argument('--input', required=True)
    n.add_argument('--out', required=True)
    o = sub.add_parser('office')
    o.add_argument('--registry', required=True)
    o.add_argument('--out', required=True)
    o.add_argument('--store', help='パッケージの保存先（画面と共有するならサーバーの HOJINZEI_DATA_DIR/autopilot）。既定は 出力先/_packages')
    o.add_argument('--today')
    o.add_argument('--only', action='append', default=[])
    a = ap.parse_args(argv)
    if a.cmd == 'office':
        from . import office, office_outputs
        out = Path(a.out)
        store = office.FileStore(Path(a.store) if a.store else out / '_packages', out / '_state')
        try:
            board = office.run_office(Path(a.registry), store, date.fromisoformat(a.today) if a.today else None,
                                      os.environ.get('FREEE_ACCESS_TOKEN'), only=set(a.only) or None,
                                      on_progress=lambda r: print(f'{r["code"]} {r.get("task", "kessan")}: {r["status_label"]}', file=sys.stderr))
        except (office.RegistryError, MyNumberRejected) as e:
            print(str(e), file=sys.stderr)
            return 2
        for r in board['clients']:
            office_outputs.write_client_files(out, r, store.load(r['package_id']) if r.get('package_id') else None)
        for r in board['nencho']:
            office_outputs.write_nencho_files(out, r)
        office_outputs.write_board(out, board)
        print(json.dumps(board['counts'], ensure_ascii=False))
        return 0
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    if a.cmd == 'nencho':
        r = run_nencho(input_from_json(json.loads(Path(a.input).read_text(encoding='utf-8'))))
        for name, raw in r.pop('files').items():
            (out / name).write_bytes(raw)
        (out / '年末調整_結果.json').write_text(json.dumps(r, ensure_ascii=False, indent=1, default=str), encoding='utf-8')
        print(json.dumps(r['totals'], ensure_ascii=False))
        return 0
    start, end = date.fromisoformat(a.start), date.fromisoformat(a.end)
    if a.source == 'freee_csv':
        files = {k2: _b(v) for k2, v in (('trial_bs', a.bs), ('trial_pl', a.pl), ('journal', a.journal)) if v}
        snap = freee_csv.load(a.company, start, end, files)
    elif a.source == 'tkc_csv':
        files = {k2: _b(v) for k2, v in (('trial_balance', a.tb), ('journal', a.journal)) if v}
        snap = tkc_csv.load(a.company, start, end, files)
    else:
        token = os.environ.get('FREEE_ACCESS_TOKEN')
        if not token:
            print('環境変数 FREEE_ACCESS_TOKEN がありません', file=sys.stderr)
            return 2
        snap = freee_api.load_ledger(freee_api.FreeeClient(token, a.company_id, set(a.allow)), start, end)
    pkg = run(snap, json.loads(Path(a.settings).read_text(encoding='utf-8'))).to_dict()
    (out / 'パッケージ.json').write_text(json.dumps(pkg, ensure_ascii=False, indent=1, default=str), encoding='utf-8')
    (out / '決算・申告パッケージ.xlsx').write_bytes(outputs.to_xlsx(pkg))
    (out / '転記表.csv').write_bytes(outputs.transcription_csv(pkg))
    (out / '確認用.html').write_text(outputs.to_html(pkg), encoding='utf-8')
    print(json.dumps({'counts': pkg['counts'], 'net_income': pkg['statements']['figures']['net_income'],
                      'hash': pkg['hashes']['package']}, ensure_ascii=False))
    return 0 if pkg['counts']['critical'] == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
