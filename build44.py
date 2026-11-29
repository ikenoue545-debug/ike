#!/usr/bin/env python3
"""v4.4 系の配布ファイルを作る。土台は base/ の v4.3（単一HTML）で、土台そのものは変えない。

  python3 build44.py            # dist/自計化レビュー_v4.4b.html を作る（v4.4a の受信トレイ＋S1：完了記録の引継ぎ）
  python3 build44.py --check    # 変更を入れない組み立てが土台と同じになることを確かめる

- 新しいモジュール（NEW_SCRIPTS）は、目印を含む <script> ブロックの直後に追加する。
- 文字列の置き換え（PATCHES）は、元の文字列がちょうど1か所あることを確かめてから行う。
"""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'tools'))
from blocks import find_block  # noqa: E402

BASE = ROOT / 'base' / 'jikeika-review-v4.3.html'
OUT = ROOT / 'dist' / '自計化レビュー_v4.4b.html'
VERSION = '4.4b'

# (src のファイル, このブロックの直後に置く目印)
NEW_SCRIPTS = [
    ('v44/inbox.js', 'async function commitImport('),
    # S1：候補の内容が同じ完了記録を引き継ぐ。ReviewResponseWorkflow の本体ブロック（Worker 用の写しではない方）の直後
    # S2：対象期間の外の行の案内と「対象期間を広げる」（ReviewAppBridge の後）
    ('v44/period.js', 'async function commitImport('),
    # S2：消費税の経理方式の推定（Codex 作成・Claude 修正）。period.js より前に読み込む（同じ目印の後に、後から入れたものが先に来る）
    ('v44/tax-method.js', 'async function commitImport('),
    # S2：制度ルール表（F02 第一段）
    ('v44/rules.js', 'async function commitImport('),
    # F06：仮勘定・立替の解消確認。ReviewFinancial.addFindings を包む v4.3 のブロック（画面側。Worker 用の写しではない方）の直後
    ('v44/clearing.js', "const F=root.ReviewFinancial,original=F.addFindings;\nF.addFindings=function(model,session,add){"),
    # F04：利益と現預金の差の説明（月次の画面。v4.3 の月次画面の部品がすべて読み込まれた後＝アプリ本体の後）
    ('v44/cash-explain.js', 'async function commitImport('),
    # F03：月次変動の根拠の補足（候補の詳細の「月次変動の説明」に足す）
    ('v44/variance-plus.js', 'async function commitImport('),
    # v4.5（試作）：拡張機能からの受け口。受信トレイ（inbox.js）の後
    ('v45/ext-receiver.js', 'async function commitImport('),
    # v4.5（試作）：証憑照合（画面 → 中身の順に入れると、中身が先に読み込まれる）
    ('v45/evidence-ui.js', 'async function commitImport('),
    ('v45/evidence-core.js', 'async function commitImport('),
    # v4.6 U2：決算への引継ぎの書き出し（決算・申告の全自動化へ渡す）
    ('v44/handoff.js', 'async function commitImport('),
    ('v44/scoped.js', "oldValidate=E.validateSession;\nE.newSession=function(){const s=oldNew.apply(this,arguments);s.responseWorkflow=fresh();"),
]
STYLES = ['v44/inbox.css', 'v45/evidence.css']
# Worker（大きな資料の集計）でも同じ候補を出すモジュール。Worker 用の文字列の最後に足す
WORKER_SCRIPTS = ['v44/clearing.js']
WORKER_MARKER = 'window.ReviewAnalysisRuntime.configureWorkerSource("'

# 本体（v4.3 の最後のアプリ処理）は即時関数の中にあるため、外から呼べる窓口を1つだけ足す。
BRIDGE = (
    "// v4.4a 受信トレイ：種類を指定せずに入れたCSVは受信トレイで確認してから、既存の取込処理（commitImport）で反映する。\n"
    "function routeFiles(list){const inbox=window.ReviewInbox;if(!forceType&&inbox&&inbox.accepts(session))return inbox.receive(list);return queueFiles(list);}\n"
    "window.ReviewAppBridge=Object.freeze({session:()=>session,workspace:()=>workspace,revision:()=>revision,loading:()=>loading,"
    "replaceSession:s=>{session=s;selected=null;monthlyFocus=null;},"
    "legacyQueue:list=>{forceType=null;return queueFiles(list);},"
    "resetImportQueue:()=>{window.ReviewAnalysisRuntime?.cancelImport();importQueueRevision++;files=[];pending=null;nativeImportBatch=null;importBatchRecords=[];if($('#importDialog').open)$('#importDialog').close();return importQueueRevision;},"
    "importQueueRevision:()=>importQueueRevision,"
    "commit:async p=>{pending=p;try{await commitImport(true);}finally{if(pending===p)pending=null;}},"
    "journalImportPeriod,recompute,render,save,syncActive,toast,"
    "shareJournals:(list,company,type,mode)=>KH?kubunShareJournals(list,company,{prefix:KUBUN_PREFIX[type],replace:mode==='replace'}):Promise.resolve(null),"
    "hasKubun:()=>!!KH,"
    # v4.4b S2：対象期間の変更（設定欄の送信と同じ処理。条件が変われば確認済みの記録を再確認に戻して集計し直す）
    "setPeriod:(start,end)=>{const months=E.monthRange(start,end);if(!months.length||months.at(-1)!==end||months.length>36)throw Error('対象期間は開始〜終了の順で、36か月以内にしてください');"
    "const changed=session.project.start!==start||session.project.end!==end;if(changed){invalidateChecks();monthlyFocus=null;session.financial.agingComplete=false;}"
    "session.project={...session.project,start,end};recompute();save();render();toast('対象期間で再チェックしました');}});\n"
)

# (説明, 元の文字列, 新しい文字列)
PATCHES = [
    ('version label', '<span class="version">MULTI-COMPANY · 4.3.0</span>',
     f'<span class="version">MULTI-COMPANY · {VERSION}</span>'),
    ('drop → inbox', "forceType=null;queueFiles([...e.dataTransfer.files]);",
     "forceType=null;routeFiles([...e.dataTransfer.files]);"),
    ('file input → inbox', "$('#fileInput').addEventListener('change',e=>queueFiles([...e.target.files]));",
     "$('#fileInput').addEventListener('change',e=>routeFiles([...e.target.files]));"),
    # v4.5（試作）証憑照合：通信先は、この PC の中継役（127.0.0.1:47615）だけを足す。ほかへの通信は今までどおり禁止
    ('CSP: claude bridge', "connect-src 'none';", "connect-src http://127.0.0.1:47615;"),
    # v4.6 U2：最終確認の欄に「決算への引継ぎを書き出す」
    ('handoff button', "data-response-signoff=\"1\"${r.ready?'':' disabled'}>最終確認を記録</button>",
     "data-response-signoff=\"1\"${r.ready?'':' disabled'}>最終確認を記録</button>${window.ReviewHandoff?window.ReviewHandoff.buttonHTML(r):''}"),
    ('bridge', "render();initDB().then(()=>{if(KH)setTimeout(()=>KH.ensure(),400);});",
     BRIDGE + "render();initDB().then(()=>{if(KH)setTimeout(()=>KH.ensure(),400);});"),
]


# (説明, 元の文字列, 新しい文字列, 個数)：画面側と Worker 用の写しの両方にある文字列を、決まった個数だけ置き換える
PATCHES_N = [
    # v4.6 U2（Codex 実装会議②#3）：決算への引継ぎの行ごとのハッシュに税額を入れるため、仕訳帳の借方・貸方の税金額の列も読む（任意の列）
    ('journal fields: tax amount', "debitTax:['借方税区分'],creditTax:['貸方税区分']",
     "debitTax:['借方税区分'],creditTax:['貸方税区分'],debitTaxAmount:['借方税金額','借方消費税額','借方税額'],creditTaxAmount:['貸方税金額','貸方消費税額','貸方税額']", 2),
    ('journal item: tax amount', "debitTax:get(raw,'debitTax'),creditTax:get(raw,'creditTax')}",
     "debitTax:get(raw,'debitTax'),creditTax:get(raw,'creditTax'),debitTaxAmount:get(raw,'debitTaxAmount'),creditTaxAmount:get(raw,'creditTaxAmount')}", 2),
    ('labels: tax amount', "debitTax:'借方税区分',creditTax:'貸方税区分'",
     "debitTax:'借方税区分',creditTax:'貸方税区分',debitTaxAmount:'借方税金額（任意）',creditTaxAmount:'貸方税金額（任意）'", 2),
    # F02：少額減価償却資産の特例の期限（2029/3/31までの取得。措法67の5・28の2）。設計書 §1.5.1 IT-SHOKYAKU-40
    ('LAW: small asset end', "smallAsset:'2026-04-01',", "smallAsset:'2026-04-01',smallAssetEnd:'2029-04-01',", 2),
    ('assetText: limit after expiry', "limit=e.date>=LAW.smallAsset?400000:300000",
     "limit=e.date>=LAW.smallAssetEnd?200000:e.date>=LAW.smallAsset?400000:300000", 2),
    ('assetText: band text after expiry', "else {band=`${lim}以上`;detail=`特例の上限（${e.date>=LAW.smallAsset?'40万円未満':'2026年3月31日までの取得は30万円未満'}）も超えるため、",
     "else {band=`${lim}以上`;detail=`${e.date>=LAW.smallAssetEnd?'少額減価償却資産の特例の期限（2029年3月31日までの取得）を過ぎているため特例を前提にせず':'特例の上限（'+(e.date>=LAW.smallAsset?'40万円未満':'2026年3月31日までの取得は30万円未満')+'）も超えるため'}、", 2),
    ('assetText: expiry note', "const law=e.date>=LAW.smallAsset&&e.date<'2027-04-01'&&base>=300000&&base<400000?",
     "const law=e.date>=LAW.smallAssetEnd?'2029年4月1日以後の取得は、少額減価償却資産の特例（措法67の5・28の2）の期限を過ぎています。延長の法律を確認するまで、特例の金額基準（40万円未満）では判定していません。':e.date>=LAW.smallAsset&&e.date<'2027-04-01'&&base>=300000&&base<400000?", 2),
    ('assetText: 10-20万 band after expiry', "③中小企業の少額減価償却資産の特例（全額をその年の費用、年300万円まで）のどれかです。",
     "③中小企業の少額減価償却資産の特例（全額をその年の費用、年300万円まで）のどれかです${e.date>=LAW.smallAssetEnd?'（ただし2029年4月1日以後の取得は、特例の期限を過ぎているため、延長の法律を確認するまで③は前提にしません）':''}。", 2),
    ('assetText: basis after expiry', "取得日${LAW.smallAsset}以後は少額減価償却資産の特例40万円未満、それより前は30万円未満で判定。",
     "取得日${LAW.smallAsset}以後は少額減価償却資産の特例40万円未満、それより前は30万円未満で判定。${LAW.smallAssetEnd}以後の取得は特例の期限後のため、特例の基準では判定しない。", 2),
    ('assetText: tag after expiry', "tags:law?['改正日またぎ']:[]}", "tags:law?[e.date>=LAW.smallAssetEnd?'特例の期限後':'改正日またぎ']:[]}", 2),
    # F02：インボイス経過措置の割合は「課税仕入れを行った日」で決まり、仕訳日はその代わり。断定せず「確認が必要な候補」にする（設計 F02 の受入条件）
    ('invoice ratio: title', "add('vat','インボイス経過措置の控除割合が取引日と合っていない',`${rows.length}行の税区分が『控${used}（${used/10}割控除）』ですが、取引日（${rows[0].date}${rows.length>1?'ほか':''}）の割合は",
     "add('vat','インボイス経過措置の控除割合を確認（仕訳日の割合と違う）',`${rows.length}行の税区分が『控${used}（${used/10}割控除）』ですが、仕訳日（${rows[0].date}${rows.length>1?'ほか':''}）で見た割合は", 2),
    ('invoice ratio: basis date', "の仕入は${exp?exp/10+'割':'控除なし'}になります。`",
     "の仕入は${exp?exp/10+'割':'控除なし'}になります。割合は課税仕入れを行った日（商品は引渡日、役務は全部完了日。支払日・請求日ではない）で決まり、仕訳日はその代わりです。仕訳日と実際の日が違う場合（特に2026年9月30日と10月1日の境の前後）は、納品書・請求書で日付を確かめてください。`", 2),
]


def read(p):
    return Path(p).read_text(encoding='utf-8')


def replace_once(text, old, new, label):
    n = text.count(old)
    if n != 1:
        raise SystemExit(f'build44: {label}: expected 1 match, found {n}')
    return text.replace(old, new)


def check_src(name, src):
    if '</script' in src.lower():
        raise SystemExit(f'build44: {name} must not contain </script')


def assemble(html, with_changes=True):
    if not with_changes:
        return html
    for label, old, new in PATCHES:
        html = replace_once(html, old, new, label)
    for label, old, new, n in PATCHES_N:
        found = html.count(old)
        if found != n:
            raise SystemExit(f'build44: {label}: expected {n} matches, found {found}')
        html = html.replace(old, new)
    for name, after in NEW_SCRIPTS:
        src = read(ROOT / 'src' / name)
        check_src(name, src)
        m = find_block(html, after)
        html = html[:m.end()] + '\n<script>\n' + src + '</script>' + html[m.end():]
    if WORKER_SCRIPTS:
        import json
        m = find_block(html, WORKER_MARKER)
        body = m.group(1)
        end = body.rindex('");')
        add = ''.join(json.dumps('\n' + read(ROOT / 'src' / name), ensure_ascii=False)[1:-1] for name in WORKER_SCRIPTS)
        for name in WORKER_SCRIPTS:
            check_src(name, read(ROOT / 'src' / name))
        body = body[:end] + add + body[end:]
        html = html[:m.start(1)] + body + html[m.end(1):]
    if STYLES:
        css = '\n'.join(read(ROOT / 'src' / name) for name in STYLES)
        i = html.index('</style>')
        html = html[:i] + '\n' + css + html[i:]
    return html


def main():
    base = read(BASE)
    if '--check' in sys.argv:
        same = assemble(base, with_changes=False) == base
        print('base reproduced' if same else 'base NOT reproduced')
        sys.exit(0 if same else 1)
    html = assemble(base)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(html, encoding='utf-8')
    print(f'wrote {OUT.relative_to(ROOT)} ({len(html.encode("utf-8")):,} bytes)')


if __name__ == '__main__':
    main()
