#!/usr/bin/env python3
"""freee 会計から、自計化レビューの受信トレイが読める CSV を取得する（読み取り専用）。

  python freee_fetch.py --out <保存先フォルダ> [--fiscal-year 2026] [--company-id 123]

守ること（docs/freee-fetch_使い方.md の最初の節を必ず読むこと）
  - 読み取りだけ：freee のデータに対しては GET しか送らない。POST は OAuth のトークン発行（accounts.secure.freee.co.jp の
    /public_api/token）だけ。PUT・PATCH・DELETE はコードにない。下の _guard で、方法・ホスト・パスを毎回確かめる
  - 通信先は freee の公式ドメイン（api.freee.co.jp・accounts.secure.freee.co.jp）だけ。リダイレクトはたどらない。
    システムのプロキシも既定では使わない（--use-system-proxy で使う。TLS は端から端まで暗号化されたまま）
  - 画面・ログに出すのは件数・期間・成否だけ。事業所名は取得前の確認のときだけ画面に出す（取り違え防止）
  - トークン・クライアントシークレットは OS の資格情報ストア（keyring があれば）か、利用者だけが読めるファイルにだけ保存する
  - CSV は指定したフォルダにだけ保存する。一時ファイルは終わったら消す

Python 3.9 以上の標準ライブラリだけで動く（keyring は入っていれば使う。なくても動く）。
"""
from __future__ import annotations

import argparse
import base64
import getpass
import hashlib
import http.server
import json
import os
import pathlib
import re
import secrets
import socket
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import freee_convert as C  # noqa: E402

API_HOST = "api.freee.co.jp"
AUTH_HOST = "accounts.secure.freee.co.jp"
AUTHORIZE_URL = f"https://{AUTH_HOST}/public_api/authorize"
TOKEN_PATH = "/public_api/token"
OOB = "urn:ietf:wg:oauth:2.0:oob"
SCOPE = "read"   # 公開スキーマの scope は read／write の2つ。読み取りだけを求める
# freee のデータに対して呼んでよいのは、次の GET だけ
ALLOWED_GET = [
    re.compile(r"^/api/1/companies$"),
    re.compile(r"^/api/1/companies/\d+$"),
    re.compile(r"^/api/1/journals$"),
    re.compile(r"^/api/1/journals/reports/\d+/status$"),
    re.compile(r"^/api/1/journals/reports/\d+/download$"),
    re.compile(r"^/api/1/reports/trial_bs$"),
    re.compile(r"^/api/1/reports/trial_pl$"),
]
MIN_INTERVAL = 1.0      # 呼び出しの間隔（秒）。freee は上限の数値を公開していないため、控えめにする
MAX_RETRY_429 = 5
CLOUD_HINTS = ["onedrive", "google drive", "googledrive", "マイドライブ", "my drive", "dropbox", "icloud", "box sync", "cloudstorage", "共有ドライブ", "shared drives"]
APP = "freee-review-fetch"


class Stop(Exception):
    """処理を止める。メッセージは利用者に出すので、事業所名・科目名・金額・トークンを入れない。"""


def say(msg: str) -> None:
    print(msg, flush=True)


# ---------------------------------------------------------------- 通信
def _guard(method: str, url: str) -> None:
    u = urllib.parse.urlsplit(url)
    if u.scheme != "https" or u.port not in (None, 443) or u.username or u.password:
        raise Stop("想定外の通信先のため止めました")
    if method == "GET" and u.hostname == API_HOST and any(p.match(u.path) for p in ALLOWED_GET):
        return
    if method == "POST" and u.hostname == AUTH_HOST and u.path == TOKEN_PATH:
        return
    raise Stop("想定外の通信（読み取り以外、または freee 以外）のため止めました")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None   # リダイレクトはたどらない（freee 以外へ送らない）


def _opener(use_system_proxy: bool):
    handlers = [_NoRedirect(), urllib.request.HTTPSHandler(context=ssl.create_default_context())]
    if not use_system_proxy:
        handlers.append(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener(*handlers)


class Http:
    def __init__(self, use_system_proxy: bool = False):
        self.opener = _opener(use_system_proxy)
        self.last = 0.0
        self.calls = 0

    def send(self, method: str, url: str, headers: dict, body: bytes | None = None):
        _guard(method, url)
        tries = 0
        while True:
            wait = self.last + MIN_INTERVAL - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            req = urllib.request.Request(url, data=body, method=method, headers=headers)
            self.last = time.monotonic()
            self.calls += 1
            try:
                with self.opener.open(req, timeout=60) as r:
                    return r.status, r.headers, r.read()
            except urllib.error.HTTPError as e:
                status = e.code
                retry_after = e.headers.get("Retry-After") if e.headers else None
                e.close()   # 応答の本文は読まない・出さない（関与先の情報が入りうるため）
                if status == 429 and tries < MAX_RETRY_429:
                    tries += 1
                    delay = int(retry_after) if (retry_after or "").isdigit() else min(60, 2 ** tries * 2)
                    say(f"  呼び出しの上限に達したため {delay} 秒待ちます（{tries}/{MAX_RETRY_429}）")
                    time.sleep(delay)
                    continue
                return status, None, b""
            except (urllib.error.URLError, socket.timeout, ssl.SSLError, ConnectionError):
                raise Stop("freee に接続できませんでした（ネットワーク・プロキシ・証明書を確認してください）")


# ---------------------------------------------------------------- 資格情報の保存
def _config_dir() -> pathlib.Path:
    base = os.environ.get("LOCALAPPDATA") if os.name == "nt" else os.environ.get("XDG_CONFIG_HOME") or str(pathlib.Path.home() / ".config")
    return pathlib.Path(base or pathlib.Path.home()) / APP


class Store:
    """client_id・client_secret・refresh_token・access_token を保存する。keyring があれば OS の資格情報ストア、なければ権限を絞ったファイル。"""

    FIELDS = ("client_id", "client_secret", "refresh_token", "access_token", "expires_at")

    def __init__(self, use_file: bool = False):
        self.kr = None
        if not use_file:
            try:
                import keyring  # type: ignore
                keyring.get_password(APP, "probe")
                self.kr = keyring
            except Exception:
                self.kr = None
        self.path = _config_dir() / "credentials.json"

    def where(self) -> str:
        return "OS の資格情報ストア" if self.kr else "利用者だけが読めるファイル（設定フォルダ）"

    def load(self) -> dict:
        if self.kr:
            raw = self.kr.get_password(APP, "credentials")
            return json.loads(raw) if raw else {}
        if not self.path.exists():
            return {}
        return json.loads(self.path.read_text(encoding="utf-8"))

    def save(self, data: dict) -> None:
        data = {k: data[k] for k in self.FIELDS if data.get(k) is not None}
        raw = json.dumps(data)
        if self.kr:
            self.kr.set_password(APP, "credentials", raw)
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.path.parent, 0o700)
        except OSError:
            pass
        tmp = self.path.with_name(".credentials.tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(raw)
        os.replace(tmp, self.path)
        try:
            os.chmod(self.path, 0o600)
        except OSError:
            pass

    def clear(self) -> None:
        if self.kr:
            try:
                self.kr.delete_password(APP, "credentials")
            except Exception:
                pass
        if self.path.exists():
            self.path.unlink()


# ---------------------------------------------------------------- OAuth
class Auth:
    def __init__(self, http: Http, store: Store, redirect: str, port: int):
        self.http, self.store, self.redirect, self.port = http, store, redirect, port
        self.cred = store.load()

    def _token_request(self, params: dict) -> None:
        body = urllib.parse.urlencode(params).encode()
        status, _, raw = self.http.send("POST", f"https://{AUTH_HOST}{TOKEN_PATH}",
                                        {"Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json"}, body)
        if status != 200:
            raise Stop(f"トークンを取得できませんでした（HTTP {status}）。--login でログインし直してください")
        tok = json.loads(raw)
        # リフレッシュトークンは1回しか使えないため、受け取ったらすぐ保存する
        self.cred.update(access_token=tok["access_token"], refresh_token=tok.get("refresh_token"),
                         expires_at=int(time.time()) + int(tok.get("expires_in", 21600)) - 120)
        self.store.save(self.cred)

    def setup_client(self) -> None:
        if self.cred.get("client_id") and self.cred.get("client_secret"):
            return
        say("freee のアプリの Client ID と Client Secret を入力します（画面には表示しません。保存先：" + self.store.where() + "）")
        cid = getpass.getpass("Client ID: ").strip()
        sec = getpass.getpass("Client Secret: ").strip()
        if not cid or not sec:
            raise Stop("Client ID と Client Secret が必要です")
        self.cred.update(client_id=cid, client_secret=sec)
        self.store.save(self.cred)

    def redirect_uri(self) -> str:
        return OOB if self.redirect == "oob" else f"http://127.0.0.1:{self.port}/callback"

    def login(self) -> None:
        self.setup_client()
        state = secrets.token_urlsafe(24)
        verifier = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        q = {"response_type": "code", "client_id": self.cred["client_id"], "redirect_uri": self.redirect_uri(),
             "state": state, "prompt": "select_company", "scope": SCOPE,
             "code_challenge": challenge, "code_challenge_method": "S256"}
        url = AUTHORIZE_URL + "?" + urllib.parse.urlencode(q)
        say("ブラウザで freee のログイン画面を開きます。事業所を選び、アクセスを許可してください。")
        say("（開かないときは、次のアドレスを自分でブラウザに貼り付けてください。freee の公式ドメインです）")
        say(url)
        if self.redirect == "oob":
            webbrowser.open(url)
            code = getpass.getpass("画面に表示された認可コードを貼り付けてください（表示しません）: ").strip()
        else:
            code = self._wait_local(url, state)
        if not code:
            raise Stop("認可コードがありません")
        self._token_request({"grant_type": "authorization_code", "client_id": self.cred["client_id"],
                             "client_secret": self.cred["client_secret"], "code": code,
                             "redirect_uri": self.redirect_uri(), "code_verifier": verifier})
        say("ログインしました（トークンを保存しました。保存先：" + self.store.where() + "）")

    def _wait_local(self, url: str, state: str) -> str:
        got = {}

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                u = urllib.parse.urlsplit(self.path)
                if u.path != "/callback":
                    self.send_response(404)
                    self.end_headers()
                    return
                q = urllib.parse.parse_qs(u.query)
                ok = q.get("state", [""])[0] == state and "code" in q
                if ok:
                    got["code"] = q["code"][0]
                self.send_response(200)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.end_headers()
                self.wfile.write(("受け取りました。この画面を閉じてください。" if ok else "受け取れませんでした（state が一致しません）。").encode())

            def log_message(self, *a):  # アクセスログを出さない（認可コードを残さない）
                pass

        srv = http.server.HTTPServer(("127.0.0.1", self.port), H)
        srv.timeout = 300
        t = threading.Thread(target=srv.handle_request, daemon=True)
        t.start()
        webbrowser.open(url)
        t.join(310)
        srv.server_close()
        return got.get("code", "")

    def token(self) -> str:
        if self.cred.get("access_token") and int(self.cred.get("expires_at", 0)) > time.time():
            return self.cred["access_token"]
        if self.cred.get("refresh_token") and self.cred.get("client_id"):
            self._token_request({"grant_type": "refresh_token", "client_id": self.cred["client_id"],
                                 "client_secret": self.cred["client_secret"], "refresh_token": self.cred["refresh_token"]})
            return self.cred["access_token"]
        raise Stop("ログインしていません。--login を付けて実行してください")


class Api:
    def __init__(self, http: Http, auth: Auth):
        self.http, self.auth = http, auth

    def get(self, path: str, params: dict | None = None, raw: bool = False):
        q = urllib.parse.urlencode(params or {}, doseq=True)
        url = f"https://{API_HOST}{path}" + ("?" + q if q else "")
        for attempt in (1, 2):
            status, _, body = self.http.send("GET", url, {"Authorization": "Bearer " + self.auth.token(),
                                                            "Accept": "*/*" if raw else "application/json"})
            if status == 401 and attempt == 1:
                self.auth.cred["expires_at"] = 0   # 期限切れ。リフレッシュしてもう一度だけ
                continue
            break
        if status in (200, 202):
            return body if raw else json.loads(body)
        if status == 403:
            raise Stop("freee が拒否しました（HTTP 403）。この事業所での権限が足りないか、呼び出しの上限に達した可能性があります。時間をおくか、権限を確認してください")
        if status == 404:
            raise Stop("freee に見つかりませんでした（HTTP 404）")
        raise Stop(f"freee の応答がエラーでした（HTTP {status}）")


# ---------------------------------------------------------------- 取得
def choose_company(api: Api, company_id: int | None) -> dict:
    comps = api.get("/api/1/companies")["companies"]
    if company_id is None:
        if len(comps) == 1:
            company_id = comps[0]["id"]
        else:
            say("このログインで見られる事業所（事業所ID・表示名）:")
            for c in comps:
                say(f"  {c['id']}  {c.get('display_name') or c.get('name') or '(名前なし)'}")
            v = input("取得する事業所の事業所IDを入力してください: ").strip()
            if not v.isdigit():
                raise Stop("事業所IDが数字ではありません")
            company_id = int(v)
    match = [c for c in comps if c["id"] == company_id]
    if not match:
        raise Stop("その事業所IDは、このログインで見られる事業所にありません")
    detail = api.get(f"/api/1/companies/{company_id}")["company"]
    return {"id": company_id, "name": detail.get("display_name") or detail.get("name") or match[0].get("display_name") or "",
            "fiscal_years": detail.get("fiscal_years") or []}


def fiscal_range(company: dict, year: int | None) -> tuple[dict, dict | None]:
    fys = sorted(company["fiscal_years"], key=lambda f: f["start_date"])
    if not fys:
        raise Stop("事業所の会計年度を取得できませんでした")
    if year is None:
        today = time.strftime("%Y-%m-%d")
        cur = [f for f in fys if f["start_date"] <= today <= f["end_date"]]
        target = cur[0] if cur else fys[-1]
    else:
        cand = [f for f in fys if int(f["start_date"][:4]) == year]
        if not cand:
            raise Stop("指定した会計年度がこの事業所にありません")
        target = cand[0]
    prior = [f for f in fys if f["end_date"] < target["start_date"]]
    return target, (prior[-1] if prior else None)


def fetch_journal(api: Api, cid: int, fy: dict) -> bytes:
    req = api.get("/api/1/journals", {"company_id": cid, "download_type": "generic_v2", "encoding": "utf-8",
                                      "start_date": fy["start_date"], "end_date": fy["end_date"]})
    rid = int(req["journals"]["id"])
    for i in range(120):   # 最長およそ10分
        st = api.get(f"/api/1/journals/reports/{rid}/status", {"company_id": cid})["journals"]["status"]
        if st == "uploaded":
            break
        if st == "failed":
            raise Stop("freee 側で仕訳帳の作成に失敗しました。やり直してください")
        time.sleep(min(10, 2 + i))
    else:
        raise Stop("仕訳帳の作成が終わりませんでした（時間切れ）")
    return api.get(f"/api/1/journals/reports/{rid}/download", {"company_id": cid}, raw=True)


def fetch_reports(api: Api, cid: int, fy: dict, dim: str, months: list[str]):
    fy_year = int(fy["start_date"][:4])
    first = int(months[0][5:])
    bs, pl = {}, {}
    for m in months:
        mm = int(m[5:])
        base = {"company_id": cid, "fiscal_year": fy_year, "breakdown_display_type": dim}
        bs[m] = api.get("/api/1/reports/trial_bs", {**base, "start_month": first, "end_month": mm})
        pl[m] = api.get("/api/1/reports/trial_pl", {**base, "start_month": mm, "end_month": mm})
    whole = api.get("/api/1/reports/trial_pl", {"company_id": cid, "fiscal_year": fy_year, "breakdown_display_type": dim,
                                                "start_month": first, "end_month": int(months[-1][5:])})
    return bs, pl, whole


# ---------------------------------------------------------------- 保存先
def check_out_dir(path: str, assume_yes: bool) -> pathlib.Path:
    out = pathlib.Path(path).expanduser().resolve()
    if not out.is_dir():
        raise Stop("保存先のフォルダがありません。先にフォルダを作ってください")
    low = str(out).lower()
    if any(h in low for h in CLOUD_HINTS):
        say("警告：保存先はクラウドと同期しているフォルダのようです（OneDrive・Google ドライブ・Dropbox など）。")
        say("      関与先のデータがクラウドに送られます。事務所の規程で許されているときだけ続けてください。")
        if assume_yes or input("それでも保存する場合は「はい」と入力してください: ").strip() != "はい":
            raise Stop("保存先を変えてやり直してください")
    for p in [out, *out.parents]:
        if (p / ".git").exists():
            raise Stop("保存先が Git のリポジトリの中です。取得したデータをリポジトリに入れないため、別のフォルダを指定してください")
    return out


def safe_name(s: str) -> str:
    s = re.sub(r'[\\/:*?"<>|\r\n\t]', "_", s).strip(" .")
    return s[:60] or "事業所"


def write_outputs(out: pathlib.Path, files: dict[str, str]) -> None:
    """全部そろってから書く。一時ファイルに書いてから名前を変え、失敗したら一時ファイルを消す。既存のファイルは上書きしない。"""
    for name in files:
        if (out / name).exists():
            raise Stop("保存先に同じ名前のファイルがあります。上書きはしないので、別のフォルダを指定するか、古いファイルを移してください")
    tmps = []
    try:
        for name, text in files.items():
            tmp = out / f".tmp-{secrets.token_hex(6)}.csv"
            tmps.append(tmp)
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
                f.write(text)
        for (name, _), tmp in zip(files.items(), tmps):
            os.replace(tmp, out / name)
    finally:
        for t in tmps:
            if t.exists():
                t.unlink()


# ---------------------------------------------------------------- 本体
def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="freee 会計から自計化レビュー用の CSV を取得する（読み取り専用）")
    ap.add_argument("--out", help="CSV の保存先フォルダ（必須。クラウドと同期していない、手元のフォルダ）")
    ap.add_argument("--company-id", type=int)
    ap.add_argument("--fiscal-year", type=int, help="会計年度（期首の年）。省略すると今日を含む年度")
    ap.add_argument("--tags", default="partner,item,section", help="月次BS・PLのタグ（partner,item,section から）")
    ap.add_argument("--no-prior", action="store_true", help="前期の仕訳帳を取らない")
    ap.add_argument("--login", action="store_true", help="freee にログインし直す")
    ap.add_argument("--logout", action="store_true", help="保存したトークン・Client ID・Client Secret を消す")
    ap.add_argument("--redirect", choices=["oob", "local"], default="oob", help="認可コードの受け取り方（oob：画面のコードを貼る／local：127.0.0.1 で受け取る）")
    ap.add_argument("--port", type=int, default=8721)
    ap.add_argument("--use-system-proxy", action="store_true")
    ap.add_argument("--credential-file", action="store_true", help="keyring があっても、ファイルに保存する")
    ap.add_argument("--yes", action="store_true", help="（テスト用）確認の入力を省く。クラウド同期フォルダの警告には使えない")
    a = ap.parse_args(argv)
    store = Store(use_file=a.credential_file)
    if a.logout:
        store.clear()
        say("保存した資格情報を消しました")
        return 0
    try:
        tags = [t.strip() for t in a.tags.split(",") if t.strip()]
        if not tags or any(t not in C.DIMENSIONS for t in tags):
            raise Stop("--tags は partner・item・section から選んでください")
        if not a.out:
            raise Stop("--out で保存先のフォルダを指定してください（既定の保存先はありません）")
        out = check_out_dir(a.out, a.yes)
        http = Http(a.use_system_proxy)
        auth = Auth(http, store, a.redirect, a.port)
        if a.login or not auth.cred.get("refresh_token"):
            auth.login()
        api = Api(http, auth)
        comp = choose_company(api, a.company_id)
        fy, prior = fiscal_range(comp, a.fiscal_year)
        months = C.month_list(fy["start_date"], fy["end_date"])
        # 関与先の取り違え防止：取得の前に事業所名と事業所IDを見せて、確認してもらう
        say("")
        say("取得する事業所を確認してください")
        say(f"  事業所名：{comp['name']}")
        say(f"  事業所ID：{comp['id']}")
        say(f"  会計年度：{fy['start_date']} 〜 {fy['end_date']}（{len(months)}か月）")
        say(f"  取得するもの：当期の仕訳帳{'' if a.no_prior or not prior else '・前期の仕訳帳'}・月次BS／PL（{'・'.join(C.DIMENSIONS[t][1] for t in tags)}別）")
        v = input("この事業所で正しければ、事業所ID を入力してください: ").strip()
        if v != str(comp["id"]):
            raise Stop("事業所IDが一致しないため、取得しませんでした")
        name, safe = comp["name"], safe_name(comp["name"])
        files, summary = {}, []
        fyl = fy["start_date"][:4]
        raw = fetch_journal(api, comp["id"], fy)
        text, n = C.journal_csv(name, raw)
        files[f"{safe}_{comp['id']}_仕訳帳_当期_{fyl}.csv"] = text
        summary.append(f"当期の仕訳帳：{n}行")
        if prior and not a.no_prior:
            raw = fetch_journal(api, comp["id"], prior)
            text, n = C.journal_csv(name, raw)
            files[f"{safe}_{comp['id']}_仕訳帳_前期_{prior['start_date'][:4]}.csv"] = text
            summary.append(f"前期の仕訳帳：{n}行")
        for t in tags:
            bs, pl, whole = fetch_reports(api, comp["id"], fy, t, months)
            label = C.DIMENSIONS[t][2]
            text, st = C.monthly_bs(name, t, months, bs)
            files[f"{safe}_{comp['id']}_月次BS_{label}_{fyl}.csv"] = text
            summary.append(f"月次BS（{label}）：科目{st.accounts}・内訳{st.tag_rows}行・未選択を差額で補った科目{st.filled_unselected}・空欄{st.missing_cells}")
            text, st = C.monthly_pl(name, t, months, pl, whole)
            files[f"{safe}_{comp['id']}_月次PL_{label}_{fyl}.csv"] = text
            summary.append(f"月次PL（{label}）：科目{st.accounts}・内訳{st.tag_rows}行・未選択を差額で補った科目{st.filled_unselected}・空欄{st.missing_cells}")
        write_outputs(out, files)
        say("")
        say("結果（件数と成否だけ。この部分は共有してかまいません）")
        say(f"  成否：成功　ファイル{len(files)}個　会計年度の月数：{len(months)}　API の呼び出し：{http.calls}回")
        for s in summary:
            say("  " + s)
        return 0
    except Stop as e:
        say("止めました：" + str(e))
        return 2
    except C.ConvertError as e:
        say("止めました（変換）：" + str(e))
        return 3
    except KeyboardInterrupt:
        say("中断しました")
        return 130
    except Exception as e:  # 想定外。内容（応答の中身など）は出さず、種類だけ
        say(f"止めました（想定外のエラー：{type(e).__name__}）")
        return 1


if __name__ == "__main__":
    sys.exit(main())
