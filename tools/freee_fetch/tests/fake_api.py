"""テスト用：手作業 CSV の見本（tests/fixtures/freee）から、freee API の応答の形を真似た架空の JSON を作る。

実際の関与先のデータは使わない。見本の事業所（やまだデザイン事務所（架空））の数字だけを使う。
API の応答の形は、freee の公開 OpenAPI スキーマ（trialBsResponse・trialPlResponse）に合わせる：
  - 科目の行：account_item_id・account_item_name・account_category_name（属するカテゴリー）・opening_balance・closing_balance・内訳の配列
  - カテゴリーの合計行：account_category_name・total_line=true・parent_account_category_name
  - 計算の行（差引損益計算など）：account_category_name だけ（total_line なし）
"""
import csv
import io
import pathlib

FIXTURES = pathlib.Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "freee"
CALC_ROWS = {"売上総利益", "営業損益", "差引損益計算"}
TOP = {"資産の部": "資産", "負債の部": "負債", "資本の部": "資本"}
DIM_KEY = {"partner": "partners", "item": "items", "section": "sections"}


def read_fixture(name):
    rows = list(csv.reader(io.StringIO((FIXTURES / name).read_text(encoding="utf-8"))))
    return rows


def parse(name):
    """見本の CSV を（タイトル、見出し、行の一覧）にする。行は dict（kind・name・category・parent・values・tags）。"""
    rows = read_fixture(name)
    title, head, body = rows[0][0], rows[1], rows[2:]
    tagged = head[2] in ("取引先", "品目", "部門")
    vstart = 3 if tagged else 2
    stack, items, last_account = [], [], None
    for r in body:
        code, nm, tag = r[0], r[1], (r[2] if tagged else "")
        vals = r[vstart:]
        empty = all(v == "" for v in vals)
        if empty and not tag:
            cat = TOP.get(nm, nm)
            items.append({"kind": "category", "name": cat, "parent": stack[-1] if stack else None, "values": None, "children": 0})
            stack.append(cat)
            continue
        if nm.endswith(" 計") and not tag:
            cat = nm[:-2]
            assert stack and stack[-1] == cat, (nm, stack)
            stack.pop()
            for it in items:
                if it["kind"] == "category" and it["name"] == cat and it["values"] is None:
                    it["values"] = [int(v) for v in vals]
            continue
        if nm in CALC_ROWS and not tag:
            items.append({"kind": "calc", "name": nm, "parent": stack[-1] if stack else None, "values": [int(v) for v in vals]})
            continue
        if tag:
            last_account["tags"].append((tag, [int(v) for v in vals]))
            continue
        last_account = {"kind": "account", "name": nm, "code": code, "category": stack[-1] if stack else None, "values": [int(v) for v in vals], "tags": []}
        items.append(last_account)
    return title, head, items


def _tag_entries(tags, col, dim, omit_unselected, ids):
    out = []
    for name, vals in tags:
        if name == "未選択":
            if omit_unselected:
                continue
            out.append({"id": 0, "name": None, "value": vals[col]})
        else:
            out.append({"id": ids.setdefault(name, 1000 + len(ids)), "name": name, "value": vals[col]})
    return out


def _balances(items, col_open, col_close, dim, omit_unselected):
    """col_open／col_close は値の列番号（None なら項目を入れない）。"""
    ids, acc_ids, out = {}, {}, []
    for it in items:
        if it["kind"] == "account":
            b = {"account_item_id": acc_ids.setdefault(it["name"], 100 + len(acc_ids)), "account_item_name": it["name"],
                 "account_category_name": it["category"], "hierarchy_level": 3,
                 "opening_balance": it["values"][col_open] if col_open is not None else 0,
                 "debit_amount": 0, "credit_amount": 0, "closing_balance": it["values"][col_close], "composition_ratio": 0.0}
            if dim:
                b[DIM_KEY[dim]] = [{"id": t["id"], "name": t["name"],
                                    "opening_balance": 0 if col_open is None else next(v for n, v in it["tags"] if (n == "未選択" and t["name"] is None) or n == t["name"])[col_open],
                                    "debit_amount": 0, "credit_amount": 0, "closing_balance": t["value"], "composition_ratio": 0.0}
                                   for t in _tag_entries(it["tags"], col_close, dim, omit_unselected, ids)]
            out.append(b)
        elif it["kind"] == "category":
            if it["values"] is None:
                continue   # 合計行のない見出しだけのカテゴリー（見本にはない）
            b = {"account_category_name": it["name"], "total_line": True, "hierarchy_level": 2,
                 "opening_balance": it["values"][col_open] if col_open is not None else 0,
                 "debit_amount": 0, "credit_amount": 0, "closing_balance": it["values"][col_close], "composition_ratio": 0.0}
            if it["parent"]:
                b["parent_account_category_name"] = it["parent"]
            out.append(b)
        else:
            b = {"account_category_name": it["name"], "hierarchy_level": 1,
                 "opening_balance": it["values"][col_open] if col_open is not None else 0,
                 "debit_amount": 0, "credit_amount": 0, "closing_balance": it["values"][col_close], "composition_ratio": 0.0}
            if it["parent"]:
                b["parent_account_category_name"] = it["parent"]
            out.append(b)
    # API はカテゴリーの合計行を子の後に置く想定。見本の順（見出しの位置）とは違う順で返しても、変換が同じ並びを作ることを確かめる
    return out


def _reorder_categories_last(balances):
    cats = [b for b in balances if "account_item_id" not in b and b.get("total_line")]
    rest = [b for b in balances if not ("account_item_id" not in b and b.get("total_line"))]
    return rest + cats


def bs_responses(fixture, dim, months, omit_unselected=False, categories_last=False):
    """trial_bs（start_month=期首の月、end_month=各月）の応答。値の列：0=期首、1..=各月。"""
    _, _, items = parse(fixture)
    out = {}
    for i, m in enumerate(months):
        bal = _balances(items, 0, i + 1, dim, omit_unselected)
        if categories_last:
            bal = _reorder_categories_last(bal)
        body = {"company_id": 1, "fiscal_year": int(months[0][:4]), "start_month": int(months[0][5:]), "end_month": int(m[5:]),
                "created_at": "2026-11-27T00:00:00+09:00", "balances": bal}
        if dim:
            body["breakdown_display_type"] = dim
        out[m] = {"trial_bs": body, "up_to_date": True}
    return out


def pl_responses(fixture, dim, months, omit_unselected=False):
    """trial_pl（単月）の応答と、期首〜期末の応答。値の列：0..=各月、最後=期間累計。"""
    _, _, items = parse(fixture)
    single = {}
    for i, m in enumerate(months):
        body = {"company_id": 1, "fiscal_year": int(months[0][:4]), "start_month": int(m[5:]), "end_month": int(m[5:]),
                "created_at": "2026-11-27T00:00:00+09:00", "balances": _balances(items, None, i, dim, omit_unselected)}
        if dim:
            body["breakdown_display_type"] = dim
        single[m] = {"trial_pl": body, "up_to_date": True}
    wbody = {"company_id": 1, "fiscal_year": int(months[0][:4]), "start_month": int(months[0][5:]), "end_month": int(months[-1][5:]),
             "balances": _balances(items, None, len(months), dim, omit_unselected)}
    if dim:
        wbody["breakdown_display_type"] = dim
    whole = {"trial_pl": wbody, "up_to_date": True}
    return single, whole
