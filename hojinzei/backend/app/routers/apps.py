"""会計アプリの統合（設計書 09）：ホームに出すアプリの一覧、1ファイルの HTML アプリの配信、PC で使う道具の ZIP。

- HTML アプリ（自計化レビュー・記帳レビュー）は、画面（127.0.0.1:3000）とは別のオリジン（バックエンド 127.0.0.1:8000）の
  `/apps/{id}` で返す。ログインのトークン（画面のオリジンの sessionStorage）を HTML アプリから読めないようにするため
- 返すのは許可リストのファイルだけ。任意のパスは受け付けない
- ZIP は許可リストのフォルダ・拡張子・ファイル名だけを入れ、秘密情報らしい中身があれば作らない
- 外部への送信はしない
"""
from __future__ import annotations

import hashlib
import io
import os
import re
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response

from ..config import BACKEND_DIR
from ..models import User
from ..security import current_user


@dataclass(frozen=True)
class AppEntry:
    id: str
    title: str
    step: str  # 月の流れの段（ホームの並び）
    kind: str  # html | download | page
    summary: str
    path: str = ''  # リポジトリ（または apps フォルダ）からの相対パス
    page: str = ''  # kind=page：画面の中のページ
    files: tuple[str, ...] = ()  # kind=download：入れるファイル（相対パス）
    how: tuple[str, ...] = ()  # 入れ方・使い方（短く）
    doc: str = ''  # 説明書（相対パス）
    roles: tuple[str, ...] = ()  # 空ならだれでも
    network: str = ''  # 外部への通信（ホームと説明書に出す。会議 統合①#6）
    connect: str = "'none'"  # kind=html：レスポンスの CSP の connect-src（アプリの中の CSP と同じか、それより狭く）
    version_re: str = r'v(\d+(?:\.\d+)*[a-z]?)'


APPS: tuple[AppEntry, ...] = (
    AppEntry('review-link', 'freee から読む・ボタン一つで記帳（Chrome 拡張 Review Link）', '1 記帳', 'download',
             'freee の公式 API で仕訳・明細を読み、明細の登録案を作って人が確かめてから登録します。証憑照合（Claude）の受け渡しもここから。',
             files=('extension/manifest.json', 'extension/README.md', 'extension/api.js', 'extension/background.js', 'extension/classify.js',
                    'extension/content-app.js', 'extension/content-freee.js', 'extension/convert.js', 'extension/ds-theme.css', 'extension/ds-ui.css',
                    'extension/ds.css', 'extension/evidence-core.js', 'extension/popup.css', 'extension/popup.html', 'extension/popup.js',
                    'extension/proposal-core.js', 'extension/proposals-model.js', 'extension/proposals.css', 'extension/proposals.html',
                    'extension/proposals.js', 'extension/ui-kit.js', 'extension/write-api.js'),
             how=('ZIP を展開する', 'Chrome で chrome://extensions を開き、「デベロッパー モード」をオンにする',
                  '「パッケージ化されていない拡張機能を読み込む」で、展開した extension フォルダを選ぶ'),
             doc='extension/README.md',
             network='freee の公式 API（api.freee.co.jp・accounts.secure.freee.co.jp）だけ。登録は人が画面で確かめて押したときだけ。証憑照合はこの PC の中継役（127.0.0.1:47615）'),
    AppEntry('kicho-gas', '記帳照合 段階0（クレカ明細と領収書の照合・科目候補）', '1 記帳', 'download',
             'Google スプレッドシートの上で、クレジットカードの明細と領収書を照合し、科目の候補を出します。候補が1件でも自動では確定しません。',
             files=('kicho/README.md', 'kicho/gas/appsscript.json', 'kicho/gas/matching.gs', 'kicho/gas/sample.gs', 'kicho/gas/sheet.gs'),
             how=('ZIP を展開する', 'スプレッドシートの［拡張機能］→［Apps Script］に、gas フォルダの3つのファイルを貼る',
                  'README の手順で架空データ（TEST- の事業所）から試す'),
             doc='kicho/README.md',
             network='Google スプレッドシートの中で動く（Google のサーバー）。freee には書きません'),
    AppEntry('freee-fetch', 'freee 取得ツール（PC で CSV を取る）', '1 記帳', 'download',
             'freee の公式 API から仕訳帳・試算表を CSV で取ります（Python）。資格情報はこの PC の中だけに置きます。',
             files=('tools/freee_fetch/freee_fetch.py', 'tools/freee_fetch/freee_convert.py'),
             how=('ZIP を展開する', 'python freee_fetch.py --help で使い方を見る'),
             doc='docs/freee-fetch_使い方.md',
             network='freee の公式 API だけ（読み取り）'),
    AppEntry('kicho-review', '記帳レビュー（取引ごとの確認）', '2 記帳のレビュー', 'html',
             '仕訳帳 CSV から、重複候補・科目や税区分の不一致・定期取引の漏れ・残高の滞留・資料との差を出し、対応を記録します。',
             path='kicho-review/dist/記帳レビュー_v0.2.0.html', doc='kicho-review/README.md',
             network='なし（アプリの中の CSP で通信を禁止）'),
    AppEntry('jikeika-review', '自計化レビュー（月次 BS・PL の確認・決算への引継ぎ）', '3 月次のレビュー', 'html',
             '月次の BS・PL・仕訳帳をつないで確認し、最終確認のあとに「決算への引継ぎ」を書き出します（決算の置き場所へ入れる）。',
             path='dist/自計化レビュー_v4.4b.html', doc='README.md',
             network='この PC の中継役（127.0.0.1:47615）だけ。それ以外はアプリの中の CSP で禁止',
             connect='http://127.0.0.1:47615'),
    AppEntry('claude-kicho', 'Claude で記帳（freee・Opus 5.5 ほかモデルを選べる）', '1 記帳', 'page',
             'PC の Claude Code（標準は Opus 5.5。Fable・Sonnet・Haiku も選べる）が freee を読んで、気になる点と振替伝票の登録案を出します。人が承認した案だけを、選んだモデルが freee に登録します。',
             page='/claude',
             how=('「Claude 中継役」の ZIP を入れて、Claude Code に freee の MCP を登録する（README）',
                  '中継役を --freee-company <開発用テスト事業所の ID> 付きで起動する', 'この画面でペアリングコードを入れて、依頼を書く'),
             doc='tools/claude_bridge/README.md',
             network='この PC の中継役（127.0.0.1:47615）だけ。中継役が動かす Claude Code は Anthropic と freee（公式 MCP）に通信します。API キーは使わずプランの枠の中'),
    AppEntry('claude-bridge', 'Claude 中継役（PC の Claude Code・証憑照合と記帳）', '3 月次のレビュー', 'download',
             '現物資料の ZIP を PC の Claude Code で読み、帳簿と突き合わせます（自計化レビューの証憑照合）。「Claude で記帳」もこの中継役を使います。',
             files=('tools/claude_bridge/README.md', 'tools/claude_bridge/bridge.py', 'tools/claude_bridge/freee_agent.py',
                    'tools/claude_bridge/freee_guard.py', 'tools/claude_bridge/Claude照合を起動.bat'),
             how=('ZIP を展開する', '「Claude照合を起動.bat」を押す（Claude Code が入っている PC で）'),
             doc='tools/claude_bridge/README.md',
             network='この PC の Claude Code（利用者が起動したとき。Claude Code は Anthropic のサーバーと通信します）'),
    AppEntry('kessan', '決算・申告の全自動化（1社）', '4 決算・申告', 'page', '仕訳帳・試算表から決算書・申告書のパッケージを作り、承認します。',
             page='/autopilot',
             network='なし（freee API の顧問先は開発用テスト事業所だけ）'),
    AppEntry('returns', '法人税申告書（会社ごと）', '4 決算・申告', 'page', '会社ごとに別表のドラフトを作ります。', page='/',
             network='なし'),
    AppEntry('nencho', '年末調整', '5 年末調整', 'page', '年末調整の計算と、TPS9000 への取込用 CSV、法定調書・給与支払報告書・1月の納付の集計。',
             page='/autopilot',
             network='なし'),
    AppEntry('office', '事務所ボード（全顧問先の自動運転）', '6 事務所', 'page', '全顧問先の決算パッケージ・期限・年調をまとめて作り、ボードに出します。',
             page='/office', roles=('reviewer', 'admin'),
             network='なし（freee API の顧問先は開発用テスト事業所だけ）'),
)
BY_ID = {a.id: a for a in APPS}

# ZIP に入れてよい拡張子・入れないファイル名
ZIP_EXT = {'.js', '.json', '.html', '.css', '.md', '.gs', '.py', '.bat', '.png', '.svg'}
DENY_NAME = re.compile(r'(^|/)(\.|tests?/|__pycache__/|node_modules/)|credentials|secret|token[^/]*\.(json|txt)$|\.env', re.I)
SECRET_CONTENT = [
    re.compile(r"""(?<![A-Za-z0-9_])(?:access[_-]?token|refresh[_-]?token|client[_-]?secret)\\?["']?\s*[:=]\s*\\?["'][A-Za-z0-9_\-.~+/=]{16,}""", re.I),
    re.compile(r'Bearer\s+[A-Za-z0-9_\-.~+/=]{20,}'),
    re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----'),
]
HTML_HEADERS = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
}


def html_csp(a: 'AppEntry') -> str:
    """レスポンスのヘッダーでも CSP を強制する（アプリの meta の CSP と重ねて効く＝狭いほうになる）。"""
    return f"connect-src {a.connect}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"


def apps_root() -> Path:
    """HTML アプリ・道具の置き場所。Windows の ZIP では apps フォルダ、開発ではリポジトリの最上位。"""
    env = os.environ.get('HOJINZEI_APPS_DIR')
    return Path(env) if env else BACKEND_DIR.parents[1]


def backend_port() -> str:
    return os.environ.get('HOJINZEI_BACKEND_PORT', '8000')


def public_url() -> str:
    return os.environ.get('HOJINZEI_APPS_PUBLIC_URL') or f'http://127.0.0.1:{backend_port()}'


def _resolve(rel: str, root: Optional[Path] = None) -> Optional[Path]:
    root = (root or apps_root()).resolve()
    p = (root / rel)
    try:
        real = p.resolve(strict=True)
    except (OSError, RuntimeError):
        return None
    if p.is_symlink() or root not in real.parents or not real.is_file():
        return None
    return real


def _version(a: AppEntry) -> str:
    m = re.search(a.version_re, Path(a.path).name) if a.path else None
    return m.group(1) if m else ''


def describe(a: AppEntry, user: User) -> dict:
    d = {'id': a.id, 'title': a.title, 'step': a.step, 'kind': a.kind, 'summary': a.summary, 'how': list(a.how), 'doc': a.doc, 'network': a.network,
         'allowed': not a.roles or user.role in a.roles}
    if a.kind == 'html':
        p = _resolve(a.path)
        d.update(available=p is not None, url=f'{public_url()}/apps/{a.id}', version=_version(a), file=Path(a.path).name)
        if p is not None:
            raw = p.read_bytes()
            d.update(sha256=hashlib.sha256(raw).hexdigest(), bytes=len(raw))
    elif a.kind == 'download':
        missing = [f for f in a.files if _resolve(f) is None]
        d.update(available=not missing, missing=missing, files=len(a.files))
    else:
        d.update(available=True, page=a.page)
    return d


def build_zip(a: AppEntry, root: Optional[Path] = None) -> bytes:
    buf = io.BytesIO()
    top = a.files[0].split('/')[0] if a.files else a.id
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        for rel in a.files:
            if Path(rel).suffix.lower() not in ZIP_EXT or DENY_NAME.search(rel):
                raise HTTPException(500, f'入れてはいけないファイルが一覧にあります（{rel}）')
            p = _resolve(rel, root)
            if p is None:
                raise HTTPException(404, f'ファイルがありません（{rel}）。リポジトリまたは apps フォルダを確かめてください')
            raw = p.read_bytes()
            if Path(rel).suffix.lower() != '.png':
                text = raw.decode('utf-8', errors='replace')
                if any(r.search(text) for r in SECRET_CONTENT):
                    raise HTTPException(500, f'秘密情報らしい中身があるため ZIP を作りません（{rel}）')
            name = rel if rel.startswith(top + '/') else f'{top}/{Path(rel).name}'
            z.writestr(zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0)), raw)
    return buf.getvalue()


# アプリの間の受け渡し（ファイル。外部のサーバーを通さない）。ホームに出す（会議 統合①#8・②#10）
HANDOFFS = [
    {'from': 'Chrome 拡張（freee から読む）', 'to': '自計化レビュー', 'what': '仕訳帳・試算表の CSV', 'how': '拡張の「受信トレイで確認」を押す（自計化レビューを開いておく）', 'check': '受信トレイで種類・期間・会社を確かめて反映'},
    {'from': 'freee 取得ツール', 'to': '記帳レビュー・自計化レビュー・決算の置き場所', 'what': '仕訳帳・試算表の CSV', 'how': '取ったファイルを各アプリで選ぶ／置き場所に入れる', 'check': '取込前の確認（文字コード・列・合計）'},
    {'from': '記帳照合（スプレッドシート）', 'to': 'freee（人が登録）', 'what': '照合候補・科目候補', 'how': 'スプレッドシートの候補を見て、人が freee で登録', 'check': '候補が1件でも自動では確定しない'},
    {'from': '記帳レビュー', 'to': '上席・自計化レビュー', 'what': '未解決の確認事項（テキスト・CSV・印刷）', 'how': '引継ぎの画面から書き出す', 'check': '上席が確認'},
    {'from': '自計化レビュー', 'to': '決算・申告（事務所ボード）', 'what': '決算への引継ぎ JSON（最終確認・仕訳の集計と行ごとのハッシュ）', 'how': '最終確認の欄の「決算への引継ぎを書き出す」→ 顧問先の置き場所に入れる', 'check': '決算側で会社・期間・仕訳の一致を自動で照合し、違えば要確認'},
    {'from': '決算・申告', 'to': 'freee・TKC（人が登録）', 'what': '決算整理の登録案（freee 振替伝票の形の JSON・TKC の CSV）', 'how': '承認したパッケージからだけダウンロード', 'check': '送信はしない。人が会計ソフトで確かめて登録'},
    {'from': '年末調整', 'to': 'TPS9000・法定調書・給与支払報告書（人が提出）', 'what': '取込用 CSV・集計表', 'how': '年調の画面からダウンロード', 'check': '確定は人。確定したら確認番号を登録簿に書く'},
]
# 事務所で決めること（このシステムでは決めない）。決まるまでは本番の顧問先データでは使わない
PENDING = ['会社ごとの仕訳方針', '締めたあとの訂正の手順', '証憑を Claude に読ませることへの顧問先の同意', '本番の利用条件と電子帳簿保存法への対応']

router = APIRouter(tags=['apps'])
pages = APIRouter(tags=['apps'])


@router.get('/apps')
def list_apps(user: User = Depends(current_user)):
    port_ok = public_url() == 'http://127.0.0.1:8000'
    return {'apps': [describe(a, user) for a in APPS], 'apps_url': public_url(), 'handoffs': HANDOFFS, 'pending': PENDING,
            'notes': ([] if port_ok else ['HTML のアプリの配信先が 127.0.0.1:8000 ではないため、Chrome 拡張から自計化レビューへの受け渡しは、ファイルを直接開いた自計化レビューでだけ使えます']) + ['HTML のアプリは別のタブ（別のオリジン）で開きます。ファイルを直接開いていたときの保存データは引き継がれないため、各アプリの書き出し・読み込みで移してください',
                      'アプリの間の受け渡しはファイルです（外部のサーバーを通しません）']}


@router.get('/apps/download/{app_id}')
def download(app_id: str, user: User = Depends(current_user)):
    a = BY_ID.get(app_id)
    if a is None or a.kind != 'download':
        raise HTTPException(404, 'そのアプリはありません')
    if a.roles and user.role not in a.roles:
        raise HTTPException(403, 'このアプリは管理者・レビュー担当者だけが使えます')
    data = build_zip(a)
    return Response(data, media_type='application/zip',
                    headers={'Content-Disposition': f'attachment; filename="{a.id}.zip"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})


@pages.get('/apps/{app_id}')
def html_app(app_id: str, request: Request):
    """1ファイルの HTML アプリ（許可リストのものだけ）。ログインは要らない（中身はアプリのコードだけで、データはブラウザの中）。
    この PC の中（127.0.0.1・localhost）の名前で呼ばれたときだけ返す（ほかのサイトの名前を向けた DNS の付け替えで読まれないように）。"""
    host = (request.headers.get('host') or '').lower()
    if host not in {f'127.0.0.1:{backend_port()}', f'localhost:{backend_port()}'} | set(filter(None, os.environ.get('HOJINZEI_APPS_HOSTS', '').split(','))):
        raise HTTPException(403, 'この PC の中（127.0.0.1）から開いてください')
    if not re.fullmatch(r'[a-z0-9-]{1,40}', app_id or ''):
        raise HTTPException(404, 'そのアプリはありません')
    a = BY_ID.get(app_id)
    if a is None or a.kind != 'html':
        raise HTTPException(404, 'そのアプリはありません')
    p = _resolve(a.path)
    if p is None:
        raise HTTPException(404, f'アプリのファイルがありません（{Path(a.path).name}）')
    return Response(p.read_bytes(), media_type='text/html; charset=utf-8', headers={**HTML_HEADERS, 'Content-Security-Policy': html_csp(a)})
