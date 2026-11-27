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
KEY = r"""(?<![A-Za-z0-9_])(?:access[_-]?token|refresh[_-]?token|client[_-]?secret)"""
CONTENT_RULES = [
    # JSON・Python・YAML・.env・ini（引用符あり・なし、エスケープした引用符、大文字小文字を問わない）
    (re.compile(KEY + r"""\\?["']?\s*[:=]\s*\\?["']?[A-Za-z0-9_\-.~+/=]{16,}""", re.I), "トークン・シークレットの値"),
    (re.compile(r"Bearer\s+[A-Za-z0-9_\-.~+/=]{20,}"), "Authorization ヘッダーの値"),
    (re.compile(r"[?&]code=[A-Za-z0-9_\-]{20,}"), "認可コード"),
]
DATA_RULES = [
    (re.compile(r"^﻿?\"?月次推移[：:]", re.M), "freee の月次推移（取得結果・実データの可能性）"),
    (re.compile(r"^﻿?[^\n]*,事業所名\r?$", re.M), "freee_fetch で取得した仕訳帳"),
    (re.compile(r"^﻿?[^\n]*借方勘定科目[^\n]*貸方勘定科目", re.M), "仕訳帳（関与先のデータの可能性）"),
    (re.compile(r"(貸借対照表|損益計算書|試算表)[^\n]{0,40}(期間|表示単位)"), "freee の帳票（関与先のデータの可能性）"),
]
CODE_EXT = (".py", ".js", ".mjs", ".cjs", ".ts", ".html", ".htm", ".css", ".md", ".sh", ".yml", ".yaml", ".toml")
MAX_BYTES = 20_000_000
FAKE_MARK = "架空"   # tests/fixtures に新しく置くデータには、架空であることを示す語を入れる
ALLOWED_DATA_DIRS = ("tests/fixtures/",)   # 架空データだけを置く場所


def staged(root):
    """（パス, 新しいファイルか）の一覧。"""
    out = subprocess.run(["git", "-C", str(root), "diff", "--cached", "--name-status", "--diff-filter=ACMR", "-z"], capture_output=True, check=True)
    parts = [p for p in out.stdout.decode("utf-8", "surrogateescape").split("\0") if p]
    items, i = [], 0
    while i < len(parts):
        st = parts[i]
        if st[0] in "RC":
            items.append((parts[i + 2], True))
            i += 3
        else:
            items.append((parts[i + 1], st[0] == "A"))
            i += 2
    return items


def read_staged(root, rel):
    r = subprocess.run(["git", "-C", str(root), "show", ":" + rel], capture_output=True)
    return r.stdout if r.returncode == 0 else None


def decode(data):
    """UTF-8（BOM あり・なし）と Shift_JIS の両方で読む。どちらでも調べる。"""
    texts = [data.decode("utf-8", "ignore")]
    try:
        texts.append(data.decode("cp932"))
    except UnicodeDecodeError:
        pass
    try:
        if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
            texts.append(data.decode("utf-16"))
    except UnicodeDecodeError:
        pass
    return texts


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
            tracked = subprocess.run(["git", "-C", str(root), "ls-files", "--error-unmatch", rel], capture_output=True).returncode == 0
            try:
                items.append((rel, p.read_bytes(), not tracked))
            except OSError:
                items.append((rel, None, not tracked))
    else:
        items = [(rel, read_staged(root, rel), new) for rel, new in staged(root)]
    found = []
    for rel, data, new in items:
        for rx, label in NAME_RULES:
            if rx.search(rel):
                found.append((rel, label))
        if data is None:
            found.append((rel, "読めないため調べられません（止めます）"))
            continue
        if len(data) > MAX_BYTES:
            found.append((rel, "大きすぎて調べきれません（止めます）"))
            continue
        texts = decode(data)
        for rx, label in CONTENT_RULES:
            if any(rx.search(t) for t in texts):
                found.append((rel, label))
        # 帳票・仕訳帳らしさは、プログラムや文書ではないファイル（CSV・テキスト・JSON など）で調べる
        hits = [] if rel.lower().endswith(CODE_EXT) else [label for rx, label in DATA_RULES if any(rx.search(t) for t in texts)]
        if hits:
            if not rel.startswith(ALLOWED_DATA_DIRS):
                found += [(rel, h) for h in hits]
            elif new and not any(FAKE_MARK in t for t in texts):
                found.append((rel, "tests/fixtures に新しく置くデータに「架空」の語がありません（実データの可能性）"))
    if found:
        print("コミットを止めました。次のファイルに、秘密情報か関与先のデータが含まれている可能性があります（値は表示しません）:")
        for rel, label in found:
            print(f"  {rel}：{label}")
        print("該当のファイルを git restore --staged <ファイル> で外してください。架空データなら tests/fixtures/ に置いてください。")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
