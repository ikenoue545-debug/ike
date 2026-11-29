"""段階0のツールの守り（通信しない）。python -I -m unittest discover -s tools/freee_stage0/tests"""
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import stage0 as S  # noqa: E402

CRLF = b"\r\n"


def form(cid: int) -> bytes:
    return b"--b" + CRLF + b'Content-Disposition: form-data; name="company_id"' + CRLF + CRLF + str(cid).encode() + CRLF + b"--b--"


class GuardTest(unittest.TestCase):
    def setUp(self):
        self.o = S.Owned()
        self.o.txns, self.o.deals, self.o.receipts, self.o.walletables = {11}, {21}, {31}, {41}

    def ok(self, m, p, cid=1):
        S.guard(m, p, self.o, cid)

    def ng(self, m, p, cid=1):
        with self.assertRaises(S.Stop, msg=f"{m} {p}"):
            S.guard(m, p, self.o, cid)

    def test_reads(self):
        for p in ["/api/1/companies", "/api/1/deals", "/api/1/deals/999", "/api/1/wallet_txns/999", "/api/1/account_items"]:
            self.ok("GET", p, None)

    def test_no_write_before_company_is_confirmed(self):
        self.ng("POST", "/api/1/deals", None)
        self.ng("POST", "/api/1/walletables", None)

    def test_writes_only_on_owned_objects(self):
        self.ok("POST", "/api/1/deals")
        self.ok("POST", "/api/1/wallet_txns/11/create_deal")
        self.ok("POST", "/api/1/wallet_txns/11/reconcile")
        self.ok("POST", "/api/1/wallet_txns/11/reset")
        self.ok("DELETE", "/api/1/deals/21")
        self.ok("DELETE", "/api/1/receipts/31")
        self.ok("DELETE", "/api/1/walletables/wallet/41")
        for m, p in [("POST", "/api/1/wallet_txns/12/create_deal"), ("POST", "/api/1/wallet_txns/12/reset"), ("DELETE", "/api/1/deals/22"),
                     ("DELETE", "/api/1/wallet_txns/12"), ("DELETE", "/api/1/receipts/32"), ("DELETE", "/api/1/walletables/bank_account/41"),
                     ("PUT", "/api/1/deals/21"), ("PATCH", "/api/1/deals/21"), ("POST", "/api/1/manual_journals"), ("DELETE", "/api/1/companies/1"),
                     ("POST", "/api/1/wallet_txns/11/create_transfer"), ("GET", "/api/1/receipts"), ("POST", "/api/1/deals/21/payments")]:
            self.ng(m, p)


class CompanyTest(unittest.TestCase):
    def test_before_confirm_only_listing_and_counts(self):
        S.check_company("GET", "/api/1/companies", None, None, None, None)
        S.check_company("GET", "/api/1/deals", {"company_id": 5, "limit": 1}, None, None, None)
        with self.assertRaises(S.Stop):
            S.check_company("POST", "/api/1/deals", None, b'{"company_id": 5}', "application/json", None)
        with self.assertRaises(S.Stop):
            S.check_company("GET", "/api/1/wallet_txns", {"company_id": 5}, None, None, None)

    def test_after_confirm_every_request_names_the_same_company(self):
        S.check_company("GET", "/api/1/wallet_txns", {"company_id": 5}, None, None, 5)
        S.check_company("POST", "/api/1/deals", None, b'{"company_id": 5}', "application/json", 5)
        S.check_company("POST", "/api/1/receipts", None, form(5), "multipart/form-data; boundary=b", 5)
        for m, path, q, body, ct in [("GET", "/api/1/wallet_txns", {"company_id": 6}, None, None),
                                     ("GET", "/api/1/wallet_txns", {}, None, None),
                                     ("POST", "/api/1/deals", None, b'{"company_id": 6}', "application/json"),
                                     ("POST", "/api/1/receipts", None, form(6), "multipart/form-data; boundary=b"),
                                     ("DELETE", "/api/1/deals/21", {"company_id": 6}, None, None),
                                     ("GET", "/api/1/taxes/companies/6", {"company_id": 5}, None, None)]:
            with self.assertRaises(S.Stop, msg=f"{m} {path}"):
                S.check_company(m, path, q, body, ct, 5)


if __name__ == "__main__":
    unittest.main()
