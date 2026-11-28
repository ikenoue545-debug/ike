#!/usr/bin/env python3
"""freee 会計から、自計化レビューの受信トレイが読める CSV を取得する（読み取り専用）。

  python freee_fetch.py --out <保存先フォルダ> [--fiscal-year 2026] [--company-id 123]

守ること（docs/freee-fetch_使い方.md の最初の節を必ず読むこと）
  - 読み取りだけ：freee のデータに対しては GET しか送らない。POST は OAuth のトークン発行（accounts.secure.freee.co.jp の
    /public_api/token）だけ。PUT・PATCH・DELETE はコードにない。下の _guard で、方法・ホスト・パスを毎回確かめる
  - 通信先は freee の公式ドメイン（api.freee.co.jp・accounts.secure.freee.co.jp）だけ。リダイレクトはたどらない。
    システムのプロキシは使わない。TLS の鍵のログ（SSLKEYLOGFILE）も書かせない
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
import http.client
import http.server
import json
import os
import pathlib
import re
import secrets
import socket
import ssl
import subprocess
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


_CTRL = re.compile(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]")


def plain(s) -> str:
    """画面に出す名前から、端末の制御文字・向きを変える文字を除く。"""
    return _CTRL.sub("", str(s or ""))


def secret_input(prompt: str) -> str:
    """画面に表示しない入力。表示を隠せない端末なら止める（getpass は隠せないと表示して読むため）。"""
    import warnings
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        try:
            return getpass.getpass(prompt)
        except getpass.GetPassWarning:
            raise Stop("この端末では入力を隠せないため止めました。コマンドプロンプト・ターミナルから実行してください")


# ---------------------------------------------------------------- 通信
_URL_OK = re.compile(r"^[A-Za-z0-9:/?&=%._~+\-]+$")   # 制御文字・空白・# などを含む URL は送らない
ALLOWED_HEADERS = {"Authorization", "Accept", "Content-Type"}


def _guard(method: str, url: str, headers: dict | None = None) -> None:
    if not _URL_OK.fullmatch(url):   # match だと末尾の改行を通してしまう
        raise Stop("想定外の通信先のため止めました")
    u = urllib.parse.urlsplit(url)
    if u.scheme != "https" or u.fragment or u.netloc not in (API_HOST, AUTH_HOST):
        raise Stop("想定外の通信先のため止めました")   # ポート・利用者名・大文字小文字の違いも認めない
    if headers and not set(headers) <= ALLOWED_HEADERS:
        raise Stop("想定外の通信のため止めました")       # Host や X-HTTP-Method-Override などは付けない
    if method == "GET" and u.netloc == API_HOST and any(p.fullmatch(u.path) for p in ALLOWED_GET):
        return
    if method == "POST" and u.netloc == AUTH_HOST and u.path == TOKEN_PATH and not u.query:
        return
    raise Stop("想定外の通信（読み取り以外、または freee 以外）のため止めました")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None   # リダイレクトはたどらない（freee 以外へ送らない）


def _tls_context() -> ssl.SSLContext:
    # SSLKEYLOGFILE が設定されていると、Python は TLS の鍵をファイルに書く。このツールでは書かせない
    os.environ.pop("SSLKEYLOGFILE", None)
    ctx = ssl.create_default_context()
    try:
        ctx.keylog_filename = None
    except (AttributeError, ValueError, OSError):
        pass
    return ctx


def _opener():
    # システムのプロキシは使わない（freee 以外のサーバーを経由させない）
    return urllib.request.build_opener(_NoRedirect(), urllib.request.HTTPSHandler(context=_tls_context()), urllib.request.ProxyHandler({}))


class Http:
    def __init__(self):
        self.opener = _opener()
        self.last = 0.0
        self.calls = 0

    def send(self, method: str, url: str, headers: dict, body: bytes | None = None):
        _guard(method, url, headers)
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
                    delay = min(300, int(retry_after)) if (retry_after or "").isdigit() else min(60, 2 ** tries * 2)
                    say(f"  呼び出しの上限に達したため {delay} 秒待ちます（{tries}/{MAX_RETRY_429}）")
                    time.sleep(delay)
                    continue
                return status, None, b""
            except (urllib.error.URLError, socket.timeout, ssl.SSLError, ConnectionError, http.client.HTTPException):
                raise Stop("freee に接続できませんでした（ネットワーク・証明書を確認してください。プロキシ経由の通信はしません）")


# ---------------------------------------------------------------- 保存先の検査（出力・資格情報の共通）
def _remote_reason(path: pathlib.Path) -> str | None:
    """ネットワーク上・クラウド同期の場所らしければ理由を返す。"""
    s = str(path)
    if s.startswith("\\\\") or s.startswith("//"):
        return "ネットワーク上のフォルダ（UNC パス）"
    if os.name == "nt":
        try:
            import ctypes
            drive = os.path.splitdrive(s)[0] + "\\"
            if ctypes.windll.kernel32.GetDriveTypeW(drive) == 4:   # DRIVE_REMOTE（ネットワークドライブ）
                return "ネットワークドライブ"
        except Exception:
            pass
    else:
        try:
            best, fstype = "", ""
            with open("/proc/mounts", encoding="utf-8") as f:
                for line in f:
                    parts = line.split()
                    if len(parts) < 3:
                        continue
                    mnt = re.sub(r"\\([0-7]{3})", lambda m: chr(int(m.group(1), 8)), parts[1])   # \040 などを戻す
                    inside = s == mnt or s.startswith(mnt.rstrip("/") + "/")                      # フォルダの区切りで比べる
                    if inside and len(mnt) > len(best):
                        best, fstype = mnt, parts[2]
            if fstype in {"nfs", "nfs4", "cifs", "smbfs", "smb3", "sshfs", "fuse.sshfs", "afpfs", "davfs", "fuse.rclone"}:
                return "ネットワーク上のフォルダ"
        except OSError:
            pass
    low = s.lower()
    if any(h in low for h in CLOUD_HINTS):
        return "クラウドと同期しているフォルダ"
    return None


def _inside_git(path: pathlib.Path) -> bool:
    return any((p / ".git").exists() for p in [path, *path.parents])


# ---------------------------------------------------------------- 資格情報の保存
def _config_dir() -> pathlib.Path:
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or str(pathlib.Path.home() / "AppData" / "Local")
    else:
        base = str(pathlib.Path.home() / ".config")   # 環境変数で別の場所（同期フォルダなど）へ向けられないように固定
    return pathlib.Path(base).resolve() / APP


# ---------------------------------------------------------------- Windows のファイル権限（icacls）
# 権限の文字列（SDDL）で、SID の代わりに使われる略号のうち、ここで出うるもの。知らない略号があれば止める
SDDL_ALIASES = {"WD": "S-1-1-0", "AN": "S-1-5-7", "AU": "S-1-5-11", "IU": "S-1-5-4", "NU": "S-1-5-2", "SU": "S-1-5-6",
                "SY": "S-1-5-18", "LS": "S-1-5-19", "NS": "S-1-5-20", "BA": "S-1-5-32-544", "BU": "S-1-5-32-545",
                "BG": "S-1-5-32-546", "PU": "S-1-5-32-547", "CO": "S-1-3-0", "CG": "S-1-3-1", "OW": "S-1-3-4",
                "RD": "S-1-5-32-555", "RU": "S-1-5-32-554", "WR": "S-1-5-33", "AC": "S-1-15-2-1"}
_SID = re.compile(r"^S-1-\d+(-\d+)+$")
_WIN_FAIL = "資格情報のファイルの権限を絞れなかったため、保存しませんでした（keyring を入れると OS の資格情報ストアに保存できます）"


def _system32() -> pathlib.Path:
    """Windows のシステムフォルダ（C:\\Windows\\System32 など）。環境変数ではなく OS に聞く。"""
    try:
        import ctypes
        buf = ctypes.create_unicode_buffer(260)
        n = ctypes.windll.kernel32.GetSystemDirectoryW(buf, 260)
    except Exception:
        n = 0
    if not n or n >= 260:
        raise Stop(_WIN_FAIL)
    return pathlib.Path(buf.value)


def _win_tool(name: str) -> str:
    # 名前だけで呼ぶと、Windows は実行したフォルダを先に探す（同じ名前の別のプログラムが動きうる）。必ず場所を指定する
    exe = _system32() / name
    if not exe.is_file():
        raise Stop(_WIN_FAIL)
    return str(exe)


def _win_run(args: list) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True)


def _current_sid() -> str:
    """いまの利用者の SID（S-1-5-21-…）。名前（環境変数 USERNAME）は書き換えられ、同名の別の利用者とも区別できないため使わない。"""
    r = _win_run([_win_tool("whoami.exe"), "/user", "/fo", "csv", "/nh"])
    if r.returncode != 0:
        raise Stop(_WIN_FAIL)
    # 出力は "事業所\\名前","S-1-5-21-…"（文字コードは端末の設定による。SID は ASCII なので最後の列だけを読む）
    out = r.stdout.decode("ascii", "ignore").strip().splitlines()
    sid = out[-1].rsplit(",", 1)[-1].strip().strip('"') if out else ""
    if not _SID.fullmatch(sid):
        raise Stop(_WIN_FAIL)
    return sid


def _acl_sids(path: pathlib.Path, icacls: str) -> list[str]:
    """ファイルの権限（DACL）に出てくる SID の一覧。icacls /save で SDDL を書き出して読む（表示の言語に左右されない）。"""
    save = path.parent / f".acl-{secrets.token_hex(6)}.txt"
    try:
        r = _win_run([icacls, str(path), "/save", str(save)])
        if r.returncode != 0 or not save.exists():
            raise Stop(_WIN_FAIL)
        text = save.read_bytes().decode("utf-16", "strict")
    except (OSError, UnicodeDecodeError):
        raise Stop(_WIN_FAIL)
    finally:
        try:
            save.unlink()
        except OSError:
            pass
    lines = [ln for ln in text.splitlines() if ln.strip()]
    if len(lines) < 2:
        raise Stop(_WIN_FAIL)
    m = re.search(r"D:([A-Z]*)((?:\([^)]*\))*)", lines[1])
    if not m:
        raise Stop(_WIN_FAIL)
    if "P" not in m.group(1):
        raise Stop(_WIN_FAIL)   # 継承が外れていない
    sids = []
    for ace in re.findall(r"\(([^)]*)\)", m.group(2)):
        f = ace.split(";")
        if len(f) < 6:
            raise Stop(_WIN_FAIL)
        sid = SDDL_ALIASES.get(f[5], f[5])
        if not _SID.fullmatch(sid):
            raise Stop(_WIN_FAIL)   # 知らない略号
        sids.append(sid)
    return sids


def _win_restrict_to_me(path: pathlib.Path) -> None:
    icacls = _win_tool("icacls.exe")
    me = _current_sid()
    r = _win_run([icacls, str(path), "/inheritance:r", "/grant:r", f"*{me}:F"])
    if r.returncode != 0:
        raise Stop(_WIN_FAIL)
    # /grant:r は自分の分を置き換えるだけで、ほかの利用者に明示的に付いた許可・拒否は残る。1つずつ外す
    for sid in sorted({s for s in _acl_sids(path, icacls) if s != me}):
        if _win_run([icacls, str(path), "/remove", f"*{sid}"]).returncode != 0:
            raise Stop(_WIN_FAIL)
    if set(_acl_sids(path, icacls)) != {me}:
        raise Stop(_WIN_FAIL)   # 読み戻して、自分だけになっていなければ止める


# OS の資格情報ストアとして認めるもの（平文で保存するものや、作者の分からないものは使わない）
NATIVE_KEYRINGS = {"keyring.backends.Windows.WinVaultKeyring", "keyring.backends.macOS.Keyring",
                   "keyring.backends.SecretService.Keyring", "keyring.backends.libsecret.Keyring",
                   "keyring.backends.kwallet.DBusKeyring"}


class Store:
    """client_id・client_secret・refresh_token・access_token を保存する。
    OS の資格情報ストア（keyring があり、OS 標準のものだけ）か、利用者だけが読めるファイル。守れないときは止める。"""

    FIELDS = ("client_id", "client_secret", "refresh_token", "access_token", "expires_at")

    def __init__(self, use_file: bool = False):
        self.kr = None
        if not use_file:
            try:
                import keyring  # type: ignore
                b = keyring.get_keyring()
                name = f"{type(b).__module__}.{type(b).__name__}"
                if name in NATIVE_KEYRINGS:
                    self.kr = keyring
            except Exception:
                self.kr = None
        self.dir = _config_dir()
        self.path = self.dir / "credentials.json"

    def where(self) -> str:
        return "OS の資格情報ストア" if self.kr else "利用者だけが読めるファイル（設定フォルダ）"

    def _check_dir(self, create: bool) -> None:
        why = _remote_reason(self.dir)
        if why or _inside_git(self.dir):
            raise Stop("資格情報の保存先（設定フォルダ）が" + (why or "Git のリポジトリの中") + "にあるため止めました")
        if not self.dir.exists():
            if not create:
                return
            self.dir.mkdir(parents=True, mode=0o700)
        st = os.lstat(self.dir)
        if os.path.islink(self.dir):
            raise Stop("設定フォルダがリンクになっているため止めました")
        if os.name != "nt":
            if st.st_uid != os.getuid():
                raise Stop("設定フォルダの持ち主が自分ではないため止めました")
            os.chmod(self.dir, 0o700)

    def _protect_windows(self, path: pathlib.Path) -> None:
        # Windows：継承を外し、自分（利用者の SID）だけに読み書きを許す。ほかの利用者に明示的に付いた許可・拒否も外し、
        # 最後に権限を読み戻して、自分以外の項目が残っていないことを確かめる。できなければ止める（一時ファイルは消す）
        try:
            _win_restrict_to_me(path)
        except Stop:
            if path.name.startswith(".cred-"):
                path.unlink(missing_ok=True)
            raise

    def load(self) -> dict:
        if self.kr:
            raw = self.kr.get_password(APP, "credentials")
            return json.loads(raw) if raw else {}
        self._check_dir(create=False)
        if not self.path.exists() and not os.path.islink(self.path):
            return {}
        if os.path.islink(self.path):
            raise Stop("資格情報のファイルがリンクになっているため止めました")
        if os.name == "nt":
            self._protect_windows(self.path)   # 読む前に、自分だけに絞り直す（できなければ止める）
        else:
            st = os.lstat(self.path)
            if st.st_uid != os.getuid() or st.st_mode & 0o077:
                raise Stop("資格情報のファイルを他の利用者も読める状態のため止めました。--logout で消してからログインし直してください")
        return json.loads(self.path.read_text(encoding="utf-8"))

    def save(self, data: dict) -> None:
        data = {k: data[k] for k in self.FIELDS if data.get(k) is not None}
        raw = json.dumps(data)
        if self.kr:
            self.kr.set_password(APP, "credentials", raw)
            return
        self._check_dir(create=True)
        tmp = self.dir / f".cred-{secrets.token_hex(8)}.tmp"
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
        try:
            fd = os.open(tmp, flags, 0o600)
            if os.name == "nt":
                os.close(fd)
                self._protect_windows(tmp)   # 中身を書く前に、自分だけに絞る
                fd = os.open(tmp, os.O_WRONLY | os.O_TRUNC)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(raw)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, self.path)
            if os.name == "nt":
                self._protect_windows(self.path)
        finally:
            if tmp.exists():
                tmp.unlink()

    def clear(self) -> None:
        if self.kr:
            try:
                self.kr.delete_password(APP, "credentials")
            except Exception:
                pass
        if self.path.exists() or os.path.islink(self.path):
            self.path.unlink()
        for t in self.dir.glob(".cred-*.tmp") if self.dir.exists() else []:
            t.unlink()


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
        try:
            tok = json.loads(raw)
            access, refresh, life = tok["access_token"], tok["refresh_token"], int(tok.get("expires_in", 21600))
            ok = isinstance(access, str) and isinstance(refresh, str) and 10 <= len(access) <= 4096 and 10 <= len(refresh) <= 4096 and 60 <= life <= 86400
        except (ValueError, KeyError, TypeError):
            ok = False
        if not ok:
            raise Stop("トークンの応答の形が想定と違うため止めました。--login でログインし直してください")
        granted = str(tok.get("scope") or "").split()
        if "write" in granted:
            # 読み取りだけを求めたのに書き込みの権限が付いた。保存せずに止める（アプリの権限設定を「参照」だけにする）
            raise Stop("書き込みの権限が付いたトークンが発行されたため、保存せずに止めました。freee のアプリの権限設定を読み取りだけにしてください")
        # リフレッシュトークンは1回しか使えないため、受け取ったらすぐ保存する（保存できなければ止める）
        self.cred.update(access_token=access, refresh_token=refresh, expires_at=int(time.time()) + life - 120)
        try:
            self.store.save(self.cred)
        except Stop:
            raise
        except Exception as e:
            raise Stop(f"新しいトークンを保存できませんでした（{type(e).__name__}）。--login でログインし直してください")

    def setup_client(self) -> None:
        if self.cred.get("client_id") and self.cred.get("client_secret"):
            return
        say("freee のアプリの Client ID と Client Secret を入力します（画面には表示しません。保存先：" + self.store.where() + "）")
        cid = secret_input("Client ID: ").strip()
        sec = secret_input("Client Secret: ").strip()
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
            code = secret_input("画面に表示された認可コードを貼り付けてください（表示しません）: ").strip()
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
            timeout = 5   # 受け付けた接続に、要求を読む前から時間の上限を付ける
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

        class S(http.server.HTTPServer):
            def handle_error(self, request, client_address):   # 例外の内容（URL など）を画面に出さない
                pass

        srv = S(("127.0.0.1", self.port), H)
        srv.timeout = 5
        try:
            webbrowser.open(url)
            deadline = time.monotonic() + 300
            while "code" not in got and time.monotonic() < deadline:
                srv.handle_request()   # 1回の待ちは最長5秒。関係のない接続が来ても待ち続けない
        finally:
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
                say(f"  {c['id']}  {plain(c.get('display_name') or c.get('name') or '(名前なし)')}")
            v = input("取得する事業所の事業所IDを入力してください: ").strip()
            if not v.isdigit():
                raise Stop("事業所IDが数字ではありません")
            company_id = int(v)
    match = [c for c in comps if c["id"] == company_id]
    if not match:
        raise Stop("その事業所IDは、このログインで見られる事業所にありません")
    detail = api.get(f"/api/1/companies/{company_id}")["company"]
    if detail.get("id") not in (None, company_id):
        raise Stop("事業所の応答が、指定した事業所IDと違うため止めました")
    name = plain(detail.get("display_name") or detail.get("name") or match[0].get("display_name") or "").strip()
    if not name:
        raise Stop("事業所名を取得できませんでした（取り違え防止のため、名前のない事業所は取得しません）")
    return {"id": company_id, "name": name, "fiscal_years": detail.get("fiscal_years") or []}


def fiscal_range(company: dict, year: int | None) -> tuple[dict, dict | None]:
    fys = sorted(company["fiscal_years"], key=lambda f: f["start_date"])
    if not fys:
        raise Stop("事業所の会計年度を取得できませんでした")
    if year is None:
        today = time.strftime("%Y-%m-%d")
        cand = [f for f in fys if f["start_date"] <= today <= f["end_date"]] or [fys[-1]]
    else:
        cand = [f for f in fys if int(f["start_date"][:4]) == year]
        if not cand:
            raise Stop("指定した会計年度がこの事業所にありません")
    if len(cand) > 1:
        # 決算期の変更などで、同じ年に始まる会計年度が2つある。どちらか決められないので止める
        raise Stop("指定した年に始まる会計年度が複数あります。このツールでは取得できません（手作業で出力してください）")
    target = cand[0]
    months = C.month_list(target["start_date"], target["end_date"])
    if len(months) > 12 or len({m[5:] for m in months}) != len(months):
        # API の月の指定は月の番号（1〜12）。12か月を超える年度は同じ番号が2回出て区別できない
        raise Stop("会計年度が12か月を超えるため、このツールでは取得できません（手作業で出力してください）")
    prior = [f for f in fys if f["end_date"] < target["start_date"]]
    return target, (prior[-1] if prior else None)


def fetch_journal(api: Api, cid: int, fy: dict) -> bytes:
    req = api.get("/api/1/journals", {"company_id": cid, "download_type": "generic_v2", "encoding": "utf-8",
                                      "start_date": fy["start_date"], "end_date": fy["end_date"]})["journals"]
    if req.get("company_id") not in (None, cid):
        raise Stop("仕訳帳の応答が、指定した事業所と違うため止めました")
    rid = int(req["id"])
    for i in range(120):   # 最長およそ10分
        st = api.get(f"/api/1/journals/reports/{rid}/status", {"company_id": cid})["journals"]
        if st.get("company_id") not in (None, cid) or (st.get("start_date") and st["start_date"] != fy["start_date"]) or (st.get("end_date") and st["end_date"] != fy["end_date"]):
            raise Stop("仕訳帳の応答の事業所・期間が、指定と違うため止めました")
        if st.get("status") == "uploaded":
            break
        if st.get("status") == "failed":
            raise Stop("freee 側で仕訳帳の作成に失敗しました。やり直してください")
        time.sleep(min(10, 2 + i))
    else:
        raise Stop("仕訳帳の作成が終わりませんでした（時間切れ）")
    return api.get(f"/api/1/journals/reports/{rid}/download", {"company_id": cid}, raw=True)


def _checked(resp: dict, key: str, want: dict) -> dict:
    """試算表の応答が、求めた事業所・年度・月のものかを確かめる（応答に項目があるときだけ比べる）。"""
    body = resp.get(key) if isinstance(resp, dict) else None
    if not isinstance(body, dict):
        raise Stop("試算表の応答の形が想定と違うため止めました")
    for k in ("company_id", "start_month", "end_month", "breakdown_display_type"):
        if k in want and k not in body:
            raise Stop("試算表の応答に、事業所・月・タグの指定が含まれていないため止めました")
    for k, v in want.items():
        if k in body and body[k] != v:
            raise Stop("試算表の応答の事業所・年度・月が、指定と違うため止めました")
    return resp


def fetch_reports(api: Api, cid: int, fy: dict, dim: str, months: list[str]):
    fy_year = int(fy["start_date"][:4])
    first = int(months[0][5:])
    bs, pl = {}, {}
    base = {"company_id": cid, "fiscal_year": fy_year, "breakdown_display_type": dim}
    for m in months:
        mm = int(m[5:])
        q = {**base, "start_month": first, "end_month": mm}
        bs[m] = _checked(api.get("/api/1/reports/trial_bs", q), "trial_bs", q)
        q = {**base, "start_month": mm, "end_month": mm}
        pl[m] = _checked(api.get("/api/1/reports/trial_pl", q), "trial_pl", q)
    q = {**base, "start_month": first, "end_month": int(months[-1][5:])}
    whole = _checked(api.get("/api/1/reports/trial_pl", q), "trial_pl", q)
    return bs, pl, whole


# ---------------------------------------------------------------- 保存先
def check_out_dir(path: str, assume_yes: bool) -> pathlib.Path:
    out = pathlib.Path(path).expanduser().resolve()
    if not out.is_dir():
        raise Stop("保存先のフォルダがありません。先にフォルダを作ってください")
    why = _remote_reason(out)
    if why and why.startswith("ネットワーク"):
        raise Stop(f"保存先が{why}です。手元のフォルダを指定してください")
    if why:
        say("警告：保存先はクラウドと同期しているフォルダのようです（OneDrive・Google ドライブ・Dropbox など）。")
        say("      関与先のデータがクラウドに送られます。事務所の規程で許されているときだけ続けてください。")
        if assume_yes or input("それでも保存する場合は「はい」と入力してください: ").strip() != "はい":
            raise Stop("保存先を変えてやり直してください")
    if _inside_git(out):
        raise Stop("保存先が Git のリポジトリの中です。取得したデータをリポジトリに入れないため、別のフォルダを指定してください")
    for t in out.glob(".tmp-*.csv"):   # 前回、途中で強制終了したときの一時ファイル（関与先のデータ）を消す（1時間より前のものだけ）
        try:
            if time.time() - t.stat().st_mtime > 3600:
                t.unlink()
        except OSError:
            pass
    return out


def safe_name(s: str) -> str:
    s = re.sub(r'[\\/:*?"<>|]', "_", plain(s)).strip(" .")
    return s[:60] or "事業所"


def _publish(tmp: pathlib.Path, dest: pathlib.Path) -> None:
    """上書きせずに置く。同じ名前があれば失敗する。"""
    try:
        os.link(tmp, dest)          # dest があれば FileExistsError
        tmp.unlink()
    except FileExistsError:
        raise
    except OSError:
        if os.name == "nt":
            os.rename(tmp, dest)    # Windows の rename は、dest があれば失敗する（上書きしない）
        else:
            # 上書きしない置き方（ハードリンク）ができないファイルシステムには保存しない
            raise Stop("保存先のフォルダでは、上書きしない保存ができません。別の（手元のディスクの）フォルダを指定してください")


def write_outputs(out: pathlib.Path, files: dict[str, str]) -> None:
    """全部そろってから書く。一時ファイルに書いてから置き、途中で失敗したら、この回に置いたファイルと一時ファイルを消す。既存のファイルは上書きしない。"""
    for name in files:
        if (out / name).exists():
            raise Stop("保存先に同じ名前のファイルがあります。上書きはしないので、別のフォルダを指定するか、古いファイルを移してください")
    tmps, placed = [], []
    ok = False
    try:
        for name, text in files.items():
            tmp = out / f".tmp-{secrets.token_hex(6)}.csv"
            tmps.append(tmp)
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
            with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
                f.write(text)
        for (name, _), tmp in zip(files.items(), tmps):
            try:
                _publish(tmp, out / name)
            except FileExistsError:
                raise Stop("保存の途中で、同じ名前のファイルができていました。上書きせずに止めました")
            placed.append(out / name)
        ok = True
    finally:
        for t in tmps:
            if t.exists():
                t.unlink()
        if not ok:
            for d in placed:
                if d.exists():
                    d.unlink()


class _Lock:
    """OS のファイルロック。プロセスが終われば（強制終了でも）OS が外す。"""

    def __init__(self, d: pathlib.Path):
        d.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.f = open(d / "run.lock", "a+")
        try:
            if os.name == "nt":
                import msvcrt
                self.f.seek(0)
                msvcrt.locking(self.f.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.f.close()
            raise Stop("別の取得（またはログアウト）が実行中です。終わってからやり直してください")

    def release(self):
        try:
            if os.name == "nt":
                import msvcrt
                self.f.seek(0)
                msvcrt.locking(self.f.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.f.fileno(), fcntl.LOCK_UN)
        except OSError:
            pass
        self.f.close()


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
    ap.add_argument("--credential-file", action="store_true", help="keyring があっても、ファイルに保存する")
    ap.add_argument("--yes", action="store_true", help="（テスト用）確認の入力を省く。クラウド同期フォルダの警告には使えない")
    a = ap.parse_args(argv)
    lock = None
    try:
        store = Store(use_file=a.credential_file)
        store._check_dir(create=True)
        lock = _Lock(store.dir)   # 同時に2つ動かさない（リフレッシュトークンは1回しか使えないため）。ログアウトも同じ
        if a.logout:
            store.clear()
            say("保存した資格情報を消しました")
            return 0
        tags = [t.strip() for t in a.tags.split(",") if t.strip()]
        if not tags or any(t not in C.DIMENSIONS for t in tags):
            raise Stop("--tags は partner・item・section から選んでください")
        if not a.out:
            raise Stop("--out で保存先のフォルダを指定してください（既定の保存先はありません）")
        out = check_out_dir(a.out, a.yes)
        http = Http()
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
        text, n = C.journal_csv(name, raw, start=fy["start_date"], end=fy["end_date"])
        files[f"{safe}_{comp['id']}_仕訳帳_当期_{fyl}.csv"] = text
        summary.append(f"当期の仕訳帳：{n}行")
        if prior and not a.no_prior:
            raw = fetch_journal(api, comp["id"], prior)
            text, n = C.journal_csv(name, raw, start=prior["start_date"], end=prior["end_date"])
            files[f"{safe}_{comp['id']}_仕訳帳_前期_{prior['start_date'][:4]}.csv"] = text
            summary.append(f"前期の仕訳帳：{n}行")
        for t in tags:
            bs, pl, whole = fetch_reports(api, comp["id"], fy, t, months)
            label = C.DIMENSIONS[t][2]
            text, st = C.monthly_bs(name, t, months, bs)
            files[f"{safe}_{comp['id']}_月次BS_{label}_{fyl}.csv"] = text
            summary.append(f"月次BS（{label}）：科目{st.accounts}・内訳{st.tag_rows}行・未選択を差額で補った科目{st.filled_unselected}・空欄{st.missing_cells}・内訳が科目合計と合わない箇所{st.tag_mismatch}")
            text, st = C.monthly_pl(name, t, months, pl, whole)
            files[f"{safe}_{comp['id']}_月次PL_{label}_{fyl}.csv"] = text
            summary.append(f"月次PL（{label}）：科目{st.accounts}・内訳{st.tag_rows}行・未選択を差額で補った科目{st.filled_unselected}・空欄{st.missing_cells}・内訳が科目合計と合わない箇所{st.tag_mismatch}・期間累計と照合できなかった行{st.unchecked}")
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
    finally:
        if lock:
            lock.release()


if __name__ == "__main__":
    sys.exit(main())
