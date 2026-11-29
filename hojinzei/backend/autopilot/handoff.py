"""記帳レビュー（自計化レビュー）からの引継ぎ（設計書 07 §2.2 U2）。

自計化レビューが書き出す「決算への引継ぎ」JSON（schema ike-review-handoff/1）を読み、
決算に使う仕訳帳を同じ方法（account-month-v2：科目×月の借方・貸方の税込合計と、日付・借貸・科目・金額・税区分・税額の行ごとのハッシュ）で集計して比べる。
正規化の決まり（JS の src/v44/handoff.js と同じ。tests/fixtures の共通のテストベクトルで両方を確かめる）：
  科目名・税区分 … NFKC のあと空白（全角・半角・改行）を除く
  会社名 … 科目名と同じうえで「（架空）」の表記を除く
  税額 … 空欄・「-」は null、それ以外は整数円（カンマ・円・¥を除く。△・▲・-・かっこは負）
アプリの内部の保存形式には依存しない（最終確認が有効かはアプリ自身が判定して書き出す）。
"""
from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections import defaultdict
from typing import Any, Optional

from connectors.standard import JLine, LedgerSnapshot, MYNUMBER_HEADER, _digits12

SCHEMA = 'ike-review-handoff/1'
METHOD = 'account-month-v2'
ALLOWED_TOP = {'schema', 'app', 'exported_at', 'company', 'final_review', 'open', 'journal_digest'}
MAX_CELLS = 200_000


def norm_account(s: str) -> str:
    """科目名の正規化（自計化レビュー側の normAccount と同じ：NFKC のあと空白を除く）。"""
    return re.sub(r'\s+', '', unicodedata.normalize('NFKC', s or ''))


def norm_company(s: str) -> str:
    """会社名の正規化（自計化レビュー側の normCompany と同じ）。"""
    return re.sub(r'[（(]架空[）)]', '', norm_account(s))


def norm_tax(s: str) -> str:
    """税区分の正規化（科目名と同じ）。"""
    return norm_account(s)


def digest(journal: list[JLine]) -> dict[str, Any]:
    """金額0の行は数えない（自計化レビューは空欄を0として持つため、両方で外してそろえる）。"""
    journal = [l for l in journal if l.amount]
    sums: dict[tuple[str, str], list[int]] = defaultdict(lambda: [0, 0])
    for l in journal:
        sums[(norm_account(l.account), f'{l.on.year:04d}-{l.on.month:02d}')][0 if l.side == 'debit' else 1] += l.amount
    cells = [[a, m, v[0], v[1]] for (a, m), v in sorted(sums.items())]
    tax = {'category': sum(1 for l in journal if norm_tax(l.tax_code)), 'amount': sum(1 for l in journal if l.tax_amount is not None)}
    return {'method': METHOD, 'rows': len(journal), 'cells': cells, 'sha256': cells_sha256(cells), 'lines_sha256': lines_sha256(journal), 'tax_lines': tax}


def line_key(l: JLine) -> list:
    """仕訳1行の正規化（日付・借貸・科目・金額・税区分・税額。金額は仕訳帳 CSV の金額列そのまま）。取引先・摘要は入れない。"""
    return [l.on.isoformat(), l.side, norm_account(l.account), l.amount, norm_tax(l.tax_code), l.tax_amount]


def lines_sha256(journal: list[JLine]) -> str:
    """仕訳行ごとのハッシュを並べ替えてつないだもののハッシュ（行の順番に依存しない。同じ行が2つあれば2つとして数える）。"""
    hs = sorted(hashlib.sha256(json.dumps(line_key(l), ensure_ascii=False, separators=(',', ':')).encode('utf-8')).hexdigest() for l in journal)
    return hashlib.sha256('\n'.join(hs).encode('ascii')).hexdigest()


def cells_sha256(cells: list[list]) -> str:
    return hashlib.sha256(json.dumps(cells, ensure_ascii=False, separators=(',', ':')).encode('utf-8')).hexdigest()


def _f(code, sev, title, msg, action) -> dict:
    return {'code': code, 'severity': sev, 'category': '記帳レビュー', 'title': title, 'message': msg, 'action': action,
            'targets': [{'type': 'page', 'page': 'import'}], 'fingerprint': hashlib.sha256(f'{code}|{title}'.encode()).hexdigest()[:16]}


def _scan(o: Any, path: str = '') -> Optional[str]:
    if isinstance(o, dict):
        for k, v in o.items():
            if MYNUMBER_HEADER.search(unicodedata.normalize('NFKC', str(k))):
                return f'{path}{k}'
            r = _scan(v, f'{path}{k}.')
            if r:
                return r
    elif isinstance(o, list):
        for i, v in enumerate(o):
            r = _scan(v, f'{path}{i}.')
            if r:
                return r
    elif _digits12(o):
        return path.rstrip('.')
    return None


def parse(raw: bytes) -> dict:
    try:
        d = json.loads(raw.decode('utf-8-sig'))
    except (UnicodeDecodeError, ValueError):
        raise ValueError('JSON として読めません')
    if not isinstance(d, dict) or d.get('schema') != SCHEMA:
        raise ValueError(f'schema が {SCHEMA} ではありません')
    extra = set(d) - ALLOWED_TOP
    if extra:
        raise ValueError(f'知らない項目があります（{"、".join(sorted(extra))}）')
    jd = d.get('journal_digest') or {}
    if jd.get('method') != METHOD or not isinstance(jd.get('cells'), list) or len(jd['cells']) > MAX_CELLS:
        raise ValueError(f'仕訳の集計の方法が {METHOD} ではありません')
    for c in jd['cells']:
        if not (isinstance(c, list) and len(c) == 4 and isinstance(c[0], str) and isinstance(c[1], str) and re.fullmatch(r'\d{4}-\d{2}', c[1])
                and all(isinstance(x, int) and not isinstance(x, bool) for x in c[2:])):
            raise ValueError('仕訳の集計の行の形が正しくありません')
    if not isinstance(jd.get('rows'), int) or not re.fullmatch(r'[0-9a-f]{64}', str(jd.get('lines_sha256', ''))):
        raise ValueError('仕訳の行数・行ごとのハッシュ（lines_sha256）がありません')
    tl = jd.get('tax_lines')
    if not (isinstance(tl, dict) and all(isinstance(tl.get(k), int) and not isinstance(tl.get(k), bool) for k in ('category', 'amount'))):
        raise ValueError('税区分・税額の行数（tax_lines）がありません')
    if cells_sha256(jd['cells']) != jd.get('sha256'):
        raise ValueError('仕訳の集計のハッシュが中身と合いません（書き出したあとに変わった可能性）')
    where = _scan({k: v for k, v in d.items() if k != 'journal_digest'})
    if where:
        raise ValueError(f'{where}：個人番号らしい項目・値があります')
    return d


def check(snap: LedgerSnapshot, attachment: Optional[tuple[str, bytes]], required: bool) -> tuple[list[dict], Optional[dict]]:
    """引継ぎを照合して指摘を返す。2つ目はパッケージに残す要約（確認者・日時・一致したか）。"""
    if attachment is None:
        if required:
            return [_f('HANDOFF_MISSING', 'critical', '記帳レビューの完了記録（決算への引継ぎ）がありません',
                       'この顧問先は、記帳レビューを終えてから決算を作る設定です（require_review_handoff）。',
                       '自計化レビューの最終確認の画面で「決算への引継ぎを書き出す」を押し、置き場所に入れてください。')], None
        return [_f('HANDOFF_NONE', 'info', '記帳レビューの完了記録は使っていません', '引継ぎのファイルがないため、記帳レビューとの照合はしていません。', '')], None
    name, raw = attachment
    try:
        d = parse(raw)
    except ValueError as e:
        return [_f('HANDOFF_INVALID', 'critical', '記帳レビューの引継ぎを読めません', f'{name}：{e}', '自計化レビューから書き出し直してください。')], None
    out: list[dict] = []
    co = d.get('company') or {}
    if norm_company(co.get('name', '')) != norm_company(snap.company_name) and snap.company_name:
        out.append(_f('HANDOFF_COMPANY', 'critical', '記帳レビューの引継ぎが別の会社のものです', f'引継ぎ：{co.get("name", "")}、決算：{snap.company_name}。',
                      '正しい会社の引継ぎを置いてください。'))
    if co.get('period_start') != snap.period_start.isoformat() or co.get('period_end') != snap.period_end.isoformat():
        out.append(_f('HANDOFF_PERIOD', 'critical', '記帳レビューの対象期間が事業年度と違います',
                      f'引継ぎ：{co.get("period_start")}〜{co.get("period_end")}、決算：{snap.period_start}〜{snap.period_end}。',
                      '事業年度の全体をレビューした引継ぎを置いてください。'))
    fr = d.get('final_review') or {}
    op = d.get('open') or {}
    if not fr.get('complete'):
        out.append(_f('HANDOFF_INCOMPLETE', 'warning', '記帳レビューの最終確認が済んでいません',
                      f'未完了の対応 {op.get("tasks", "?")} 件、チェックシートの未完了 {op.get("manual", "?")} 項目。',
                      '自計化レビューで最終確認を済ませてから書き出し直すか、未完了のまま決算を進める理由を確認してください。'))
    mine = digest(snap.journal)
    theirs = {(c[0], c[1]): (c[2], c[3]) for c in d['journal_digest']['cells']}
    ours = {(c[0], c[1]): (c[2], c[3]) for c in mine['cells']}
    diffs = []
    for k in sorted(set(theirs) | set(ours)):
        a, b = theirs.get(k, (0, 0)), ours.get(k, (0, 0))
        if a != b:
            diffs.append(f'{k[0]} {k[1]}（レビュー 借方{a[0]:,}/貸方{a[1]:,}、決算 借方{b[0]:,}/貸方{b[1]:,}）')
    if diffs:
        out.append(_f('HANDOFF_DIGEST', 'warning', '記帳レビューのあとに仕訳が変わっています',
                      f'{len(diffs)} か所：' + '、'.join(diffs[:20]) + (f' ほか {len(diffs) - 20} か所' if len(diffs) > 20 else ''),
                      'レビューのあとに直した仕訳か確かめ、必要なら記帳レビューをやり直してください。'))
    if not diffs and (jd_rows := d['journal_digest']['rows']) != mine['rows']:
        diffs.append(f'仕訳の行数（レビュー {jd_rows:,} 行、決算 {mine["rows"]:,} 行）')
    if diffs:
        pass
    elif d['journal_digest']['lines_sha256'] != mine['lines_sha256']:
        tl, ml = d['journal_digest']['tax_lines'], mine['tax_lines']
        missing = [n for k, n in (('category', '税区分'), ('amount', '税額')) if tl[k] != ml[k] and (tl[k] == 0 or ml[k] == 0)]
        if missing:
            out.append(_f('HANDOFF_TAX_UNAVAILABLE', 'warning', f'記帳レビューの引継ぎと{"・".join(missing)}を照合できません（照合不能）',
                          f'{"・".join(missing)}の入った行：レビュー 税区分{tl["category"]:,}行・税額{tl["amount"]:,}行、決算 税区分{ml["category"]:,}行・税額{ml["amount"]:,}行。'
                          '片方の仕訳帳に列がないため、行ごとの照合ができません。',
                          '同じ仕訳帳 CSV（税区分・税金額の列を含む）を両方で読み込み、書き出し直してください。'))
        diffs.append('科目×月の合計は同じですが、仕訳の行の中身（日付・借貸・科目・金額・税区分・税額の組合せ）が違います')
    if diffs and not any(f['code'] == 'HANDOFF_DIGEST' for f in out):
        out.append(_f('HANDOFF_DIGEST', 'warning', '記帳レビューのあとに仕訳が変わっています', '、'.join(diffs[:20]),
                      'レビューのあとに直した仕訳か確かめ、必要なら記帳レビューをやり直してください。'))
    summary = {'reviewer': fr.get('reviewer', ''), 'at': fr.get('at', ''), 'complete': bool(fr.get('complete')), 'matched': not diffs,
               'digest_sha256': d['journal_digest']['sha256'], 'app': d.get('app', ''), 'file': name}
    if not out:
        out.append(_f('HANDOFF_OK', 'info', '記帳レビューの完了記録と仕訳が一致しました',
                      f'最終確認：{fr.get("reviewer", "")}（{fr.get("at", "")}）。科目×月の {len(ours)} か所が一致。', ''))
    return out, summary
