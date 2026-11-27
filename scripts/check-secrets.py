#!/usr/bin/env python3
"""コミットの前に、秘密情報や関与先のデータが入っていないかを確かめる。

  python3 scripts/check-secrets.py            … ステージした（git add した）ファイルを調べる
  python3 scripts/check-secrets.py ファイル…   … 指定したファイルを調べる（--root でリポジトリの位置を指定）

見つけたときは、ファイルの場所と規則の名前だけを出す（見つけた値そのものは出さない）。
有効にする：  git config core.hooksPath .githooks
"""
import argparse
import pathlib
import re
import subprocess
import sys

NAME_RULES = [
    (re.compile(r"(^|/)credentials\.json$"), "資格情報のファイル"),
    (re.compile(r"(^|/)\.env(\..*)?$"), "環境変数のファイル"),
    (re.compile(r"(^|/)[^/]*token[^/]*\.(json|txt)$", re.I), "トークンらしいファイル"),
    (re.compile(r"(^|/)\.tmp-[0-9a-f]+\.csv$"), "取得の途中の一時ファイル"),
]
CONTENT_RULES = [
    (re.compile(r"""(access_token|refresh_token|client_secret|CLIENT_SECRET|ACCESS_TOKEN|REFRESH_TOKEN)["']?\s*[:=]\s*["'][A-Za-z0-9_\-.~+/=]{20,}["']"""), "トークン・シークレットの値"),
    (re.compile(r"Bearer\s+[A-Za-z0-9_\-.~+/=]{20,}"), "Authorization ヘッダーの値"),
    (re.compile(r"[?&]code=[A-Za-z0-9_\-]{20,}"), "認可コード"),
]
DATA_RULES = [
    (re.compile(r"^﻿?\"?月次推移[：:]"), "freee の月次推移（取得結果・実データの可能性）"),
    (re.compile(r"^﻿?[^\n]*,事業所名\r?$", re.M), "freee_fetch で取得した仕訳帳"),
]
ALLOWED_DATA_DIRS = ("tests/fixtures/",)   # 架空データだけを置く場所


def staged(root):
    out = subprocess.run(["git", "-C", str(root), "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"], capture_output=True, check=True)
    return [p for p in out.stdout.decode().split("\0") if p]


def read_staged(root, rel):
    r = subprocess.run(["git", "-C", str(root), "show", ":" + rel], capture_output=True)
    return r.stdout if r.returncode == 0 else b""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=None)
    ap.add_argument("files", nargs="*")
    a = ap.parse_args()
    root = pathlib.Path(a.root or subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()).resolve()
    if a.files:
        items = []
        for f in a.files:
            p = pathlib.Path(f).resolve()
            rel = p.relative_to(root).as_posix() if root in p.parents else p.name
            items.append((rel, p.read_bytes()))
    else:
        items = [(rel, read_staged(root, rel)) for rel in staged(root)]
    found = []
    for rel, data in items:
        for rx, label in NAME_RULES:
            if rx.search(rel):
                found.append((rel, label))
        text = data[:5_000_000].decode("utf-8", "ignore")
        for rx, label in CONTENT_RULES:
            if rx.search(text):
                found.append((rel, label))
        if not rel.startswith(ALLOWED_DATA_DIRS):
            for rx, label in DATA_RULES:
                if rx.search(text[:20000]):
                    found.append((rel, label))
    if found:
        print("コミットを止めました。次のファイルに、秘密情報か関与先のデータが含まれている可能性があります（値は表示しません）:")
        for rel, label in found:
            print(f"  {rel}：{label}")
        print("該当のファイルを git restore --staged <ファイル> で外してください。架空データなら tests/fixtures/ に置いてください。")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
