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
        # 架空の仕訳帳（2025年・2026年）。求められた期間の行だけを返す（freee と同じ）
        jr = [(pathlib.Path(F.FIXTURES).parent / f"journal-{y}.csv").read_text(encoding="utf-8-sig").splitlines() for y in ("2025", "2026")]
        self.journal_head, self.journal_rows = jr[1][0], jr[0][1:] + jr[1][1:]
        self.range = None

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
            self.range = (q["start_date"], q["end_date"])
            return j({"journals": {"id": 7, "company_id": 1}}, 202)
        if u.path.endswith("/status"):
            return j({"journals": {"id": 7, "company_id": 1, "status": "uploaded", "start_date": self.range[0], "end_date": self.range[1]}})
        if u.path.endswith("/download"):
            a, b = self.range
            keep = [r for r in self.journal_rows if r and a <= r[:10].replace("/", "-") <= b]
            return 200, {}, ("\n".join([self.journal_head, *keep]) + "\n").encode()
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
                mock.patch.object(FF, "_config_dir", lambda: pathlib.Path(cfg) / FF.APP), \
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

    def test_detects_more_formats(self):
        d = tempfile.mkdtemp()
        cases = {
            "conf.yml": "refresh_token: " + "Z" * 30 + "\n",
            "a.env": "CLIENT_SECRET=" + "Q" * 30 + "\n",
            "esc.json": '{\\"client_secret\\": \\"' + "W" * 30 + '\\"}',
        }
        for name, text in cases.items():
            r = self.run_check({name: text})
            self.assertNotEqual(r.returncode, 0, name)
        # Shift_JIS で書き出した仕訳帳（リポジトリの外のフォルダ扱い）
        p = pathlib.Path(d) / "export.csv"
        p.write_bytes("取引日,借方勘定科目,借方金額,貸方勘定科目,貸方金額\n".encode("cp932"))
        r = subprocess.run([sys.executable, "-I", str(self.SCRIPT), "--root", d, str(p)], capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0)
        # tests/fixtures に新しく置く、「架空」の語がない仕訳帳
        r = self.run_check({"tests/fixtures/new.csv": "取引日,借方勘定科目,借方金額,貸方勘定科目,貸方金額\n"})
        self.assertNotEqual(r.returncode, 0)
        r = self.run_check({"tests/fixtures/new.csv": "取引日,借方勘定科目,借方金額,貸方勘定科目,貸方金額,摘要\n2026/01/01,現金,1,売上高,1,架空\n"})
        self.assertEqual(r.returncode, 0, r.stdout)

    def test_allows_code_and_fixtures(self):
        r = self.run_check({"tools/x.py": 'tok["refresh_token"]\nself.cred.get("client_secret")\n',
                            "tests/fixtures/freee/bs.csv": '"月次推移：貸借対照表_架空（期間：2026年01月～2026年12月、表示単位：円）"\n'})
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)


if __name__ == "__main__":
    unittest.main()


class Hardening(unittest.TestCase):
    def test_guard_noncanonical(self):
        for u in ["https://API.freee.co.jp/api/1/companies", "https://api.freee.co.jp:443/api/1/companies",
                  "https://api.freee.co.jp/api/1/companies\n", "https://api.freee.co.jp/api/1/companies#x",
                  "https://api.freee.co.jp/api/1/companies/1/../../deals"]:
            with self.assertRaises(FF.Stop):
                FF._guard("GET", u)
        with self.assertRaises(FF.Stop):
            FF._guard("GET", "https://api.freee.co.jp/api/1/companies", {"X-HTTP-Method-Override": "DELETE"})
        with self.assertRaises(FF.Stop):
            FF._guard("POST", "https://accounts.secure.freee.co.jp/public_api/token?x=1")

    def test_tls_keylog_disabled(self):
        with mock.patch.dict(os.environ, {"SSLKEYLOGFILE": os.path.join(tempfile.mkdtemp(), "k.log")}):
            ctx = FF._tls_context()
            self.assertNotIn("SSLKEYLOGFILE", os.environ)
            self.assertFalse(getattr(ctx, "keylog_filename", None))

    def test_no_system_proxy(self):
        # 環境変数でプロキシを設定しても、プロキシの処理が入らない（既定の opener には入ることも確かめる）
        with mock.patch.dict(os.environ, {"HTTPS_PROXY": "http://proxy.example:8080", "https_proxy": "http://proxy.example:8080"}):
            names = [type(h).__name__ for h in FF._opener().handlers]
            default = [type(h).__name__ for h in FF.urllib.request.build_opener().handlers]
        self.assertIn("ProxyHandler", default)
        self.assertNotIn("ProxyHandler", names)

    def test_plaintext_keyring_not_used(self):
        fake_mod = mock.MagicMock()
        class PlaintextKeyring:  # noqa: E306
            pass
        PlaintextKeyring.__module__ = "keyrings.alt.file"
        fake_mod.get_keyring.return_value = PlaintextKeyring()
        with mock.patch.dict(sys.modules, {"keyring": fake_mod}):
            self.assertIsNone(FF.Store().kr)

    def test_credential_file_with_open_permissions_is_refused(self):
        if os.name == "nt":
            self.skipTest("Unix の権限")
        d = pathlib.Path(tempfile.mkdtemp()) / FF.APP
        with mock.patch.object(FF, "_config_dir", lambda: d):
            st = FF.Store(use_file=True)
            st.save({"client_id": "x", "refresh_token": "r" * 20})
            self.assertEqual(st.load()["client_id"], "x")
            os.chmod(st.path, 0o644)
            with self.assertRaises(FF.Stop):
                st.load()
            self.assertEqual(list(d.glob(".cred-*")), [])

    def test_token_with_write_scope_is_not_saved(self):
        d = pathlib.Path(tempfile.mkdtemp()) / FF.APP
        class H:  # noqa: E306
            def send(self, *a, **k):
                return 200, {}, json.dumps({"access_token": "a" * 20, "refresh_token": "r" * 20, "expires_in": 21600, "scope": "read write"}).encode()
        with mock.patch.object(FF, "_config_dir", lambda: d):
            st = FF.Store(use_file=True)
            au = FF.Auth(H(), st, "oob", 0)
            au.cred = {"client_id": "c", "client_secret": "s", "refresh_token": "old" * 7}
            with self.assertRaises(FF.Stop):
                au._token_request({"grant_type": "refresh_token"})
            self.assertFalse(st.path.exists())

    def test_token_response_without_refresh_token_keeps_old(self):
        d = pathlib.Path(tempfile.mkdtemp()) / FF.APP
        class H:  # noqa: E306
            def send(self, *a, **k):
                return 200, {}, json.dumps({"access_token": "a" * 20, "expires_in": 21600}).encode()
        with mock.patch.object(FF, "_config_dir", lambda: d):
            st = FF.Store(use_file=True)
            st.save({"client_id": "c", "client_secret": "s", "refresh_token": "old" * 7})
            au = FF.Auth(H(), st, "oob", 0)
            with self.assertRaises(FF.Stop):
                au._token_request({"grant_type": "refresh_token"})
            self.assertEqual(st.load()["refresh_token"], "old" * 7)

    def test_fiscal_year_checks(self):
        comp = {"fiscal_years": [{"start_date": "2025-04-01", "end_date": "2026-03-31"}, {"start_date": "2026-04-01", "end_date": "2027-03-31"}]}
        fy, prior = FF.fiscal_range(comp, 2026)
        self.assertEqual((fy["start_date"], prior["start_date"]), ("2026-04-01", "2025-04-01"))
        with self.assertRaises(FF.Stop):   # 同じ年に始まる年度が2つ（決算期の変更）
            FF.fiscal_range({"fiscal_years": [{"start_date": "2026-01-01", "end_date": "2026-03-31"}, {"start_date": "2026-04-01", "end_date": "2027-03-31"}]}, 2026)
        with self.assertRaises(FF.Stop):   # 12か月を超える
            FF.fiscal_range({"fiscal_years": [{"start_date": "2026-01-01", "end_date": "2027-02-28"}]}, 2026)

    def test_report_response_for_other_month_stops(self):
        with self.assertRaises(FF.Stop):
            FF._checked({"trial_bs": {"company_id": 1, "end_month": 3, "balances": []}}, "trial_bs", {"company_id": 1, "end_month": 4})
        with self.assertRaises(FF.Stop):
            FF._checked({"trial_bs": {"company_id": 2, "balances": []}}, "trial_bs", {"company_id": 1})

    def test_unc_and_network_output_refused(self):
        with mock.patch.object(FF, "_remote_reason", lambda p: "ネットワーク上のフォルダ（UNC パス）"):
            with self.assertRaises(FF.Stop):
                FF.check_out_dir(tempfile.mkdtemp(), True)
        self.assertEqual(FF._remote_reason(pathlib.PurePosixPath("//server/share/x")), "ネットワーク上のフォルダ（UNC パス）")

    def test_hidden_input_required(self):
        import warnings
        def warn_then_read(prompt):
            warnings.warn("echo", FF.getpass.GetPassWarning)
            return "visible"
        with mock.patch.object(FF.getpass, "getpass", warn_then_read):
            with self.assertRaises(FF.Stop):
                FF.secret_input("x")

    def test_control_characters_removed_from_names(self):
        self.assertEqual(FF.plain("やまだ\x1b[2J‮事務所"), "やまだ[2J事務所")

    def test_second_run_is_locked(self):
        d = pathlib.Path(tempfile.mkdtemp())
        l1 = FF._Lock(d)
        with self.assertRaises(FF.Stop):
            FF._Lock(d)
        l1.release()
        FF._Lock(d).release()

    def test_publish_rolls_back_on_conflict(self):
        out = pathlib.Path(tempfile.mkdtemp())
        real = FF._publish
        calls = []
        def flaky(tmp, dest):
            calls.append(dest)
            if len(calls) == 2:
                raise FileExistsError(dest.name)
            real(tmp, dest)
        with mock.patch.object(FF, "_publish", flaky):
            with self.assertRaises(FF.Stop):
                FF.write_outputs(out, {"a.csv": "1", "b.csv": "2"})
        self.assertEqual(os.listdir(out), [])


class FiscalApril(unittest.TestCase):
    def test_april_start_full_run(self):
        """4月始まりの事業所（架空）：月の番号と年月の対応、前期の年度"""
        fake = FakeHttp()
        months = [f"2026-{m:02d}" for m in range(4, 13)] + [f"2027-{m:02d}" for m in range(1, 4)]
        src = [f"2026-{m:02d}" for m in range(1, 13)]
        for t in fake.bs:
            fake.bs[t] = {months[i]: fake.bs[t][src[i]] for i in range(12)}
            single, whole = fake.pl[t]
            fake.pl[t] = ({months[i]: single[src[i]] for i in range(12)}, whole)
        orig = fake.send
        def send(method, url, headers, body=None):
            u = FF.urllib.parse.urlsplit(url)
            q = {k: v[0] for k, v in FF.urllib.parse.parse_qs(u.query).items()}
            if u.path == "/api/1/companies/1":
                return 200, {}, json.dumps({"company": {"id": 1, "display_name": "やまだデザイン事務所（架空）",
                    "fiscal_years": [{"start_date": "2025-04-01", "end_date": "2026-03-31"}, {"start_date": "2026-04-01", "end_date": "2027-03-31"}]}}).encode()
            if "trial_" in u.path:
                st, h, body = self._april(fake, q, u)
                return st, h, body
            return orig(method, url, headers, body)
        fake.send = send
        self._run_april(fake)

    def _april(self, fake, q, u):
        self.assertEqual(q["fiscal_year"], "2026")
        ym = lambda mm: (f"2026-{mm:02d}" if mm >= 4 else f"2027-{mm:02d}")  # noqa: E731
        def fix(resp, key):   # 架空の応答の月・年度を、求めた月に合わせる
            r = json.loads(json.dumps(resp))
            r[key].update(fiscal_year=2026, start_month=int(q["start_month"]), end_month=int(q["end_month"]))
            return 200, {}, json.dumps(r).encode()
        if u.path.endswith("trial_bs"):
            self.assertEqual(q["start_month"], "4")
            return fix(fake.bs[q["breakdown_display_type"]][ym(int(q["end_month"]))], "trial_bs")
        single, whole = fake.pl[q["breakdown_display_type"]]
        if q["start_month"] == q["end_month"]:
            return fix(single[ym(int(q["start_month"]))], "trial_pl")
        self.assertEqual((q["start_month"], q["end_month"]), ("4", "3"))
        return fix(whole, "trial_pl")

    def _run_april(self, fake):
        out, cfg = tempfile.mkdtemp(), tempfile.mkdtemp()
        buf = io.StringIO()
        with mock.patch.object(FF, "Http", lambda *_: fake), mock.patch.object(FF, "_config_dir", lambda: pathlib.Path(cfg) / FF.APP), \
                mock.patch.object(FF.getpass, "getpass", side_effect=["cid", SECRET, "code"]), mock.patch("builtins.input", side_effect=["1"]), \
                mock.patch.object(FF.webbrowser, "open", lambda *_: True), mock.patch.object(FF.time, "sleep", lambda *_: None), \
                mock.patch.object(FF, "MIN_INTERVAL", 0), contextlib.redirect_stdout(buf):
            code = FF.main(["--out", out, "--fiscal-year", "2026", "--credential-file", "--tags", "partner"])
        self.assertEqual(code, 0, buf.getvalue())
        bs = next(pathlib.Path(out).glob("*月次BS_取引先_2026.csv")).read_text(encoding="utf-8").splitlines()
        self.assertIn("2026年04月～2027年03月", bs[0])
        self.assertTrue(bs[1].endswith('"2027-01","2027-02","2027-03"'))


class Round2Safety(unittest.TestCase):
    def test_mount_prefix_matches_whole_folders(self):
        mounts = "server:/x /mnt/a nfs rw 0 0\n/dev/sda1 / ext4 rw 0 0\n//nas/s /mnt/my\\040share cifs rw 0 0\n"
        with mock.patch("builtins.open", mock.mock_open(read_data=mounts)), mock.patch.object(FF.os, "name", "posix"):
            self.assertIsNone(FF._remote_reason(pathlib.PurePosixPath("/mnt/ab/out")))
            self.assertEqual(FF._remote_reason(pathlib.PurePosixPath("/mnt/a/out")), "ネットワーク上のフォルダ")
            self.assertEqual(FF._remote_reason(pathlib.PurePosixPath("/mnt/my share/out")), "ネットワーク上のフォルダ")

    def test_report_without_month_metadata_stops(self):
        with self.assertRaises(FF.Stop):
            FF._checked({"trial_bs": {"company_id": 1, "balances": []}}, "trial_bs", {"company_id": 1, "start_month": 1, "end_month": 2})

    def test_suffix_key_not_flagged(self):
        r = SecretCheck().run_check({"x.py": 'not_client_secret = "' + "a" * 30 + '"\n'})
        self.assertEqual(r.returncode, 0, r.stdout)
