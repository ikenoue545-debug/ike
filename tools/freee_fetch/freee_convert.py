"""freee API の応答（JSON・仕訳帳CSV）を、自計化レビューの受信トレイが読める CSV に変換する。

ここは通信もファイルの読み書きもしない（純粋な変換だけ）。テストは架空の JSON で行う。

手作業で出力した CSV（tests/fixtures/freee/*.csv）との対応：
  - 月次推移の BS：タイトル行「月次推移：貸借対照表_{事業所名}（期間：YYYY年MM月～YYYY年MM月、表示単位：円）」、
    見出し「勘定科目コード, (空), {タグ}, 期首, YYYY-MM…」、各月は月末残高、期首は期首残高
  - 月次推移の PL：見出し「勘定科目コード, (空), {タグ}, YYYY-MM…, 期間累計」、各月は単月の金額
  - 科目の合計行（タグ欄が空）と、タグ別の行（未選択を含む）を別の行に置く
  - 金額は円の整数（API の値をそのまま。端数処理はしない）
  - 全項目を " で囲み、改行は LF、BOM なし（手作業 CSV と同じ）
"""
from __future__ import annotations

import csv
import io
from dataclasses import dataclass, field

DIMENSIONS = {
    # API の breakdown_display_type → (応答の内訳配列のキー, CSV の列見出し, ファイル名の語)
    "partner": ("partners", "取引先", "取引先"),
    "item": ("items", "品目", "品目"),
    "section": ("sections", "部門", "部門"),
}
UNSELECTED = "未選択"
# BS の最上位の区分は、月次推移の画面では見出しが「資産の部」などになる（合計行は「資産 計」）
BS_TOP_HEADINGS = {"資産": "資産の部", "負債": "負債の部", "資本": "資本の部", "純資産": "純資産の部"}


class ConvertError(Exception):
    """変換できないとき。メッセージには件数・月・行の種類だけを入れ、科目名・取引先名・金額は入れない。"""


@dataclass
class Stats:
    accounts: int = 0
    tag_rows: int = 0
    filled_unselected: int = 0      # 内訳の合計が科目合計と違うため、差額を「未選択」の行として補った科目の数
    missing_cells: int = 0          # API の応答に行がなく、空欄にしたセルの数
    tag_mismatch: int = 0           # 内訳（未選択を含む）の合計が科目合計と合わない科目×列の数（受信トレイでも差として示される）
    unchecked: int = 0              # PL：月や期間累計が欠けていて、各月の合計と期間累計を照合できなかった行の数
    notes: list = field(default_factory=list)


def month_list(start_date: str, end_date: str) -> list[str]:
    """会計年度の開始日・終了日（yyyy-mm-dd）から YYYY-MM の一覧。"""
    import datetime
    try:
        a, b = datetime.date.fromisoformat(start_date), datetime.date.fromisoformat(end_date)
    except (TypeError, ValueError):
        raise ConvertError("会計年度の日付の形が想定と違います")
    if a > b:
        raise ConvertError("会計年度の開始日が終了日より後です")
    y, m = int(start_date[:4]), int(start_date[5:7])
    ey, em = int(end_date[:4]), int(end_date[5:7])
    out = []
    while (y, m) <= (ey, em):
        out.append(f"{y:04d}-{m:02d}")
        m += 1
        if m == 13:
            y, m = y + 1, 1
        if len(out) > 24:
            raise ConvertError("会計年度の月数が24か月を超えています")
    return out


def title_period(months: list[str]) -> str:
    a, b = months[0], months[-1]
    return f"{a[:4]}年{a[5:7]}月～{b[:4]}年{b[5:7]}月"


def _write(rows: list[list[str]]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf, quoting=csv.QUOTE_ALL, lineterminator="\n")
    w.writerows(rows)
    return buf.getvalue()


def _num(v):
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, int):
        # API の金額は円の整数。それ以外（小数・文字列）は変換しない
        raise ConvertError("金額が円の整数ではない値があります")
    return v


def _cell(v) -> str:
    return "" if v is None else str(v)


def _balances(resp: dict, key: str) -> list[dict]:
    body = resp.get(key)
    if not isinstance(body, dict) or not isinstance(body.get("balances"), list):
        raise ConvertError("応答の形が想定と違います（balances がありません）")
    return body["balances"]


def _row_key(b: dict):
    if b.get("account_item_id") is not None:
        return ("account", b["account_item_id"])
    name = b.get("account_category_name")
    if not name:
        raise ConvertError("科目でもカテゴリーでもない行があります")
    return ("category", name)


def _tag_key(t: dict):
    tid = t.get("id")
    name = t.get("name")
    if tid in (None, 0) or not name:
        return ("unselected", None)
    return ("tag", tid)


class _Tree:
    """応答の balances から、手作業 CSV と同じ並び（見出し → 科目 → 合計行）を作る。"""

    def __init__(self, balances_list: list[list[dict]], dim_key: str):
        self.order: list = []                # 行のキー（初めて出た順）
        self.info: dict = {}                 # キー → {name, parent, kind}
        self.children: dict = {}             # 親カテゴリー名 → 子のキー
        self.tags: dict = {}                 # 科目のキー → タグのキーの並び
        self.tag_names: dict = {}
        for balances in balances_list:
            for b in balances:
                k = _row_key(b)
                if k in self.info and k[0] == "category" and self.info[k]["parent"] != b.get("parent_account_category_name"):
                    raise ConvertError("同じ名前のカテゴリーが別の場所にあります")
                if k not in self.info:
                    if k[0] == "account":
                        name, parent = b.get("account_item_name") or "", b.get("account_category_name")
                    else:
                        name, parent = b["account_category_name"], b.get("parent_account_category_name")
                    if k[0] == "account" and not name:
                        raise ConvertError("科目名のない科目行があります")
                    self.info[k] = {"name": name, "parent": parent, "kind": k[0], "total_line": bool(b.get("total_line"))}
                    self.order.append(k)
                    self.children.setdefault(parent, []).append(k)
                if k[0] == "account":
                    lst = self.tags.setdefault(k, [])
                    for t in b.get(dim_key) or []:
                        tk = _tag_key(t)
                        if tk not in lst:
                            lst.append(tk)
                        if tk[0] == "tag":
                            self.tag_names.setdefault(tk, t.get("name"))
        self.category_names = {k[1] for k in self.order if k[0] == "category"}

    def roots(self):
        # 親がない、または親が応答にない行
        return [k for k in self.order if self.info[k]["parent"] is None or self.info[k]["parent"] not in self.category_names]

    def walk(self):
        """(種類, キー) を出力順に返す。種類は heading / account / total / single。"""
        out = []
        done = set()

        def visit(k):
            if k in done:
                return
            done.add(k)
            if k[0] == "account":
                out.append(("account", k))
                return
            kids = [c for c in self.children.get(k[1], []) if c != k]
            # 子がある、または合計行（total_line）のカテゴリーは「見出し → 子 → 〇〇 計」。
            # 子も total_line もないカテゴリー（差引損益計算・営業損益などの計算行）は1行だけ
            if kids or self.info[k]["total_line"]:
                out.append(("heading", k))
                for c in kids:
                    visit(c)
                out.append(("total", k))
            else:
                out.append(("single", k))

        self._out_count = None
        # 親カテゴリーが応答にない科目は、その親の名前の見出しの下に置く（合計行は作らない）
        orphan_parents = []
        for k in self.roots():
            p = self.info[k]["parent"]
            if p is not None and p not in self.category_names:
                if p not in orphan_parents:
                    orphan_parents.append(p)
        for k in self.roots():
            p = self.info[k]["parent"]
            if p is not None and p not in self.category_names:
                if p in orphan_parents:
                    out.append(("orphan-heading", p))
                    for c in self.children.get(p, []):
                        visit(c)
                    orphan_parents.remove(p)
            else:
                visit(k)
        if len(done) != len(self.order):
            raise ConvertError("カテゴリーの親子関係が循環しているか、たどれない行があります")
        return out


def _index(balances: list[dict], dim_key: str):
    rows, tags = {}, {}
    for b in balances:
        k = _row_key(b)
        if k in rows:
            raise ConvertError("同じ科目（またはカテゴリー）の行が1つの応答に2つあります")
        rows[k] = b
        if k[0] == "account":
            for t in b.get(dim_key) or []:
                tk = _tag_key(t)
                if (k, tk) in tags:
                    raise ConvertError("同じ科目に同じタグの行が2つあります")
                tags[(k, tk)] = t
    return rows, tags


def _tag_rows_for(tree, k, dim_key, columns, stats, bs_opening=None):
    """科目 k のタグ別の行。columns は [(列の値を取り出す関数)]。

    未選択：API が id なし（または 0）・名前なしの内訳を返したら「未選択」の行にする。
    返さず、内訳の合計が科目合計と違う月があるときは、差額（科目合計 − 内訳の合計）を「未選択」の行として補う。
    freee の画面の「未選択」もタグの付いていない分（＝科目合計と内訳の差）なので、意味は同じ。補った科目の数は記録する。
    内訳の配列が空でも同じ（科目合計がすべて0なら行を作らない）。
    """
    keys = list(tree.tags.get(k, []))   # 内訳が1つもない科目も、科目合計が0でなければ全額が「未選択」
    values = {tk: [col(("tag", k, tk)) for col in columns] for tk in keys}
    totals = [col(("account", k, None)) for col in columns]
    has_unselected = ("unselected", None) in keys
    if has_unselected:
        # 未選択が一部の月にしかない：ない月は、科目合計 − ほかの内訳 で補う（列ごと）
        u = values[("unselected", None)]
        others = [tk for tk in keys if tk[0] == "tag"]
        for i, tot in enumerate(totals):
            if u[i] is None and tot is not None and all(values[tk][i] is not None for tk in others):
                u[i] = tot - sum(values[tk][i] for tk in others)
    if not has_unselected:
        diff = []
        for i, tot in enumerate(totals):
            parts = [values[tk][i] for tk in keys]
            if tot is None or any(p is None for p in parts):
                diff.append(None)
            else:
                diff.append(tot - sum(parts))
        if any(d not in (None, 0) for d in diff):
            keys = [("unselected", None)] + keys
            values[("unselected", None)] = diff   # 科目合計か内訳が欠けている月は空欄（0円とは扱わない）
            stats.filled_unselected += 1
    # 列ごとに、内訳（未選択を含む）の合計と科目合計を照合する。合わない列は数えて結果に出す（数字は直さない）
    for i, tot in enumerate(totals):
        parts = [values[tk][i] for tk in keys]
        if keys and tot is not None and all(p is not None for p in parts) and sum(parts) != tot:
            stats.tag_mismatch += 1
    # 未選択を先頭に（手作業 CSV と同じ）
    keys.sort(key=lambda tk: 0 if tk[0] == "unselected" else 1)
    out = []
    for tk in keys:
        name = UNSELECTED if tk[0] == "unselected" else tree.tag_names.get(tk) or ""
        out.append((name, values[tk]))
    return out


def monthly_bs(company_name: str, dimension: str, months: list[str], cumulative: dict[str, dict]) -> tuple[str, Stats]:
    """月次推移の BS。

    cumulative[YYYY-MM] は trial_bs（start_month=期首の月、end_month=その月）の応答。
    各月の値は closing_balance（その月末の残高）。期首は最初の月の応答の opening_balance。
    累計の期間で取るのは、opening_balance が「期首」か「指定期間の初め」かに左右されずに月末残高を得るため。
    """
    dim_key, dim_label, _ = DIMENSIONS[dimension]
    missing = [m for m in months if m not in cumulative]
    if missing:
        raise ConvertError(f"BSの応答が{len(missing)}か月分ありません")
    bal = {m: _balances(cumulative[m], "trial_bs") for m in months}
    for m in months:
        if cumulative[m].get("up_to_date") is False:
            raise ConvertError(f"{m} のBSは freee 側で集計中です（up_to_date=false）。時間をおいてやり直してください")
    tree = _Tree([bal[m] for m in months], dim_key)
    idx = {m: _index(bal[m], dim_key) for m in months}
    stats = Stats()

    def getter(m, field_name):
        def col(spec):
            kind, k, tk = spec
            rows, tags = idx[m]
            if kind == "account":
                b = rows.get(k)
            else:
                b = tags.get((k, tk))
            if b is None:
                return None
            return _num(b.get(field_name))
        return col

    first = months[0]
    columns = [getter(first, "opening_balance")] + [getter(m, "closing_balance") for m in months]
    out = [[f"月次推移：貸借対照表_{company_name}（期間：{title_period(months)}、表示単位：円）"],
           ["勘定科目コード", "", dim_label, "期首", *months]]
    for kind, k in tree.walk():
        if kind == "orphan-heading":
            out.append(["", k, "", *[""] * (len(months) + 1)])
            continue
        name = tree.info[k]["name"]
        if kind == "heading":
            label = BS_TOP_HEADINGS.get(name, name) if tree.info[k]["parent"] is None else name
            out.append(["", label, "", *[""] * (len(months) + 1)])
            continue
        vals = [col(("account", k, None)) for col in columns]
        stats.missing_cells += sum(v is None for v in vals)
        if kind == "total":
            out.append(["", f"{name} 計", "", *map(_cell, vals)])
        elif kind == "single":
            out.append(["", name, "", *map(_cell, vals)])
        else:
            stats.accounts += 1
            out.append(["", name, "", *map(_cell, vals)])
            for tag_name, tv in _tag_rows_for(tree, k, dim_key, columns, stats):
                stats.tag_rows += 1
                out.append(["", name, tag_name, *map(_cell, tv)])
    return _write(out), stats


def monthly_pl(company_name: str, dimension: str, months: list[str], single: dict[str, dict], whole: dict) -> tuple[str, Stats]:
    """月次推移の PL。

    single[YYYY-MM] は trial_pl（start_month=end_month=その月）の応答。各月の値は closing_balance（その月の金額）。
    whole は trial_pl（期首の月〜期末の月）の応答。期間累計はその closing_balance（自分で足した値ではない）。
    科目・タグの行で、各月の合計と期間累計が合わないときは変換を止める（期間の指定の解釈が想定と違う可能性があるため）。
    """
    dim_key, dim_label, _ = DIMENSIONS[dimension]
    missing = [m for m in months if m not in single]
    if missing:
        raise ConvertError(f"PLの応答が{len(missing)}か月分ありません")
    bal = {m: _balances(single[m], "trial_pl") for m in months}
    whole_bal = _balances(whole, "trial_pl")
    for r in [*(single[m] for m in months), whole]:
        if r.get("up_to_date") is False:
            raise ConvertError("PLが freee 側で集計中です（up_to_date=false）。時間をおいてやり直してください")
    tree = _Tree([whole_bal] + [bal[m] for m in months], dim_key)
    idx = {m: _index(bal[m], dim_key) for m in months}
    idx["whole"] = _index(whole_bal, dim_key)
    stats = Stats()

    def getter(m):
        def col(spec):
            kind, k, tk = spec
            rows, tags = idx[m]
            b = rows.get(k) if kind == "account" else tags.get((k, tk))
            return None if b is None else _num(b.get("closing_balance"))
        return col

    columns = [getter(m) for m in months] + [getter("whole")]
    out = [[f"月次推移：損益計算書_{company_name}（期間：{title_period(months)}、表示単位：円）"],
           ["勘定科目コード", "", dim_label, *months, "期間累計"]]
    mismatch = 0

    def check(vals):
        nonlocal mismatch
        mv, tot = vals[:-1], vals[-1]
        if tot is None or any(v is None for v in mv):
            stats.unchecked += 1
        elif sum(mv) != tot:
            mismatch += 1

    for kind, k in tree.walk():
        if kind == "orphan-heading":
            out.append(["", k, "", *[""] * (len(months) + 1)])
            continue
        name = tree.info[k]["name"]
        if kind == "heading":
            out.append(["", name, "", *[""] * (len(months) + 1)])
            continue
        vals = [col(("account", k, None)) for col in columns]
        stats.missing_cells += sum(v is None for v in vals)
        check(vals)   # 合計行・計算の行も、各月の合計と期間累計を照合する
        if kind == "total":
            out.append(["", f"{name} 計", "", *map(_cell, vals)])
        elif kind == "single":
            out.append(["", name, "", *map(_cell, vals)])
        else:
            stats.accounts += 1
            out.append(["", name, "", *map(_cell, vals)])
            for tag_name, tv in _tag_rows_for(tree, k, dim_key, columns, stats):
                stats.tag_rows += 1
                check(tv)
                out.append(["", name, tag_name, *map(_cell, tv)])
    if mismatch:
        raise ConvertError(f"PLの各月の合計と期間累計が合わない行が{mismatch}行あります。変換を止めました")
    return _write(out), stats


# ---------- 仕訳帳 ----------
# 受信トレイ（v4.3 の TYPES.current）が仕訳帳として読む見出しの別名。必須の5項目がそろわなければ止める
JOURNAL_REQUIRED = {
    "取引日": ["取引日", "日付", "仕訳日"],
    "借方勘定科目": ["借方勘定科目", "借方科目"],
    "借方金額": ["借方金額"],
    "貸方勘定科目": ["貸方勘定科目", "貸方科目"],
    "貸方金額": ["貸方金額"],
}
COMPANY_COLUMN = "事業所名"


def _compact(s: str) -> str:
    import unicodedata
    return "".join(unicodedata.normalize("NFKC", s or "").split())


def journal_csv(company_name: str, raw: bytes, encoding: str = "utf-8", start: str | None = None, end: str | None = None) -> tuple[str, int]:
    """freee の仕訳帳ファイル（API でダウンロードしたもの）を、手作業で出力したものと同じ列のまま保存用の文字列にする。

    列・並び・金額はダウンロードしたままにし、最後に「事業所名」の列だけを足す（取り違え防止。受信トレイは元の全列を保持する）。
    戻り値は（CSV の文字列、仕訳の行数）。
    """
    try:
        text = raw.decode("utf-8-sig" if encoding == "utf-8" else "cp932")
    except UnicodeDecodeError:
        raise ConvertError("仕訳帳の文字コードが想定と違います")
    rows = list(csv.reader(io.StringIO(text)))
    rows = [r for r in rows if any(c.strip() for c in r)]
    if not rows:
        raise ConvertError("仕訳帳が空です")
    head = [_compact(h) for h in rows[0]]
    lacking = [k for k, aliases in JOURNAL_REQUIRED.items() if not any(_compact(a) in head for a in aliases)]
    if lacking:
        raise ConvertError(f"仕訳帳の見出しに必要な列が{len(lacking)}個ありません（{'・'.join(lacking)}）")
    if COMPANY_COLUMN in head:
        raise ConvertError("仕訳帳にすでに「事業所名」の列があります")
    width = len(rows[0])
    if start and end:
        # 取引日が求めた期間の中にあるかを確かめる（別の期間・別の事業所の取り違えを防ぐ）
        di = next(i for i, h in enumerate(head) if h in [_compact(a) for a in JOURNAL_REQUIRED["取引日"]])
        import re as _re
        outside = 0
        for r in rows[1:]:
            mm = _re.match(r"^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})", (r[di] if di < len(r) else "").strip())
            if not mm:
                raise ConvertError("仕訳帳に、取引日が読めない行があります")
            d = f"{int(mm.group(1)):04d}-{int(mm.group(2)):02d}-{int(mm.group(3)):02d}"
            if not (start <= d <= end):
                outside += 1
        if outside:
            raise ConvertError(f"仕訳帳に、求めた期間の外の取引日の行が{outside}行あります")
    out = [rows[0] + [COMPANY_COLUMN]]
    for r in rows[1:]:
        if len(r) > width:
            raise ConvertError("仕訳帳に、見出しより列の多い行があります")
        r = r + [""] * (width - len(r))
        out.append(r + [company_name])
    buf = io.StringIO()
    csv.writer(buf, lineterminator="\r\n").writerows(out)
    return "﻿" + buf.getvalue(), len(rows) - 1
