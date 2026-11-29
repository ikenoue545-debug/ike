"""コマンドで全自動の流れを動かす（ネットワークは freee API を選んだときだけ、api.freee.co.jp にだけ送る）。

  python -m autopilot kessan --source freee_csv --bs BS.csv --pl PL.csv --journal 仕訳帳.csv --settings settings.json --start 2025-10-01 --end 2026-09-30 --company 名前 --out 出力先
  python -m autopilot kessan --source tkc_csv --tb 残高試算表.csv --journal 仕訳.csv ...
  python -m autopilot kessan --source freee_api --company-id 999001 --allow 999001 ...   （トークンは環境変数 FREEE_ACCESS_TOKEN）
  python -m autopilot nencho --input 年調.json --out 出力先
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import date
from pathlib import Path

from connectors import freee_api, freee_csv, tkc_csv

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
    a = ap.parse_args(argv)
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
