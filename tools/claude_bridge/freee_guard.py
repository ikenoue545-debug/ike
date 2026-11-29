#!/usr/bin/env python3
"""Claude Code の PreToolUse フック：freee への呼び出しを「許可した事業所だけ・読み取り＋人が承認した1件の登録だけ」に絞る。

Claude Code が道具を使う直前に、道具の名前と入力を標準入力（JSON）で受け取る。
許可しない呼び出しは終了コード 2 で止める（Claude Code は止めた理由を Claude に返し、呼び出しは行われない）。

許可するもの（freee 公式の MCP サーバー freee-mcp の道具）:
- freee_api_get：service は accounting だけ。path は /api/1/ で始まる英数字と / _ - だけ。query.company_id が許可リストに入っていること
- freee_api_list_paths / freee_list_companies / freee_get_current_company / freee_auth_status / freee_current_user / freee_server_info：読み取りだけ
- freee_api_post：「登録」のときだけ。人が承認した1件（FREEE_GUARD_WRITE）と path・body が完全に同じものを、1回だけ
それ以外（PUT・PATCH・DELETE・一括書き込み・ファイルの送信・事業所の切り替え・認証の消去、組み込みの道具、ほかの MCP）はすべて止める。

環境変数:
  FREEE_GUARD_SERVER     Claude Code に登録した freee の MCP サーバーの名前（例: freee）
  FREEE_GUARD_COMPANIES  許可する事業所 ID（カンマ区切り）
  FREEE_GUARD_WRITE      （登録のときだけ）承認した {"path": ..., "body": ...} の JSON
  FREEE_GUARD_ONCE       （登録のときだけ）1回送ったら作る印のファイル。印があれば2回目は止める
"""
from __future__ import annotations

import json
import os
import re
import sys

READ_ONLY = {'freee_api_list_paths', 'freee_list_companies', 'freee_get_current_company', 'freee_auth_status',
             'freee_current_user', 'freee_server_info'}
PATH = re.compile(r'^/api/1/[A-Za-z0-9_/-]{1,120}$')
NO_WRITE = 'freee への書き込み・設定の変更はできません（{}）。登録や修正が必要なら、登録案として答えに書いてください'


def canon(v) -> str:
    return json.dumps(v, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def _company(v, companies):
    try:
        return int(v) in companies
    except (TypeError, ValueError):
        return False


def check_write(inp: dict, companies: set, write: dict, once: str | None) -> str | None:
    if inp.get('service', 'accounting') != 'accounting' or inp.get('path') != write.get('path') or inp.get('query'):
        return f'承認した登録（{write.get("path")}）と送り先が違うため止めました'
    body = inp.get('body')
    if isinstance(body, str):
        try:
            body = json.loads(body)
        except ValueError:
            return '登録の中身を読めないため止めました'
    if canon(body) != canon(write.get('body')):
        return '承認した登録案と中身が違うため止めました。承認した JSON をそのまま送ってください'
    if not isinstance(body, dict) or not _company(body.get('company_id'), companies):
        return '許可していない事業所への登録は止めました'
    if once:
        try:
            with open(once, 'x', encoding='utf-8') as f:   # 1回だけ（2回目は印があるので止まる）
                f.write('sent')
        except FileExistsError:
            return 'この登録案はもう送りました。2回目は送りません'
    return None


def decide(event: dict, server: str, companies: set, write: dict | None = None, once: str | None = None) -> str | None:
    """止める理由を返す。許可するときは None。"""
    name = str(event.get('tool_name') or '')
    prefix = f'mcp__{server}__'
    if not server or not name.startswith(prefix):
        return f'この作業では freee の道具以外は使えません（{name}）'
    tool = name[len(prefix):]
    if tool in READ_ONLY:
        return None
    inp = event.get('tool_input') if isinstance(event.get('tool_input'), dict) else {}
    if tool == 'freee_api_post' and write:
        return check_write(inp, companies, write, once)
    if tool != 'freee_api_get':
        return NO_WRITE.format(tool)
    if inp.get('service', 'accounting') != 'accounting':
        return '読めるのは freee 会計（service: accounting）だけです'
    path = inp.get('path')
    if not isinstance(path, str) or not PATH.match(path) or '..' in path:
        return 'path は /api/1/ で始まる freee 会計の API だけにしてください'
    query = inp.get('query') if isinstance(inp.get('query'), dict) else {}
    if not _company(query.get('company_id'), companies):
        return f'query に許可した事業所 ID（{sorted(companies)}）を company_id として必ず入れてください。ほかの事業所は読めません'
    return None


def main() -> int:
    server = os.environ.get('FREEE_GUARD_SERVER', '')
    companies = {int(x) for x in re.findall(r'\d+', os.environ.get('FREEE_GUARD_COMPANIES', ''))}
    write = None
    if os.environ.get('FREEE_GUARD_WRITE'):
        try:
            write = json.loads(os.environ['FREEE_GUARD_WRITE'])
        except ValueError:
            print('承認した登録案を読めないため止めました', file=sys.stderr)
            return 2
    try:
        event = json.loads(sys.stdin.read() or '{}')
    except ValueError:
        print('道具の呼び出しを確かめられないため止めました', file=sys.stderr)
        return 2
    reason = decide(event if isinstance(event, dict) else {}, server, companies, write, os.environ.get('FREEE_GUARD_ONCE'))
    if reason:
        print(reason, file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
