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


if __name__ == '__main__':
    main()
