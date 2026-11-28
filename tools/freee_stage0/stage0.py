#!/usr/bin/env python3
"""v4.6 段階0：freee の「開発用テスト事業所」で、登録・消込・取り消しの動きを確かめる（実データのある事業所では使わない）。

  python tools/freee_stage0/stage0.py --out <結果を書くフォルダ>

確かめること（設計書 第2版の「未確認」1〜5）
  1. A：明細から取引を作る（POST /api/1/wallet_txns/{id}/create_deal）で明細が消込済みになるか。内訳行の金額の符号
  2. C：証憑を上げ（POST /api/1/receipts）→ 未決済の取引を receipt_ids 付きで作り（POST /api/1/deals）→ reconcile で消し込めるか。
     同じ reconcile の再送が冪等か、別の明細に同じ取引を消し込むと 409 になるか
  3. reset（消込の解除）→ DELETE の順で、明細が消込待ちに戻るか。reset せずに DELETE したときの明細の状態
  4. API で登録した取引の deal_origin_name
  5. POST /api/1/deals に payments（口座）を付けたとき、既存の明細が消し込まれるか、明細が増えるか

守ること
  - 書き込みは、このツールがこの実行で作ったもの（テスト用の口座・明細・取引・証憑）にだけ。終わったら全部消す
  - 事業所は、取得した一覧から ID を自分で入力し、事業所名を入力して確かめる。取引が多い事業所（実データらしい）では止める
  - トークン・Client Secret は保存しない（この実行の間だけメモリに置く）。結果のファイルにも書かない
  - 通信先は freee の公式ドメインだけ。リダイレクト・プロキシは使わない（tools/freee_fetch と同じ）
"""
from __future__ import annotations

import argparse
import base64
import datetime
import hashlib
import json
import pathlib
import re
import secrets
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "freee_fetch"))
import freee_fetch as FF  # noqa: E402  通信の部品（TLS・リダイレクトなし・プロキシなし）・入力を隠す・Stop を使う

API, AUTH = FF.API_HOST, FF.AUTH_HOST
MIN_INTERVAL = 1.0
MAX_DEALS = 200          # これより取引が多い事業所は実データとみなして止める
NAME = "v46段階0テスト（自動で消します）"
TINY_PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")


class Stop(FF.Stop):
    pass


class Owned:
    """この実行で作ったものの ID。書き込み・削除はこの中の ID にだけ許す。"""
    def __init__(self):
        self.walletables: set[int] = set()
        self.txns: set[int] = set()
        self.deals: set[int] = set()
        self.receipts: set[int] = set()


def guard(method: str, path: str, owned: Owned, company_id: int | None) -> None:
    n = r"(\d+)"
    def own(pattern, ids):
        m = re.fullmatch(pattern, path)
        return bool(m) and int(m.group(1)) in ids
    if method == "GET" and any(re.fullmatch(p, path) for p in [
            r"/api/1/companies", r"/api/1/companies/\d+", r"/api/1/walletables", r"/api/1/wallet_txns", r"/api/1/wallet_txns/\d+",
            r"/api/1/deals", r"/api/1/deals/\d+", r"/api/1/account_items", r"/api/1/taxes/companies/\d+", r"/api/1/receipts/\d+"]):
        return
    if company_id is None:
        raise Stop("事業所を確かめる前の書き込みは止めました")
    if method == "POST" and path in ("/api/1/walletables", "/api/1/wallet_txns", "/api/1/deals", "/api/1/receipts"):
        return
    if method == "POST" and any(own(rf"/api/1/wallet_txns/{n}/{a}", owned.txns) for a in ("create_deal", "reconcile", "reset")):
        return
    if method == "DELETE" and (own(rf"/api/1/deals/{n}", owned.deals) or own(rf"/api/1/wallet_txns/{n}", owned.txns)
                               or own(rf"/api/1/receipts/{n}", owned.receipts) or own(rf"/api/1/walletables/wallet/{n}", owned.walletables)):
        return
    raise Stop(f"許可していない通信のため止めました：{method} {path}")


def check_company(method, path, query, body, ctype, company_id):
    """送る company_id が、確かめた事業所と同じか。確かめる前は、事業所の一覧と取引の件数の読み取りだけを許す。"""
    sent = (query or {}).get("company_id")
    if body and ctype == "application/json":
        sent = json.loads(body).get("company_id", sent)
    elif body and ctype and ctype.startswith("multipart/"):
        m = re.search(rb'name="company_id"\r\n\r\n(\d+)\r\n', body)
        sent = int(m.group(1)) if m else None
    tm = re.fullmatch(r"/api/1/taxes/companies/(\d+)", path)
    if tm:
        sent = int(tm.group(1))
    if company_id is None:
        if method == "GET" and (path == "/api/1/companies" or path == "/api/1/deals" or re.fullmatch(r"/api/1/companies/\d+|/api/1/walletables", path)):
            return
        raise Stop("事業所を確かめる前の通信は止めました")
    if path == "/api/1/companies":
        return
    if sent is None or int(sent) != company_id:
        raise Stop(f"確かめた事業所（ID {company_id}）以外への通信は止めました")


class Client:
    def __init__(self):
        self.opener = FF._opener()
        self.last = 0.0
        self.token = ""
        self.owned = Owned()
        self.company_id: int | None = None
        self.log: list[dict] = []

    def _send(self, method, host, path, query=None, body=None, ctype=None, auth=True):
        if host == API:
            guard(method, path, self.owned, self.company_id)
            check_company(method, path, query, body, ctype, self.company_id)
        url = f"https://{host}{path}" + ("?" + urllib.parse.urlencode(query) if query else "")
        headers = {"Accept": "application/json"}
        if ctype:
            headers["Content-Type"] = ctype
        if auth:
            headers["Authorization"] = "Bearer " + self.token
        wait = self.last + MIN_INTERVAL - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        self.last = time.monotonic()
        req = urllib.request.Request(url, data=body, method=method, headers=headers)
        try:
            with self.opener.open(req, timeout=60) as r:
                status, raw, rid = r.status, r.read(), r.headers.get("X-Freee-Request-ID")
        except urllib.error.HTTPError as e:
            status, raw, rid = e.code, e.read() or b"", e.headers.get("X-Freee-Request-ID") if e.headers else None
            e.close()
        except OSError:
            raise Stop("freee に接続できませんでした（ネットワークを確認してください）")
        try:
            data = json.loads(raw) if raw else None
        except ValueError:
            data = None
        if host == API:
            # テスト事業所の応答だけを扱う前提で、エラーの文言は結果に残す（原因を調べるため）。トークンは入らない
            errors = [m for e in (data or {}).get("errors", []) for m in e.get("messages", [])] if isinstance(data, dict) and status >= 400 else []
            self.log.append({"method": method, "path": path, "status": status, "request_id": rid, "errors": errors})
        return status, data

    def get(self, path, **q):
        return self._send("GET", API, path, query=q)

    def post(self, path, obj):
        return self._send("POST", API, path, body=json.dumps(obj).encode(), ctype="application/json")

    def delete(self, path, **q):
        return self._send("DELETE", API, path, query=q)

    def upload(self, path, fields: dict, filename: str, content: bytes, mime: str):
        b = "----v46stage0" + secrets.token_hex(8)
        parts = []
        for k, v in fields.items():
            parts.append(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
        parts.append(f'--{b}\r\nContent-Disposition: form-data; name="receipt"; filename="{filename}"\r\nContent-Type: {mime}\r\n\r\n'.encode() + content + b"\r\n")
        parts.append(f"--{b}--\r\n".encode())
        return self._send("POST", API, path, body=b"".join(parts), ctype=f"multipart/form-data; boundary={b}")

    # ---- ログイン（書き込みの権限のアプリ。トークンは保存しない）
    def login(self, port: int):
        FF.say("書き込みの権限を付けた、段階0専用の freee アプリの Client ID と Client Secret を入力します（画面に表示せず、保存もしません）")
        cid = FF.secret_input("Client ID: ").strip()
        sec = FF.secret_input("Client Secret: ").strip()
        if not cid or not sec:
            raise Stop("Client ID と Client Secret が必要です")
        state, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        redirect = f"http://127.0.0.1:{port}/callback"
        q = {"response_type": "code", "client_id": cid, "redirect_uri": redirect, "state": state, "prompt": "select_company",
             "scope": "read write", "code_challenge": challenge, "code_challenge_method": "S256"}
        url = FF.AUTHORIZE_URL + "?" + urllib.parse.urlencode(q)
        FF.say("ブラウザで freee のログイン画面を開きます。**開発用テスト事業所だけ**を選んで許可してください。")
        FF.say(url)
        auth = FF.Auth.__new__(FF.Auth)   # 受け取りの待ち受け（_wait_local）だけ借りる
        auth.port = port
        code = auth._wait_local(url, state)
        if not code:
            raise Stop("認可コードを受け取れませんでした")
        status, tok = self._send("POST", AUTH, FF.TOKEN_PATH, body=urllib.parse.urlencode({
            "grant_type": "authorization_code", "client_id": cid, "client_secret": sec, "code": code,
            "redirect_uri": redirect, "code_verifier": verifier}).encode(), ctype="application/x-www-form-urlencoded", auth=False)
        if status != 200 or not isinstance(tok, dict) or not isinstance(tok.get("access_token"), str):
            raise Stop(f"トークンを取得できませんでした（HTTP {status}）")
        self.token = tok["access_token"]


def today() -> str:
    return datetime.date.today().isoformat()


def choose_test_company(c: Client) -> dict:
    st, d = c.get("/api/1/companies")
    comps = (d or {}).get("companies") or []
    if st != 200 or not comps:
        raise Stop("事業所の一覧を取得できませんでした")
    FF.say("このログインで見られる事業所：")
    for x in comps:
        FF.say(f"  ID {x['id']}：{FF.plain(x.get('display_name') or x.get('name') or '')}")
    if len(comps) == 1:
        target = comps[0]
    else:
        import unicodedata
        tests = [x for x in comps if re.search(r"テスト|開発|test", str(x.get("display_name") or x.get("name") or ""), re.I)]
        if tests:
            FF.say("名前に「テスト」「開発」が入っている事業所：" + "、".join(f"ID {x['id']}「{FF.plain(x.get('display_name') or x.get('name') or '')}」" for x in tests))
        raw = unicodedata.normalize("NFKC", input("開発用テスト事業所の ID（数字）を入力して Enter: ")).strip().removeprefix("ID").strip()
        target = next((x for x in comps if str(x["id"]) == raw), None)
        if not target:
            raise Stop("その ID の事業所は一覧にありません")
    name = FF.plain(target.get("display_name") or target.get("name") or "")
    FF.say(f"使う事業所：ID {target['id']}「{name}」")
    if input("これが実データのない「開発用テスト事業所」なら、半角で y を入力して Enter: ").strip().lower() != "y":
        raise Stop("開発用テスト事業所であることを確かめられなかったため止めました")
    st, d = c.get("/api/1/deals", company_id=target["id"], limit=1)
    total = ((d or {}).get("meta") or {}).get("total_count")
    if st != 200 or total is None:
        raise Stop("取引の件数を確かめられませんでした")
    if total > MAX_DEALS:
        raise Stop(f"この事業所には取引が {total} 件あります。実データのある事業所かもしれないため止めました（開発用テスト事業所で実行してください）")
    st, d = c.get("/api/1/walletables", company_id=target["id"], with_sync_status="true", with_last_synced_at="true")
    synced = [w for w in (d or {}).get("walletables") or [] if w.get("last_synced_at") or w.get("sync_status") not in (None, "", "unsynced", "disabled")]
    if st != 200:
        raise Stop("口座の一覧を確かめられませんでした")
    sync_info = [{"type": w.get("type"), "sync_status": w.get("sync_status"), "last_synced_at": w.get("last_synced_at")} for w in synced]
    # freee が用意する「開発用テスト事業所」には、見本の同期口座が入っていることがある。名前が開発用テスト事業所のときだけ続ける
    if synced and not re.fullmatch(r"開発用テスト事業所.*", name):
        raise Stop(f"この事業所には銀行・カードと同期している口座が {len(synced)} つあります。実データのある事業所かもしれないため止めました")
    if synced:
        FF.say(f"同期している口座が {len(synced)} つありますが、「開発用テスト事業所」なので続けます（その口座には触れません）")
    c.company_id = target["id"]
    return {"id": target["id"], "name": name, "deals_before": total, "walletables_before": len((d or {}).get("walletables") or []), "synced_walletables": sync_info}


def run(c: Client, R: dict) -> dict:
    """結果は R に少しずつ書く（途中で止まっても、そこまでの観察が残る）。"""
    cid = c.company_id
    st, d = c.get("/api/1/account_items", company_id=cid)
    items = (d or {}).get("account_items") or []
    acct = next((x for x in items if x.get("name") == "消耗品費"), None) or next((x for x in items if x.get("account_category") in ("経費", "販売管理費")), None)
    if not acct:
        raise Stop("経費の勘定科目が見つかりませんでした")
    tax = acct.get("default_tax_code") or acct.get("tax_code")
    R["account"] = {"id": acct["id"], "name": acct.get("name"), "tax_code": tax}

    st, d = c.post("/api/1/walletables", {"company_id": cid, "name": NAME, "type": "wallet", "is_asset": True})
    w = (d or {}).get("walletable") or {}
    if st in (200, 201) and not w.get("id"):
        raise Stop(f"テスト用の口座の作成に成功したようですが ID が分かりません。freee の画面で口座「{NAME}」を探して消してください")
    if st not in (200, 201):
        raise Stop(f"テスト用の口座を作れませんでした（HTTP {st}）")
    c.owned.walletables.add(w["id"])
    R["walletable"] = {"id": w["id"], "type": w.get("type")}

    def txn(amount, desc):
        st, d = c.post("/api/1/wallet_txns", {"company_id": cid, "walletable_type": "wallet", "walletable_id": w["id"], "entry_side": "expense",
                                               "amount": amount, "date": today(), "description": desc})
        t = (d or {}).get("wallet_txn") or {}
        if st in (200, 201) and not t.get("id"):
            raise Stop(f"テスト用の明細の作成に成功したようですが ID が分かりません。freee の画面で口座「{NAME}」の明細を消してください")
        if st not in (200, 201):
            raise Stop(f"テスト用の明細を作れませんでした（HTTP {st}）")
        c.owned.txns.add(t["id"])
        return t

    def txn_status(tid):
        st, d = c.get(f"/api/1/wallet_txns/{tid}", company_id=cid)
        t = (d or {}).get("wallet_txn") or {}
        return {"status": t.get("status"), "due_amount": t.get("due_amount")} if st == 200 else {"http": st}

    def deal_info(did):
        st, d = c.get(f"/api/1/deals/{did}", company_id=cid)
        x = (d or {}).get("deal") or {}
        return {"http": st, "status": x.get("status"), "deal_origin_name": x.get("deal_origin_name"), "ref_number": x.get("ref_number"),
                "type": x.get("type"), "amount": x.get("amount"), "due_amount": x.get("due_amount"),
                "details": [{"amount": r.get("amount"), "entry_side": r.get("entry_side"), "account_item_id": r.get("account_item_id"), "tax_code": r.get("tax_code")} for r in x.get("details") or []],
                "payment_rows": [{"amount": r.get("amount"), "from_walletable_type": r.get("from_walletable_type"), "from_walletable_id": r.get("from_walletable_id"), "date": r.get("date")} for r in x.get("payments") or []],
                "payments": len(x.get("payments") or []), "receipts": [r.get("id") for r in x.get("receipts") or []]} if st == 200 else {"http": st}

    def own_deal(d, st=None):
        did = ((d or {}).get("deal") or {}).get("id")
        if st in (200, 201) and not did:
            raise Stop("取引の作成に成功したようですが ID が分かりません。freee の画面で管理番号「v46-s0-」の取引を探して消してください")
        if did:
            c.owned.deals.add(int(did))
        return did

    # ---- 1. A：create_deal（内訳行の金額の符号を確かめる）
    t1 = txn(1100, "v46段階0 A")
    A = R["A_create_deal"] = {"txn_before": txn_status(t1["id"])}
    for sign in (1, -1):
        st, d = c.post(f"/api/1/wallet_txns/{t1['id']}/create_deal", {"company_id": cid, "ref": f"v46-s0-A{sign}",
                       "deal_lines": [{"account_item_id": acct["id"], "tax_code": tax, "amount": 1100 * sign, "description": "v46段階0"}]})
        A[f"create_deal_sign_{'plus' if sign > 0 else 'minus'}"] = {"http": st, "response_keys": sorted((d or {}).keys()) if isinstance(d, dict) else None}
        if st in (200, 201):
            ids = [int(x) for x in ((d or {}).get("deal_ids") or [])]   # 応答は {"deal_ids": [...]}（スキーマ）
            c.owned.deals.update(ids)
            A["deal_ids"] = ids
            A["deal_id"] = ids[0] if ids else None
            if not ids:
                raise Stop("明細からの取引の作成に成功したようですが取引 ID が分かりません。freee の画面で口座「" + NAME + "」の取引を消してください")
            A["amount_sign_that_worked"] = "plus" if sign > 0 else "minus"
            break
    A["txn_after_create"] = txn_status(t1["id"])
    if A.get("deal_id"):
        A["deal"] = deal_info(A["deal_id"])
        st, _ = c.post(f"/api/1/wallet_txns/{t1['id']}/reset", {"company_id": cid})
        A["reset_http"] = st
        A["txn_after_reset"] = txn_status(t1["id"])
        A["deal_after_reset"] = deal_info(A["deal_id"])
        st, _ = c.delete(f"/api/1/deals/{A['deal_id']}", company_id=cid)
        A["delete_after_reset_http"] = st
        A["txn_after_delete"] = txn_status(t1["id"])

    # ---- 2. C：証憑 → 未決済の取引 → reconcile（冪等・409）→ reset せずに DELETE
    C = R["C_receipt_deal_reconcile"] = {}
    st, d = c.upload("/api/1/receipts", {"company_id": cid, "description": "v46段階0（自動で消します）", "document_type": "receipt",
                                          "qualified_invoice": "unselected"}, "v46-stage0.png", TINY_PNG, "image/png")
    rid = ((d or {}).get("receipt") or {}).get("id")
    C["receipt_upload_http"] = st
    if st in (200, 201) and not rid:
        raise Stop("証憑のアップロードに成功したようですが ID が分かりません。freee のファイルボックスで「v46段階0」を探して消してください")
    if rid:
        c.owned.receipts.add(int(rid))
    t2 = txn(2200, "v46段階0 C")
    body = {"company_id": cid, "issue_date": today(), "type": "expense", "ref_number": "v46-s0-C",
            "details": [{"account_item_id": acct["id"], "tax_code": tax, "amount": 2200, "description": "v46段階0"}]}
    if rid:
        body["receipt_ids"] = [rid]
    st, d = c.post("/api/1/deals", body)
    did = own_deal(d, st)
    C["deal_create_http"] = st
    if did:
        C["deal_before_reconcile"] = deal_info(did)
        rec = {"company_id": cid, "deals": [{"deal_id": did, "amount": 2200}]}
        st1, d1 = c.post(f"/api/1/wallet_txns/{t2['id']}/reconcile", rec)
        st2, d2 = c.post(f"/api/1/wallet_txns/{t2['id']}/reconcile", rec)
        C["reconcile_http"], C["reconcile_again_http"] = st1, st2
        C["reconcile_again_same_response"] = st1 == st2 == 200 and d1 == d2   # 両方成功して、応答が同じとき
        C["reconcile_response_keys_ok"] = isinstance(d1, dict) and {"wallet_txn_id", "deal_ids"} <= set(d1)
        C["after_second_reconcile"] = {"txn": txn_status(t2["id"]), "deal": deal_info(did)}
        C["reconcile_response"] = d1 if isinstance(d1, dict) else None
        C["txn_after_reconcile"] = txn_status(t2["id"])
        C["deal_after_reconcile"] = deal_info(did)
        t3 = txn(2200, "v46段階0 C 二重")
        st3, _ = c.post(f"/api/1/wallet_txns/{t3['id']}/reconcile", {"company_id": cid, "deals": [{"deal_id": did, "amount": 2200}]})
        C["reconcile_same_deal_other_txn_http"] = st3
        C["other_txn_after"] = txn_status(t3["id"])
        C["reconcile_same_deal_other_txn_errors"] = c.log[-2]["errors"] if len(c.log) >= 2 else None
        C["deal_after_other_txn"] = deal_info(did)
        st, _ = c.delete(f"/api/1/deals/{did}", company_id=cid)
        C["delete_without_reset_http"] = st
        C["txn_after_delete_without_reset"] = txn_status(t2["id"])

    # ---- 3. payments 付きの POST /api/1/deals で、既存の明細が消し込まれるか
    P = R["P_deal_with_payments"] = {}
    t4 = txn(3300, "v46段階0 payments")
    st, d = c.get("/api/1/wallet_txns", company_id=cid, walletable_type="wallet", walletable_id=w["id"], limit=100)
    if st != 200:
        raise Stop("テスト用の口座の明細を読めませんでした")
    before = {x["id"] for x in (d or {}).get("wallet_txns") or []}
    st, d = c.post("/api/1/deals", {"company_id": cid, "issue_date": today(), "type": "expense", "ref_number": "v46-s0-P",
                                    "details": [{"account_item_id": acct["id"], "tax_code": tax, "amount": 3300}],
                                    "payments": [{"amount": 3300, "from_walletable_type": "wallet", "from_walletable_id": w["id"], "date": today()}]})
    did = own_deal(d, st)
    P["deal_create_http"] = st
    P["existing_txn_after"] = txn_status(t4["id"])
    st, d = c.get("/api/1/wallet_txns", company_id=cid, walletable_type="wallet", walletable_id=w["id"], limit=100)
    if st != 200:
        raise Stop("テスト用の口座の明細を読めませんでした")
    after = (d or {}).get("wallet_txns") or []
    P["txns_in_wallet_before"], P["txns_in_wallet_after"] = len(before), len(after)
    P["new_txns_created_by_deal"] = [{"id": x["id"], "amount": x.get("amount"), "status": x.get("status"), "date": x.get("date")} for x in after if x["id"] not in before]
    for x in after:   # 取引の登録で freee が作った明細も、このテスト用の口座のものなので後で消す
        c.owned.txns.add(int(x["id"]))
    if did:
        P["deal"] = deal_info(did)
    return R


def cleanup(c: Client) -> dict:
    """作ったものを全部消す。1件の失敗で止めず、残ったもの（leftovers）を一覧にする。"""
    out, left = {"reset": {}}, {}
    cid = c.company_id
    if cid is None:
        return out
    def call(fn, *a, **k):
        try:
            return fn(*a, **k)[0]
        except FF.Stop as e:
            return f"止まった：{e}"
        except Exception as e:   # 片付けは最後まで続ける
            return f"失敗：{type(e).__name__}"
    for tid in sorted(c.owned.txns):
        out["reset"][str(tid)] = call(c.post, f"/api/1/wallet_txns/{tid}/reset", {"company_id": cid})
    for kind, ids, path in (("deals", c.owned.deals, "/api/1/deals/{}"), ("wallet_txns", c.owned.txns, "/api/1/wallet_txns/{}"),
                            ("receipts", c.owned.receipts, "/api/1/receipts/{}"), ("walletables", c.owned.walletables, "/api/1/walletables/wallet/{}")):
        res = {}
        for i in sorted(ids):
            res[str(i)] = call(c.delete, path.format(i), company_id=cid)
            if res[str(i)] not in (200, 204, 404):   # 404 はもう無い（reset で freee が消した取引など）
                left.setdefault(kind, []).append(i)
        out[kind] = res
    out["leftovers"] = left
    if left:
        FF.say("消せなかったものがあります（freee の画面で「v46段階0」「v46-s0-」を探して消してください）：" + json.dumps(left, ensure_ascii=False))
    return out


def token_from_clipboard() -> str:
    """貼り付けの操作をなくす：freee の画面の「クリップボードにコピー」を押してもらい、クリップボードから読む（画面には出さない・保存しない）。"""
    import subprocess
    FF.say("freee の開発者ページで、アクセストークンの下の「クリップボードにコピー」を押してください。")
    input("押したら、ここで Enter キーを押してください（ほかは何も入力しなくて大丈夫です）: ")
    try:
        if sys.platform == "win32":
            r = subprocess.run(["powershell", "-NoProfile", "-Command", "Get-Clipboard -Raw"], capture_output=True, text=True, timeout=20)
            text = r.stdout
        else:
            raise OSError
    except (OSError, subprocess.SubprocessError):
        return FF.secret_input("クリップボードを読めませんでした。アクセストークンを貼り付けて Enter: ").strip()
    tok = (text or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9._~+/=-]{20,4096}", tok):
        raise Stop("クリップボードにアクセストークンが入っていないようです。freee の画面の「クリップボードにコピー」を押してから、もう一度実行してください")
    FF.say("アクセストークンを読み取りました（表示・保存はしません）")
    return tok


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="v4.6 段階0：freee の開発用テスト事業所で、登録・消込・取り消しの動きを確かめる")
    ap.add_argument("--out", required=True, help="結果（JSON）を書くフォルダ")
    ap.add_argument("--port", type=int, default=8765, help="ログインの受け取りに使う 127.0.0.1 のポート（freee のアプリのコールバックURLと同じにする）")
    ap.add_argument("--token", action="store_true", help="アプリを作らず、freee の開発者ページ（開発用テスト事業所ID・アクセストークン）に出たアクセストークンを貼り付けて使う")
    a = ap.parse_args(argv)
    out = pathlib.Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    c = Client()
    report = {"at": datetime.datetime.now().isoformat(timespec="seconds"), "tool": "v4.6 stage0"}
    try:
        if a.token:
            c.token = token_from_clipboard()
            if not re.fullmatch(r"[A-Za-z0-9._~+/=-]{20,4096}", c.token):
                raise Stop("アクセストークンの形が違います")
        else:
            c.login(a.port)
        report["company"] = choose_test_company(c)
        try:
            report["results"] = {}
            run(c, report["results"])
        finally:
            report["cleanup"] = cleanup(c)
    except FF.Stop as e:
        report["stopped"] = str(e)
        FF.say("止めました：" + str(e))
    finally:
        c.token = ""
        report["calls"] = c.log
        (out / "stage0_result.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
        FF.say(f"結果：{out / 'stage0_result.json'}（トークン・Client Secret は書いていません）")
    return 0 if "stopped" not in report else 1


if __name__ == "__main__":
    sys.exit(main())
