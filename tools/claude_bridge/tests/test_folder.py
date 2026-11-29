"""中継役：Google ドライブ（同期したフォルダ）から証憑を読む部分。登録した1フォルダの外は読まない（架空のファイルだけ）。"""
import base64, http.client, json, os, sys, tempfile, threading, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import bridge  # noqa: E402

EXT = 'chrome-extension://' + 'abcdefghijklmnopabcdefghijklmnop'


class FolderTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp())
        os.environ['APPDATA'] = os.environ['XDG_CONFIG_HOME'] = str(cls.tmp / 'conf')
        cls.root = cls.tmp / '証憑'
        (cls.root / '0001_架空商事' / '2026-11').mkdir(parents=True)
        (cls.root / '0001_架空商事' / '2026-11' / '領収書A.pdf').write_bytes(b'%PDF-1.4 fake A')
        (cls.root / '0001_架空商事' / '2026-11' / '写真.jpg').write_bytes(b'\xff\xd8fake')
        (cls.root / '0001_架空商事' / '2026-11' / 'メモ.txt').write_text('x')
        (cls.root / '0001_架空商事' / '2026-11' / 'desktop.ini').write_text('x')
        (cls.tmp / '外.pdf').write_bytes(b'%PDF secret')
        cls.root = bridge.load_root(str(cls.root))
        cls.httpd, cls.code, _ = bridge.serve(port=0, code='test-code-0123456789abcdef', claude='', root=cls.root)
        cls.port = cls.httpd.server_address[1]
        cls.httpd.RequestHandlerClass = bridge.make_handler(cls.code, None, cls.port, bridge.DEFAULT_ORIGINS, cls.root, 'abcdefghijklmnopabcdefghijklmnop')
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()

    def req(self, method, path, body=None, code=None):
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=30)
        h = {'Host': f'127.0.0.1:{self.port}', 'Origin': EXT, 'X-Bridge-Code': code or self.code}
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            h['Content-Type'] = 'application/json'
        c.request(method, path, data, h)
        r = c.getresponse()
        return r.status, json.loads(r.read() or b'{}')

    def test_root_is_remembered(self):
        self.assertEqual(bridge.load_root(), self.root)

    def test_list(self):
        s, j = self.req('GET', '/v1/folder')
        self.assertEqual((s, j['dirs']), (200, ['0001_架空商事']))
        from urllib.parse import quote
        s, j = self.req('GET', '/v1/folder?path=' + quote('0001_架空商事/2026-11'))
        self.assertEqual(s, 200)
        self.assertEqual(sorted(f['name'] for f in j['files']), ['写真.jpg', '領収書A.pdf'])   # .txt・desktop.ini は出さない

    def test_read(self):
        s, j = self.req('POST', '/v1/folder/files', {'path': '0001_架空商事/2026-11', 'names': ['領収書A.pdf']})
        self.assertEqual(s, 200)
        self.assertEqual(base64.b64decode(j['files'][0]['data']), b'%PDF-1.4 fake A')
        self.assertEqual(j['files'][0]['ext'], 'pdf')

    def test_outside_is_refused(self):
        from urllib.parse import quote
        for p in ['..', '../', '0001_架空商事/../..', 'C:/Windows', '/etc', '0001_架空商事/2026-11/../../..']:
            self.assertEqual(self.req('GET', '/v1/folder?path=' + quote(p))[0], 400, p)
        for body in [{'path': '..', 'names': ['外.pdf']}, {'path': '', 'names': ['../外.pdf']}, {'path': '0001_架空商事/2026-11', 'names': ['メモ.txt']},
                     {'path': '0001_架空商事/2026-11', 'names': ['..\\..\\外.pdf']}, {'path': '0001_架空商事/2026-11', 'names': []}]:
            self.assertEqual(self.req('POST', '/v1/folder/files', body)[0], 400, body)

    def test_code_required(self):
        self.assertEqual(self.req('GET', '/v1/folder', code='wrong')[0], 401)

    def test_link_is_refused(self):
        link = self.root / 'リンク'
        try:
            os.symlink(self.tmp, link, target_is_directory=True)
        except (OSError, NotImplementedError):
            self.skipTest('この環境ではシンボリックリンクを作れない')
        try:
            self.assertEqual(self.req('GET', '/v1/folder?path=' + __import__('urllib.parse').parse.quote('リンク'))[0], 400)
            s, j = self.req('GET', '/v1/folder')
            self.assertNotIn('リンク', j['dirs'])
        finally:
            link.unlink()


class ExtensionIdTest(unittest.TestCase):
    def test_only_registered_extension(self):
        good, bad = 'a' * 32, 'b' * 32
        H = bridge.make_handler('code-0123456789abcdefghij', None, 1, bridge.DEFAULT_ORIGINS, None, good)
        # allowed は make_handler の中の関数なので、Handler の _origin_ok を通して確かめる
        class Fake:
            def __init__(self, o):
                self.headers = {'Origin': o}
        ok = lambda o: H._origin_ok(Fake(o))
        self.assertTrue(ok('chrome-extension://' + good))
        self.assertFalse(ok('chrome-extension://' + bad))
        H0 = bridge.make_handler('code-0123456789abcdefghij', None, 1, bridge.DEFAULT_ORIGINS, None, None)
        self.assertFalse(H0._origin_ok(Fake('chrome-extension://' + good)), 'ID 未登録なら拡張機能からは断る')
        self.assertTrue(ok('null'))
        self.assertTrue(ok(None))

    def test_bad_id_is_refused(self):
        with self.assertRaises(ValueError):
            bridge.load_extension_id('not-an-id')


if __name__ == '__main__':
    unittest.main()
