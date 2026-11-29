"""録画・デモ用：偽の claude コマンドで中継役を動かす（架空データだけ。本物の Claude と freee は呼ばない）。
   使い方: FAKE_CLAUDE_DELAY=2.5 python tools/claude_bridge/tests/demo_bridge.py   → ペアリングコード demo-pairing-code-0123456789
"""
import os, sys, tempfile
from pathlib import Path
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import bridge
tmp = tempfile.mkdtemp()
os.environ['XDG_CONFIG_HOME'] = tmp
os.environ['APPDATA'] = tmp
if os.name == 'nt':
    launcher = Path(tmp) / 'claude.cmd'
    launcher.write_text('@"%s" "%s" %%*\r\n' % (sys.executable, HERE / 'fake_claude.py'), encoding='utf-8')
else:
    launcher = Path(tmp) / 'claude'
    launcher.write_text('#!/bin/sh\nexec %s %s "$@"\n' % (sys.executable, HERE / 'fake_claude.py'))
    launcher.chmod(0o755)
httpd, code, ex = bridge.serve(port=47615, code='demo-pairing-code-0123456789', claude=str(launcher),
                               origins=bridge.DEFAULT_ORIGINS + bridge.APP_ORIGINS, companies=[999001])
print('ready', flush=True)
httpd.serve_forever()
