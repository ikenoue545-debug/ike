"""変換のテスト（架空のデータだけ）。  python3 -m unittest discover -s tools/freee_fetch/tests"""
import csv
import io
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import freee_convert as C  # noqa: E402
import fake_api as F  # noqa: E402

NAME = "やまだデザイン事務所（架空）"
MONTHS = C.month_list("2026-01-01", "2026-12-31")
ROOT = pathlib.Path(__file__).resolve().parents[3]


def rows(text):
    return list(csv.reader(io.StringIO(text)))


def without_code(rs):
    """API の試算表には勘定科目コードがないため、比べるときはコードの列を空にする（違いとして記録済み）。"""
    return [[""] + r[1:] if i >= 2 else r for i, r in enumerate(rs)]


class MonthlyBS(unittest.TestCase):
    def check(self, fixture, dim, **kw):
        out, st = C.monthly_bs(NAME, dim, MONTHS, F.bs_responses(fixture, dim, MONTHS, **kw))
        want = (F.FIXTURES / fixture).read_text(encoding="utf-8")
        self.assertEqual(without_code(rows(out)), without_code(rows(want)))
        self.assertTrue(out.endswith("\n") and "\r" not in out and not out.startswith("﻿"))
        return out, st

    def test_partner_matches_manual_csv(self):
        out, st = self.check("bs-party-2026.csv", "partner")
        self.assertEqual(st.filled_unselected, 0)
        self.assertEqual(st.missing_cells, 0)

    def test_item_and_section_match_manual_csv(self):
        self.check("bs-item-2026.csv", "item")
        self.check("bs-department-2026.csv", "section")

    def test_unselected_filled_from_difference_when_api_omits_it(self):
        _, st = self.check("bs-party-2026.csv", "partner", omit_unselected=True)
        self.assertGreater(st.filled_unselected, 0)

    def test_category_rows_after_children_are_reordered(self):
        self.check("bs-party-2026.csv", "partner", categories_last=True)

    def test_title_and_header(self):
        out, _ = self.check("bs-party-2026.csv", "partner")
        r = rows(out)
        self.assertEqual(r[0], [f"月次推移：貸借対照表_{NAME}（期間：2026年01月～2026年12月、表示単位：円）"])
        self.assertEqual(r[1][:4], ["勘定科目コード", "", "取引先", "期首"])

    def test_not_up_to_date_stops(self):
        resp = F.bs_responses("bs-party-2026.csv", "partner", MONTHS)
        resp["2026-03"]["up_to_date"] = False
        with self.assertRaises(C.ConvertError):
            C.monthly_bs(NAME, "partner", MONTHS, resp)

    def test_non_integer_amount_stops(self):
        resp = F.bs_responses("bs-party-2026.csv", "partner", MONTHS)
        resp["2026-02"]["trial_bs"]["balances"][0]["closing_balance"] = 1.5
        with self.assertRaises(C.ConvertError):
            C.monthly_bs(NAME, "partner", MONTHS, resp)

    def test_missing_month_stops(self):
        resp = F.bs_responses("bs-party-2026.csv", "partner", MONTHS)
        del resp["2026-05"]
        with self.assertRaises(C.ConvertError):
            C.monthly_bs(NAME, "partner", MONTHS, resp)

    def test_missing_row_in_a_month_becomes_blank_not_zero(self):
        resp = F.bs_responses("bs-party-2026.csv", "partner", MONTHS)
        bal = resp["2026-04"]["trial_bs"]["balances"]
        resp["2026-04"]["trial_bs"]["balances"] = [b for b in bal if b.get("account_item_name") != "売掛金"]
        out, st = C.monthly_bs(NAME, "partner", MONTHS, resp)
        line = next(r for r in rows(out) if len(r) > 2 and r[1] == "売掛金" and r[2] == "")
        self.assertEqual(line[3 + 4], "")   # 期首, 1月, 2月, 3月, 4月 → 4月は空欄
        self.assertGreater(st.missing_cells, 0)

    def test_error_message_has_no_names_or_amounts(self):
        resp = F.bs_responses("bs-party-2026.csv", "partner", MONTHS)
        resp["2026-02"]["trial_bs"]["balances"][0]["closing_balance"] = "47800"
        try:
            C.monthly_bs(NAME, "partner", MONTHS, resp)
        except C.ConvertError as e:
            msg = str(e)
        self.assertNotIn("現金", msg)
        self.assertNotIn("47800", msg)
        self.assertNotIn(NAME, msg)


class MonthlyPL(unittest.TestCase):
    def check(self, fixture, dim, **kw):
        single, whole = F.pl_responses(fixture, dim, MONTHS, **kw)
        out, st = C.monthly_pl(NAME, dim, MONTHS, single, whole)
        want = (F.FIXTURES / fixture).read_text(encoding="utf-8")
        self.assertEqual(without_code(rows(out)), without_code(rows(want)))
        return out, st

    def test_partner_item_section_match_manual_csv(self):
        self.check("pl-party-2026.csv", "partner")
        self.check("pl-item-2026.csv", "item")
        self.check("pl-department-2026.csv", "section")

    def test_unselected_filled_when_omitted(self):
        _, st = self.check("pl-party-2026.csv", "partner", omit_unselected=True)
        self.assertGreater(st.filled_unselected, 0)

    def test_month_sum_must_equal_period_total(self):
        single, whole = F.pl_responses("pl-party-2026.csv", "partner", MONTHS)
        for b in whole["trial_pl"]["balances"]:
            if b.get("account_item_name") == "通信費":
                b["closing_balance"] += 1
        with self.assertRaises(C.ConvertError) as cm:
            C.monthly_pl(NAME, "partner", MONTHS, single, whole)
        self.assertIn("期間累計", str(cm.exception))


class Journal(unittest.TestCase):
    def test_keeps_columns_and_adds_company(self):
        raw = (ROOT / "tests" / "fixtures" / "journal-2026.csv").read_bytes()
        out, n = C.journal_csv(NAME, raw)
        src = rows(raw.decode("utf-8-sig"))
        got = rows(out.lstrip("﻿"))
        self.assertEqual(n, len([r for r in src[1:] if any(r)]))
        self.assertEqual(got[0], src[0] + ["事業所名"])
        self.assertEqual([r[:-1] for r in got[1:]], [r for r in src[1:] if any(r)])
        self.assertTrue(all(r[-1] == NAME for r in got[1:]))
        self.assertTrue(out.startswith("﻿"))

    def test_sjis(self):
        raw = (ROOT / "tests" / "fixtures" / "journal-2026-sjis.csv").read_bytes()
        _, n = C.journal_csv(NAME, raw, encoding="sjis")
        self.assertGreater(n, 0)

    def test_missing_required_columns_stop(self):
        with self.assertRaises(C.ConvertError):
            C.journal_csv(NAME, "日付,金額\n2026/01/01,100\n".encode())


class Months(unittest.TestCase):
    def test_fiscal_year_across_calendar_years(self):
        self.assertEqual(C.month_list("2025-04-01", "2026-03-31")[0], "2025-04")
        self.assertEqual(len(C.month_list("2025-04-01", "2026-03-31")), 12)
        self.assertEqual(C.month_list("2026-07-15", "2026-09-30"), ["2026-07", "2026-08", "2026-09"])


if __name__ == "__main__":
    unittest.main()


class Robustness(unittest.TestCase):
    def test_duplicate_account_row_stops(self):
        resp = F.bs_responses("bs-party-2026.csv", "partner", MONTHS)
        bal = resp["2026-02"]["trial_bs"]["balances"]
        bal.append(dict(bal[0]))
        with self.assertRaises(C.ConvertError):
            C.monthly_bs(NAME, "partner", MONTHS, resp)

    def test_category_cycle_stops(self):
        resp = F.bs_responses("bs-party-2026.csv", "partner", MONTHS)
        for m in MONTHS:
            for b in resp[m]["trial_bs"]["balances"]:
                if b.get("account_category_name") == "資産" and "account_item_id" not in b:
                    b["parent_account_category_name"] = "流動資産"
        with self.assertRaises(C.ConvertError):
            C.monthly_bs(NAME, "partner", MONTHS, resp)

    def test_explicit_unselected_still_reconciled(self):
        resp = F.bs_responses("bs-party-2026.csv", "partner", MONTHS)
        for b in resp["2026-03"]["trial_bs"]["balances"]:
            if b.get("account_item_name") == "普通預金":   # 「未選択」の内訳が明示されている科目
                b["partners"][1]["closing_balance"] += 100
        _, st = C.monthly_bs(NAME, "partner", MONTHS, resp)
        self.assertGreater(st.tag_mismatch, 0)

    def test_wide_journal_row_stops(self):
        with self.assertRaises(C.ConvertError):
            C.journal_csv(NAME, "取引日,借方勘定科目,借方金額,貸方勘定科目,貸方金額\n2026/01/01,現金,1,売上高,1,余分\n".encode())

    def test_pl_total_rows_are_checked_too(self):
        single, whole = F.pl_responses("pl-party-2026.csv", "partner", MONTHS)
        for b in whole["trial_pl"]["balances"]:
            if b.get("account_category_name") == "営業損益" and "account_item_id" not in b:
                b["closing_balance"] += 1
        with self.assertRaises(C.ConvertError):
            C.monthly_pl(NAME, "partner", MONTHS, single, whole)


class Round2(unittest.TestCase):
    def test_journal_outside_range_stops(self):
        raw = (ROOT / "tests" / "fixtures" / "journal-2026.csv").read_bytes()
        C.journal_csv(NAME, raw, start="2026-01-01", end="2026-12-31")
        with self.assertRaises(C.ConvertError):
            C.journal_csv(NAME, raw, start="2026-01-01", end="2026-06-30")

    def test_unselected_missing_in_some_months_is_filled_per_month(self):
        resp = F.bs_responses("bs-party-2026.csv", "partner", MONTHS)
        for b in resp["2026-05"]["trial_bs"]["balances"]:
            if b.get("account_item_name") == "普通預金":
                b["partners"] = [t for t in b["partners"] if t["name"] is not None]
        out, _ = C.monthly_bs(NAME, "partner", MONTHS, resp)
        want = (F.FIXTURES / "bs-party-2026.csv").read_text(encoding="utf-8")
        self.assertEqual([r[1:] for r in rows(out)[2:]], [r[1:] for r in rows(want)[2:]])

    def test_bad_dates(self):
        with self.assertRaises(C.ConvertError):
            C.month_list("2026-12-31", "2026-01-01")
        with self.assertRaises(C.ConvertError):
            C.month_list("2026-13-01", "2027-01-01")
