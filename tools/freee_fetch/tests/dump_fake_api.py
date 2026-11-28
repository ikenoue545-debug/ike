"""テスト用：架空の freee API の応答（fake_api）と、Python の変換結果を1つの JSON に書き出す。
拡張機能（JavaScript）の取得・変換のテスト（tests/ui-extension-api.js）が、架空の freee API の応答と、比べる正解として使う。
  python3 -I tools/freee_fetch/tests/dump_fake_api.py <出力ファイル>
"""
import json
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
import freee_convert as C  # noqa: E402
import fake_api as F  # noqa: E402

NAME = "やまだデザイン事務所（架空）"
months = C.month_list("2026-01-01", "2026-12-31")
out = {"company": {"id": 1, "display_name": NAME, "fiscal_years": [{"start_date": "2025-01-01", "end_date": "2025-12-31"}, {"start_date": "2026-01-01", "end_date": "2026-12-31"}]},
       "bs": {}, "pl": {}, "journals": {}, "expected": {}}
for dim, n in [("partner", "party"), ("item", "item"), ("section", "department")]:
    bs = F.bs_responses(f"bs-{n}-2026.csv", dim, months)
    single, whole = F.pl_responses(f"pl-{n}-2026.csv", dim, months)
    out["bs"][dim] = bs
    out["pl"][dim] = {"single": single, "whole": whole}
    out["expected"][f"bs-{dim}"] = C.monthly_bs(NAME, dim, months, bs)[0]
    out["expected"][f"pl-{dim}"] = C.monthly_pl(NAME, dim, months, single, whole)[0]
for y in ("2025", "2026"):
    raw = (F.FIXTURES.parent / f"journal-{y}.csv").read_bytes()
    out["journals"][y] = raw.decode("utf-8-sig")
    out["expected"][f"journal-{y}"] = C.journal_csv(NAME, raw, start=f"{y}-01-01", end=f"{y}-12-31")[0]
pathlib.Path(sys.argv[1]).write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
