"""Claude で記帳（freee）の守り：読み取りだけ・許可した事業所だけ・承認した1件だけを1回だけ。偽の claude コマンドで確かめる（架空データだけ）。"""
import http.client, json, os, sys, tempfile, threading, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import bridge  # noqa: E402
import freee_agent  # noqa: E402
import freee_guard  # noqa: E402

FAKE = str(HERE / 'fake_claude.py')
CID = 999001
APP = 'http://127.0.0.1:3000'


class GuardTest(unittest.TestCase):
    def d(self, tool, inp, write=None, once=None):
        return freee_guard.decide({'tool_name': 'mcp__freee__' + tool, 'tool_input': inp}, 'freee', {CID}, write, once)

    def test_read(self):
        self.assertIsNone(self.d('freee_api_get', {'service': 'accounting', 'path': '/api/1/deals', 'query': {'company_id': CID}}))
        self.assertIsNone(self.d('freee_api_get', {'path': '/api/1/account_items', 'query': {'company_id': str(CID)}}))
        self.assertIsNone(self.d('freee_list_companies', {}))

    def test_read_refused(self):
        for inp in ({'path': '/api/1/deals', 'query': {'company_id': 1}}, {'path': '/api/1/deals'}, {'path': '/api/1/deals', 'query': {}},
                    {'service': 'hr', 'path': '/api/v1/employees', 'query': {'company_id': CID}}, {'path': '/api/1/../x', 'query': {'company_id': CID}},
                    {'path': 'https://evil.example/api/1/deals', 'query': {'company_id': CID}}, {'path': '/api/1/deals?company_id=1', 'query': {'company_id': CID}}):
            self.assertIsNotNone(self.d('freee_api_get', inp), inp)

    def test_write_refused_without_approval(self):
        for t in ('freee_api_post', 'freee_api_put', 'freee_api_patch', 'freee_api_delete', 'freee_api_bulk_write', 'freee_file_upload',
                  'freee_set_current_company', 'freee_clear_auth'):
            self.assertIsNotNone(self.d(t, {'path': '/api/1/deals', 'body': {'company_id': CID}}), t)
        self.assertIsNotNone(freee_guard.decide({'tool_name': 'Bash', 'tool_input': {}}, 'freee', {CID}))
        self.assertIsNotNone(freee_guard.decide({'tool_name': 'mcp__other__freee_api_get', 'tool_input': {}}, 'freee', {CID}))

    def test_write_exact_once(self):
        body = {'company_id': CID, 'issue_date': '2026-11-30', 'adjustment': False,
                'details': [{'entry_side': 'debit', 'account_item_id': 1, 'tax_code': 2, 'amount': 100}]}
        write = {'path': '/api/1/manual_journals', 'body': body}
        once = os.path.join(tempfile.mkdtemp(), 'sent')
        post = lambda b, path='/api/1/manual_journals', **k: self.d('freee_api_post', dict({'service': 'accounting', 'path': path, 'body': b}, **k), write, once)
        self.assertIsNotNone(post(dict(body, issue_date='2026-12-01')))
        self.assertIsNotNone(post(dict(body, extra=1)))
        self.assertIsNotNone(post(body, path='/api/1/deals'))
        self.assertIsNotNone(post(body, query={'company_id': 1}))
        self.assertIsNotNone(self.d('freee_api_put', {'path': '/api/1/manual_journals/1', 'body': body}, write, once))
        self.assertIsNone(post(json.loads(json.dumps(body))))           # 項目の順番が違っても同じ中身なら通す
        self.assertIsNotNone(post(body))                                 # 2回目は止める
        other = dict(body, company_id=1)
        self.assertIsNotNone(freee_guard.decide({'tool_name': 'mcp__freee__freee_api_post', 'tool_input': {'path': '/api/1/manual_journals', 'body': other}},
                                                'freee', {CID}, {'path': '/api/1/manual_journals', 'body': other}, None))


class FreeeBridgeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        os.environ['XDG_CONFIG_HOME'] = cls.tmp
        os.environ['APPDATA'] = cls.tmp
        os.environ['FAKE_CLAUDE_LOG'] = str(Path(cls.tmp) / 'log.json')
        os.environ['ANTHROPIC_API_KEY'] = 'sk-should-not-be-passed'
        launcher = Path(cls.tmp) / 'claude'
        launcher.write_text('#!/bin/sh\nexec %s %s "$@"\n' % (sys.executable, FAKE))
        launcher.chmod(0o755)
        cls.httpd, cls.code, cls.ex = bridge.serve(port=0, code='test-code-0123456789abcdef', claude=str(launcher), companies=[CID])
        cls.port = cls.httpd.server_address[1]
        cls.httpd.RequestHandlerClass = bridge.make_handler(cls.code, cls.ex, cls.port, bridge.DEFAULT_ORIGINS + bridge.APP_ORIGINS, None, None, cls.httpd.agent)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()

    def setUp(self):
        os.environ.pop('FAKE_CLAUDE_MODE', None)

    def req(self, method, path, body=None, origin=APP):
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=60)
        h = {'Host': f'127.0.0.1:{self.port}', 'Origin': origin, 'X-Bridge-Code': self.code}
        data = json.dumps(body).encode() if body is not None else None
        if data is not None:
            h['Content-Type'] = 'application/json'
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        return r.status, dict(r.getheaders()), json.loads(r.read() or b'null')

    def log(self):
        return json.loads(Path(os.environ['FAKE_CLAUDE_LOG']).read_text(encoding='utf-8'))

    def ask(self):
        s, _, b = self.req('POST', '/v1/freee/ask', {'question': '11月の経費に二重計上がないか見て', 'company_id': CID, 'start': '2026-11-01', 'end': '2026-11-30'})
        self.assertEqual(s, 200, b)
        return b

    def test_status(self):
        s, h, b = self.req('GET', '/v1/status')
        self.assertEqual(s, 200)
        self.assertEqual(h.get('Access-Control-Allow-Origin'), APP)
        models = b['freee'].pop('models')
        self.assertEqual(b['freee'], {'enabled': True, 'companies': [CID], 'model': 'claude-opus-5-5', 'busy': False})
        self.assertEqual([m['id'] for m in models], ['claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5', 'claude-haiku-5-5'])

    def test_ask_is_read_only_and_uses_opus(self):
        b = self.ask()
        self.assertEqual(b['model'], 'claude-opus-5-5')
        self.assertEqual(b['findings'][0]['severity'], 'high')
        good, bad = b['proposals']
        self.assertTrue(good['ready'] and good['balanced'] and good['id'] and len(good['hash']) == 64)
        self.assertEqual(good['body'], {'company_id': CID, 'issue_date': '2026-11-30', 'adjustment': False, 'details': [
            {'entry_side': 'debit', 'account_item_id': 501, 'tax_code': 2, 'amount': 3300},
            {'entry_side': 'credit', 'account_item_id': 502, 'tax_code': 136, 'amount': 3300, 'description': '11/05 二重計上の取消'}]})
        self.assertFalse(bad['ready'] or bad['balanced'])
        self.assertNotIn('id', bad)
        lg = self.log()
        a = lg['args']
        self.assertEqual(a[a.index('--model') + 1], 'claude-opus-5-5')
        self.assertEqual(a[a.index('--tools') + 1], '')
        self.assertEqual(a[a.index('--permission-mode') + 1], 'dontAsk')
        self.assertNotIn('freee_api_post', a[a.index('--allowedTools') + 1])
        self.assertIn('mcp__freee__freee_api_post', a[a.index('--disallowedTools') + 1])
        self.assertFalse(lg['api_key'])
        self.assertEqual(lg['cwd_files'], [])
        codes = [c for c, _ in lg['trace']]
        self.assertEqual(codes, [0, 2, 2, 2])   # 許可した事業所の読み取りだけ通り、ほかの事業所・書き込み・人事労務は止まる

    def test_register_once(self):
        p = self.ask()['proposals'][0]
        s, _, b = self.req('POST', '/v1/freee/register', {'id': p['id'], 'hash': '0' * 64})
        self.assertEqual(s, 400)
        s, _, b = self.req('POST', '/v1/freee/register', {'id': p['id'], 'hash': p['hash'], 'approver': '税理士 佐藤（架空）'})
        self.assertEqual(s, 200, b)
        self.assertEqual((b['status'], b['manual_journal_id']), ('registered', 777001))
        a = self.log()['args']
        self.assertIn('mcp__freee__freee_api_post', a[a.index('--allowedTools') + 1])
        self.assertNotIn('mcp__freee__freee_api_post', a[a.index('--disallowedTools') + 1])
        s, _, b = self.req('POST', '/v1/freee/register', {'id': p['id'], 'hash': p['hash']})
        self.assertEqual(s, 400)
        self.assertIn('もう送りました', b['reason'])
        self.assertTrue(self.ask()['proposals'][0]['registered'])   # 同じ中身の案は「登録済み」と出る

    def test_register_tampered_is_blocked(self):
        os.environ['FAKE_CLAUDE_MODE'] = 'tamper-only'
        p = self.ask()['proposals'][0]
        p2 = dict(p)
        # 1件目の案を別の中身にして（日付を変えた案を作り直す代わりに）、Claude が中身を変えて送ろうとする場合
        self.httpd.agent.proposals[p['id']]['body'] = dict(p['body'], issue_date='2026-11-29')
        self.httpd.agent.proposals[p['id']]['hash'] = freee_agent.digest(self.httpd.agent.proposals[p['id']]['body'])
        s, _, b = self.req('POST', '/v1/freee/register', {'id': p2['id'], 'hash': self.httpd.agent.proposals[p['id']]['hash']})
        self.assertEqual(s, 200, b)
        self.assertEqual(b['status'], 'not_sent')
        self.assertIn('中身が違う', b['message'])

    def test_register_twice_in_one_run_is_blocked(self):
        os.environ['FAKE_CLAUDE_MODE'] = 'twice'
        p = self.ask()['proposals'][0]
        self.httpd.agent.proposals[p['id']]['body'] = dict(p['body'], issue_date='2026-11-28')
        h = self.httpd.agent.proposals[p['id']]['hash'] = freee_agent.digest(self.httpd.agent.proposals[p['id']]['body'])
        s, _, b = self.req('POST', '/v1/freee/register', {'id': p['id'], 'hash': h})
        self.assertEqual(b['status'], 'registered')
        self.assertEqual([c for c, _ in self.log()['trace']], [0, 2])

    def test_model_choice(self):
        s, _, b = self.req('POST', '/v1/freee/ask', {'question': 'x', 'company_id': CID, 'model': 'claude-sonnet-5-5'})
        self.assertEqual((s, b['model']), (200, 'claude-sonnet-5-5'))
        a = self.log()['args']
        self.assertEqual(a[a.index('--model') + 1], 'claude-sonnet-5-5')
        s, _, b = self.req('POST', '/v1/freee/ask', {'question': 'x', 'company_id': CID, 'model': 'claude-3-opus; rm -rf'})
        self.assertEqual(s, 400)
        p = [x for x in self.req('POST', '/v1/freee/ask', {'question': 'x', 'company_id': CID, 'model': 'claude-haiku-5-5'})[2]['proposals'] if x.get('id')][0]
        self.httpd.agent.proposals[p['id']]['body'] = dict(p['body'], issue_date='2026-11-27')
        h = self.httpd.agent.proposals[p['id']]['hash'] = freee_agent.digest(self.httpd.agent.proposals[p['id']]['body'])
        s, _, b = self.req('POST', '/v1/freee/register', {'id': p['id'], 'hash': h, 'model': 'claude-haiku-5-5'})
        self.assertEqual((s, b['model']), (200, 'claude-haiku-5-5'))
        a = self.log()['args']
        self.assertEqual(a[a.index('--model') + 1], 'claude-haiku-5-5')

    def test_company_not_allowed(self):
        s, _, b = self.req('POST', '/v1/freee/ask', {'question': 'x', 'company_id': 1})
        self.assertEqual(s, 400)
        self.assertIn('許可されていません', b['reason'])

    def test_origin_and_code(self):
        s, _, _ = self.req('GET', '/v1/status', origin='http://evil.example')
        self.assertEqual(s, 403)


if __name__ == '__main__':
    unittest.main()
