"""テスト用：架空の freee 応答（fake_api）から、freee_fetch と同じ変換で CSV を作り、指定したフォルダに書く。
  python3 tools/freee_fetch/tests/make_fake_outputs.py <フォルダ>
"""
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
import freee_convert as C  # noqa: E402
import fake_api as F  # noqa: E402

NAME = "やまだデザイン事務所（架空）"
out = pathlib.Path(sys.argv[1])
months = C.month_list("2026-01-01", "2026-12-31")
for dim, n in [("partner", "party"), ("item", "item"), ("section", "department")]:
    text, _ = C.monthly_bs(NAME, dim, months, F.bs_responses(f"bs-{n}-2026.csv", dim, months))
    (out / f"api-bs-{n}-2026.csv").write_text(text, encoding="utf-8")
    single, whole = F.pl_responses(f"pl-{n}-2026.csv", dim, months)
    text, _ = C.monthly_pl(NAME, dim, months, single, whole)
    (out / f"api-pl-{n}-2026.csv").write_text(text, encoding="utf-8")
for y in ("2025", "2026"):
    text, _ = C.journal_csv(NAME, (F.FIXTURES.parent / f"journal-{y}.csv").read_bytes())
    (out / f"api-journal-{y}.csv").write_text(text, encoding="utf-8", newline="")
