"""情報漏洩の防止のテスト（通信はしない。架空の応答を差し込む）。"""
import contextlib
import io
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE / "tests"))
import freee_fetch as FF  # noqa: E402
import fake_api as F  # noqa: E402

SRC = (HERE / "freee_fetch.py").read_text(encoding="utf-8")
CONV = (HERE / "freee_convert.py").read_text(encoding="utf-8")
SECRET_TOKEN = "tok_" + "A" * 40
SECRET = "sec_" + "B" * 40


class Static(unittest.TestCase):
    def test_no_write_methods_in_code(self):
        for word in ['"PUT"', '"PATCH"', '"DELETE"', "'PUT'", "'PATCH'", "'DELETE'"]:
            self.assertNotIn(word, SRC)
            self.assertNotIn(word, CONV)
        # POST は _guard とトークン発行の1か所だけ
        self.assertEqual(len(re.findall(r'"POST"', SRC)), 2)

    def test_only_freee_hosts_in_code(self):
        hosts = set(re.findall(r"https?://([A-Za-z0-9.\-]+)", SRC))
        self.assertLessEqual(hosts, {"api.freee.co.jp", "accounts.secure.freee.co.jp", "127.0.0.1"}, hosts)

    def test_converter_has_no_network_or_files(self):
        for word in ["urllib", "socket", "open(", "requests", "http"]:
            self.assertNotIn(word, CONV.replace("https://", ""))

    def test_no_print_of_response_body(self):
        self.assertNotIn("e.read()", SRC)
        self.assertNotIn("print(", SRC.replace("print(msg, flush=True)", ""))


class Guard(unittest.TestCase):
    def ok(self, m, u):
        FF._guard(m, u)

    def bad(self, m, u):
        with self.assertRaises(FF.Stop):
            FF._guard(m, u)

    def test_allowed(self):
        self.ok("GET", "https://api.freee.co.jp/api/1/companies")
        self.ok("GET", "https://api.freee.co.jp/api/1/reports/trial_bs?company_id=1")
        self.ok("GET", "https://api.freee.co.jp/api/1/journals/reports/12/download?company_id=1")
        self.ok("POST", "https://accounts.secure.freee.co.jp/public_api/token")

    def test_rejected(self):
        self.bad("POST", "https://api.freee.co.jp/api/1/deals")
        self.bad("PUT", "https://api.freee.co.jp/api/1/companies/1")
        self.bad("DELETE", "https://api.freee.co.jp/api/1/companies/1")
        self.bad("GET", "https://api.freee.co.jp/api/1/deals")
        self.bad("GET", "https://example.com/api/1/companies")
        self.bad("GET", "https://api.freee.co.jp.example.com/api/1/companies")
        self.bad("GET", "http://api.freee.co.jp/api/1/companies")
        self.bad("GET", "https://api.freee.co.jp:8443/api/1/companies")
        self.bad("GET", "https://user@api.freee.co.jp/api/1/companies")
        self.bad("POST", "https://accounts.secure.freee.co.jp/public_api/revoke")

    def test_redirect_not_followed(self):
        self.assertIsNone(FF._NoRedirect().redirect_request(None, None, 302, "", {}, "https://example.com/"))


class FakeHttp:
    """freee の応答を真似る。呼ばれた方法・URL を記録する。"""

    def __init__(self):
        self.calls = 0
        self.log = []
        self.months = [f"2026-{m:02d}" for m in range(1, 13)]
        self.bs = {t: F.bs_responses(f"bs-{n}-2026.csv", t, self.months) for t, n in [("partner", "party"), ("item", "item"), ("section", "department")]}
        self.pl = {t: F.pl_responses(f"pl-{n}-2026.csv", t, self.months) for t, n in [("partner", "party"), ("item", "item"), ("section", "department")]}
        self.journal = (pathlib.Path(F.FIXTURES).parent / "journal-2026.csv").read_bytes()

    def send(self, method, url, headers, body=None):
        FF._guard(method, url)
        self.calls += 1
        self.log.append((method, url))
        u = FF.urllib.parse.urlsplit(url)
        q = {k: v[0] for k, v in FF.urllib.parse.parse_qs(u.query).items()}
        j = lambda o, s=200: (s, {}, json.dumps(o).encode())  # noqa: E731
        if u.path == "/public_api/token":
            return j({"access_token": SECRET_TOKEN, "refresh_token": "ref_" + "C" * 40, "expires_in": 21600})
        if u.path == "/api/1/companies":
            return j({"companies": [{"id": 1, "display_name": "やまだデザイン事務所（架空）", "role": "read_only"}]})
        if u.path == "/api/1/companies/1":
            return j({"company": {"id": 1, "display_name": "やまだデザイン事務所（架空）",
                                  "fiscal_years": [{"start_date": "2025-01-01", "end_date": "2025-12-31"}, {"start_date": "2026-01-01", "end_date": "2026-12-31"}]}})
        if u.path == "/api/1/journals":
            return j({"journals": {"id": 7}}, 202)
        if u.path.endswith("/status"):
            return j({"journals": {"id": 7, "status": "uploaded"}})
        if u.path.endswith("/download"):
            return 200, {}, self.journal
        t = q["breakdown_display_type"]
        if u.path.endswith("trial_bs"):
            return j(self.bs[t][f"2026-{int(q['end_month']):02d}"])
        single, whole = self.pl[t]
        if q["start_month"] == q["end_month"]:
            return j(single[f"2026-{int(q['start_month']):02d}"])
        return j(whole)


class EndToEnd(unittest.TestCase):
    def run_main(self, out, inputs, extra=()):
        fake = FakeHttp()
        cfg = tempfile.mkdtemp()
        buf = io.StringIO()
        env = {"XDG_CONFIG_HOME": cfg, "LOCALAPPDATA": cfg}
        with mock.patch.dict(os.environ, env), mock.patch.object(FF, "Http", lambda *_: fake), \
                mock.patch.object(FF.getpass, "getpass", side_effect=["client-id-x", SECRET, "code-y"]), \
                mock.patch("builtins.input", side_effect=inputs), mock.patch.object(FF.webbrowser, "open", lambda *_: True), \
                mock.patch.object(FF.time, "sleep", lambda *_: None), mock.patch.object(FF, "MIN_INTERVAL", 0), \
                contextlib.redirect_stdout(buf):
            code = FF.main(["--out", out, "--fiscal-year", "2026", "--credential-file", *extra])
        return code, buf.getvalue(), fake, pathlib.Path(cfg)

    def test_full_run_with_fake_freee(self):
        out = tempfile.mkdtemp()
        code, text, fake, cfg = self.run_main(out, ["1"])
        self.assertEqual(code, 0, text)
        files = sorted(os.listdir(out))
        self.assertEqual(len(files), 8)                 # 仕訳帳（当期・前期）＋ BS・PL × 3タグ
        self.assertFalse([f for f in files if f.startswith(".tmp")])
        self.assertTrue(all("やまだデザイン事務所（架空）" in f for f in files))
        self.assertTrue(all(m == "GET" for m, u in fake.log if "api.freee.co.jp" in u))
        # 結果（共有してよい部分）に、事業所名・トークン・シークレットが出ない
        result = text.split("結果（件数と成否だけ")[1]
        self.assertNotIn("やまだ", result)
        for s in [SECRET_TOKEN, SECRET, "code-y"]:
            self.assertNotIn(s, text)
        # Client ID は OAuth の仕組み上、認可URL（freee のログイン画面のアドレス）に入る公開の値。それ以外の行には出さない
        self.assertEqual([l for l in text.splitlines() if "client-id-x" in l and not l.startswith("https://accounts.secure.freee.co.jp/")], [])
        # 資格情報のファイルは利用者だけが読める
        cred = cfg / FF.APP / "credentials.json"
        self.assertTrue(cred.exists())
        if os.name != "nt":
            self.assertEqual(cred.stat().st_mode & 0o777, 0o600)
        # 中身にも事業所名
        bs = next(f for f in files if "月次BS_取引先" in f)
        self.assertIn("やまだデザイン事務所（架空）", (pathlib.Path(out) / bs).read_text(encoding="utf-8").splitlines()[0])

    def test_wrong_company_confirmation_stops_without_files(self):
        out = tempfile.mkdtemp()
        code, text, fake, _ = self.run_main(out, ["999"])
        self.assertEqual(code, 2)
        self.assertEqual(os.listdir(out), [])
        self.assertFalse([u for _, u in fake.log if "trial_" in u or "journals" in u])

    def test_existing_files_are_not_overwritten(self):
        out = tempfile.mkdtemp()
        self.assertEqual(self.run_main(out, ["1"])[0], 0)
        before = {f: (pathlib.Path(out) / f).stat().st_mtime_ns for f in os.listdir(out)}
        code, text, _, _ = self.run_main(out, ["1"])
        self.assertEqual(code, 2)
        self.assertEqual(before, {f: (pathlib.Path(out) / f).stat().st_mtime_ns for f in os.listdir(out)})

    def test_cloud_folder_warns_and_stops(self):
        base = tempfile.mkdtemp()
        out = pathlib.Path(base) / "OneDrive - 事務所" / "取得"
        out.mkdir(parents=True)
        code, text, fake, _ = self.run_main(str(out), ["いいえ"])
        self.assertEqual(code, 2)
        self.assertIn("クラウド", text)
        self.assertEqual(fake.calls, 0)

    def test_folder_inside_git_repo_is_refused(self):
        code, text, fake, _ = self.run_main(str(HERE), [])
        self.assertEqual(code, 2)
        self.assertEqual(fake.calls, 0)


class SecretCheck(unittest.TestCase):
    SCRIPT = HERE.parents[1] / "scripts" / "check-secrets.py"

    def run_check(self, files):
        d = tempfile.mkdtemp()
        paths = []
        for name, text in files.items():
            p = pathlib.Path(d) / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(text, encoding="utf-8")
            paths.append(str(p))
        return subprocess.run([sys.executable, "-I", str(self.SCRIPT), "--root", d, *paths], capture_output=True, text=True)

    def test_detects_tokens_and_data(self):
        r = self.run_check({"a.json": json.dumps({"refresh_token": "x" * 43})})
        self.assertNotEqual(r.returncode, 0)
        r = self.run_check({"b.py": 'CLIENT_SECRET = "' + "k" * 40 + '"'})
        self.assertNotEqual(r.returncode, 0)
        r = self.run_check({"credentials.json": "{}"})
        self.assertNotEqual(r.returncode, 0)
        r = self.run_check({"out/会社_1_月次BS_取引先_2026.csv": '"月次推移：貸借対照表_x（期間：2026年01月～2026年12月、表示単位：円）"\n'})
        self.assertNotEqual(r.returncode, 0)
        self.assertNotIn("k" * 40, r.stdout + r.stderr)

    def test_allows_code_and_fixtures(self):
        r = self.run_check({"tools/x.py": 'tok["refresh_token"]\nself.cred.get("client_secret")\n',
                            "tests/fixtures/freee/bs.csv": '"月次推移：貸借対照表_架空（期間：2026年01月～2026年12月、表示単位：円）"\n'})
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)


if __name__ == "__main__":
    unittest.main()
