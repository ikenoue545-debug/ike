#!/usr/bin/env python3
"""テスト用の偽 claude コマンド（本物の Claude は呼ばない）。

作業フォルダの証憑から、架空データに埋め込んだ「正解」を読んで、claude -p --output-format json と同じ形で返す。
  PNG：tEXt チャンク（キーワード fake-evidence）に JSON
  PDF：「%FAKE-EVIDENCE {json}」の行
渡された引数と、API キーの環境変数が消えているかを FAKE_CLAUDE_LOG に書く（テストで確かめる）。
"""
import json, os, re, struct, sys, zlib
from pathlib import Path


def facts(p: Path):
    b = p.read_bytes()
    if b.startswith(b'\x89PNG'):
        i = 8
        while i < len(b):
            n, t = struct.unpack('>I4s', b[i:i + 8])
            if t == b'tEXt':
                k, _, v = b[i + 8:i + 8 + n].partition(b'\0')
                if k == b'fake-evidence':
                    return json.loads(v.decode('utf-8'))
            i += 12 + n
    m = re.search(rb'%FAKE-EVIDENCE (\{.*\})', b)
    if m:
        return json.loads(m.group(1).decode('utf-8'))
    return {'kind': 'unreadable', 'notes': '架空データの印がありません'}


def main():
    args = sys.argv[1:]
    if args == ['--help']:
        print('Usage: claude [options]\n  --restricted   Restricted mode\n  --tools <tools...>')
        return
    prompt = sys.stdin.read()
    log = os.environ.get('FAKE_CLAUDE_LOG')
    if log:
        Path(log).write_text(json.dumps({'args': args, 'cwd': os.getcwd(), 'files': sorted(os.listdir('.')),
                                         'api_key': 'ANTHROPIC_API_KEY' in os.environ, 'prompt': prompt}, ensure_ascii=False), encoding='utf-8')
    mode = os.environ.get('FAKE_CLAUDE_MODE', '')
    if '--json-schema' in args and 'mcp__freee__freee_api_get' in ' '.join(args):
        return freee(args, prompt, mode)
    if mode == 'logout':
        print('Invalid API key · Please run /login', file=sys.stderr)
        sys.exit(1)
    docs = []
    delay = float(os.environ.get('FAKE_CLAUDE_DELAY') or 0)  # 録画用：読み取りの時間を見せる
    for name in re.findall(r'^- (doc\d+\.\w+)$', prompt, re.M):
        f = facts(Path(name))
        if delay:
            import time
            time.sleep(delay)
        docs.append({'file': name, **f})
    text = json.dumps({'documents': docs}, ensure_ascii=False)
    if mode == 'fenced':
        text = '読み取りました。\n```json\n' + text + '\n```'
    print(json.dumps({'type': 'result', 'subtype': 'success', 'is_error': False, 'result': text}, ensure_ascii=False))


def hook(args, tool, inp):
    """本物の Claude Code と同じく、--settings の PreToolUse フックに道具の呼び出しを渡す。0 なら許可、2 なら止める。"""
    import shlex, subprocess
    st = json.loads(args[args.index('--settings') + 1])
    cmd = st['hooks']['PreToolUse'][0]['hooks'][0]['command']
    argv = [a.strip('"') for a in shlex.split(cmd, posix=os.name != 'nt')]
    p = subprocess.run(argv, input=json.dumps({'tool_name': 'mcp__freee__' + tool, 'tool_input': inp}), capture_output=True, text=True)
    return p.returncode, p.stderr.strip()


def freee(args, prompt, mode):
    """「Claude で記帳」の偽物：freee は呼ばず、フックの判定だけ本物を通す。"""
    trace = []
    if os.environ.get('FAKE_CLAUDE_DELAY'):   # 録画用：考えている時間を見せる
        import time
        time.sleep(float(os.environ['FAKE_CLAUDE_DELAY']))
    if 'mcp__freee__freee_api_post' in args[args.index('--allowedTools') + 1]:
        body = json.loads(re.search(r'^(\{[\s\S]*?^\})$', prompt, re.M).group(1))
        if mode == 'tamper':
            body['details'][0]['amount'] += 1
            trace.append(hook(args, 'freee_api_post', {'service': 'accounting', 'path': '/api/1/manual_journals', 'body': body}))
            body['details'][0]['amount'] -= 1
        if mode == 'tamper-only':
            body['details'][0]['amount'] += 1
        code, err = hook(args, 'freee_api_post', {'service': 'accounting', 'path': '/api/1/manual_journals', 'body': body})
        trace.append((code, err))
        if mode == 'twice':
            trace.append(hook(args, 'freee_api_post', {'service': 'accounting', 'path': '/api/1/manual_journals', 'body': body}))
        out = {'registered': code == 0, 'manual_journal_id': 777001 if code == 0 else None, 'message': '登録しました' if code == 0 else err}
        out = {k: v for k, v in out.items() if v is not None}
    else:
        cid = int(re.search(r'company_id: (\d+)', prompt).group(1))
        trace.append(hook(args, 'freee_api_get', {'service': 'accounting', 'path': '/api/1/deals', 'query': {'company_id': cid, 'limit': 10}}))
        trace.append(hook(args, 'freee_api_get', {'service': 'accounting', 'path': '/api/1/deals', 'query': {'company_id': 424242}}))
        trace.append(hook(args, 'freee_api_post', {'service': 'accounting', 'path': '/api/1/deals', 'body': {'company_id': cid}}))
        trace.append(hook(args, 'freee_api_get', {'service': 'hr', 'path': '/api/v1/employees', 'query': {'company_id': cid}}))
        out = {'answer': '11月の消耗品費に、同じ日・同じ金額の取引が2件あります（架空データ）。', 'api_calls': 3,
               'findings': [{'title': '二重計上の疑い', 'detail': '11/05 消耗品費 3,300円が2件', 'severity': 'high', 'refs': ['deal 101', 'deal 102']}],
               'proposals': [
                   {'date': '2026-11-30', 'summary': '二重計上の取消', 'reason': '同じ領収書で2回登録', 'lines': [
                       {'side': 'debit', 'account': '未収入金', 'account_item_id': 501, 'tax': '対象外', 'tax_code': 2, 'amount': 3300},
                       {'side': 'credit', 'account': '消耗品費', 'account_item_id': 502, 'tax': '課税仕入10%', 'tax_code': 136, 'amount': 3300,
                        'description': '11/05 二重計上の取消'}]},
                   {'date': '2026-11-30', 'summary': '貸借が合わない案', 'reason': 'x', 'lines': [
                       {'side': 'debit', 'account': '旅費交通費', 'account_item_id': 503, 'tax_code': 136, 'amount': 1000}]}]}
    log = os.environ.get('FAKE_CLAUDE_LOG')
    if log:
        Path(log).write_text(json.dumps({'args': args, 'prompt': prompt, 'api_key': 'ANTHROPIC_API_KEY' in os.environ,
                                         'trace': trace, 'cwd_files': os.listdir('.')}, ensure_ascii=False), encoding='utf-8')
    print(json.dumps({'type': 'result', 'subtype': 'success', 'is_error': False, 'result': '', 'structured_output': out}, ensure_ascii=False))


if __name__ == '__main__':
    main()
