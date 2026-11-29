"""事務所ボードの出力（JSON・HTML・Excel）と、顧問先ごとの出力ファイル。外部には送らない。"""
from __future__ import annotations

import html
import io
import json
from pathlib import Path
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill

from . import outputs, posting

COLOR = {'import_error': '#c62828', 'changed_after_approval': '#ad1457', 'critical': '#d84315', 'review': '#f9a825', 'ready': '#1565c0',
         'waiting': '#757575', 'approved': '#2e7d32', 'not_applicable': '#9e9e9e'}


def _e(v: Any) -> str:
    return html.escape('' if v is None else str(v))


def _yen(v: Any) -> str:
    return f'{v:,}' if isinstance(v, int) else ''


def public(board: dict) -> dict:
    """内部用のキー（_files など）を除いた JSON にできる形。"""
    def strip(r):
        return {k: v for k, v in r.items() if not k.startswith('_')}
    return {**board, 'clients': [strip(r) for r in board['clients']], 'nencho': [strip(r) for r in board.get('nencho', [])]}


def board_html(board: dict) -> str:
    rows = []
    for r in board['clients']:
        nd = r.get('next_deadline') or {}
        unc = '；'.join(r.get('uncertain', []) + [u for d in r.get('deadlines', []) for u in d.get('uncertain', [])][:2])
        rows.append(f'<tr><td>{_e(r["code"])}</td><td>{_e(r["name"])}</td><td><span class="b" style="background:{COLOR[r["status"]]}">{_e(r["status_label"])}</span></td>'
                    f'<td>{_e(r.get("period_end", ""))}</td><td>{_e(r.get("due", ""))}</td><td class="n">{_e(r.get("days_left", ""))}</td>'
                    f'<td class="n">{_e(r.get("critical", ""))}</td><td class="n">{_e(r.get("warning", ""))}</td>'
                    f'<td>{_e(nd.get("title", ""))}<br><small>{_e(nd.get("due", ""))}</small></td><td>{_e(r["next_action"])}<br><small class="u">{_e(unc)}</small></td></tr>')
    nrows = []
    for r in board.get('nencho', []):
        a = (r.get('after') or {})
        pay = a.get('payment') or {}
        nrows.append(f'<tr><td>{_e(r["code"])}</td><td>{_e(r["name"])}</td><td><span class="b" style="background:{COLOR.get(r["status"], "#757575")}">{_e(r["status_label"])}</span></td>'
                     f'<td>{_e(r.get("year", ""))}</td><td class="n">{_e((r.get("totals") or {}).get("employees", ""))}</td>'
                     f'<td class="n">{_yen(pay.get("due"))}{"" if pay.get("confirmed", True) else "<br><small class=u>見込み（要確認）</small>"}</td><td class="n">{_yen(pay.get("refund_carry"))}</td><td>{_e(r.get("due", ""))}</td><td>{_e(r["next_action"])}</td></tr>')
    up = ''.join(f'<li><b>{_e(d["due"])}</b> {_e(d["name"])}：{_e(d["title"])}</li>' for d in board.get('upcoming', [])[:30])
    counts = '　'.join(f'{_e(k)} {v}' for k, v in board['counts'].items() if v)
    return f'''<!doctype html><html lang="ja"><meta charset="utf-8"><title>事務所ボード {board["today"]}</title>
<style>body{{font-family:system-ui,"Yu Gothic UI",sans-serif;margin:24px;color:#1a2433}}table{{border-collapse:collapse;width:100%;margin:12px 0}}
td,th{{border-bottom:1px solid #dde3ea;padding:6px 8px;text-align:left;vertical-align:top;font-size:13px}}th{{background:#f2f5f9}}.n{{text-align:right}}
.b{{color:#fff;border-radius:10px;padding:2px 8px;font-size:12px;white-space:nowrap}}.u{{color:#8a5a00}}.d{{background:#fff4e5;padding:8px 12px;border-radius:6px}}</style>
<h1>事務所ボード（{_e(board["today"])}）</h1><p class="d">{_e(board["notes"][0])}。{_e(board["notes"][1])}。</p><p>{counts}</p>
<h2>決算・申告</h2><table><tr><th>コード</th><th>顧問先</th><th>状態</th><th>期末</th><th>申告期限</th><th>残り日数</th><th>重大</th><th>要確認</th><th>次の期限</th><th>次にやること</th></tr>{"".join(rows)}</table>
<h2>年末調整</h2><table><tr><th>コード</th><th>顧問先</th><th>状態</th><th>年分</th><th>人数</th><th>1月の納付（給与分）</th><th>残る超過額</th><th>期限</th><th>次にやること</th></tr>{"".join(nrows)}</table>
<h2>60日以内の期限</h2><ul>{up}</ul><p><small>期限のルール：{_e(board["deadline_rule"])}（専門家レビュー：{_e(board["deadline_rule_expert_review"])}）</small></p></html>'''


def board_xlsx(board: dict) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = '決算・申告'
    head = ['コード', '顧問先', '状態', '期首', '期末', '申告期限', '残り日数', '重大', '要確認', '次の期限', '次の期限の日', '次にやること', '担当']
    ws.append(head)
    for c in ws[1]:
        c.font = Font(bold=True)
        c.fill = PatternFill('solid', fgColor='DDE3EA')
    for r in board['clients']:
        nd = r.get('next_deadline') or {}
        ws.append([outputs._safe(v) for v in [r['code'], r['name'], r['status_label'], r.get('period_start'), r.get('period_end'), r.get('due'), r.get('days_left'),
                                               r.get('critical'), r.get('warning'), nd.get('title'), nd.get('due'), r['next_action'], r.get('staff')]])
    ws2 = wb.create_sheet('期限')
    ws2.append(['期限', '顧問先', '内容', '法定の日', '根拠', '対象期間', '要確認'])
    for r in board['clients'] + board.get('nencho', []):
        for d in r.get('deadlines', []):
            ws2.append([outputs._safe(v) for v in [d['due'], r['name'], d['title'], d['statutory'], d['basis'], d.get('period', ''), '；'.join(d.get('uncertain', []))]])
    ws3 = wb.create_sheet('年末調整')
    ws3.append(['コード', '顧問先', '状態', '年分', '人数', '支払金額（総額）', '源泉徴収税額（総額）', '税務署へ提出する人数', '1月の納付（給与分）', '残る超過額', '次にやること'])
    for r in board.get('nencho', []):
        a = r.get('after') or {}
        lr = a.get('legal_records_salary') or {}
        pay = a.get('payment') or {}
        ws3.append([outputs._safe(v) for v in [r['code'], r['name'], r['status_label'], r.get('year'), (r.get('totals') or {}).get('employees'),
                                                (lr.get('total') or {}).get('pay'), (lr.get('total') or {}).get('tax'), (lr.get('submit') or {}).get('people'),
                                                pay.get('due'), pay.get('refund_carry'), r['next_action']]])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def nencho_after_xlsx(after: dict) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = '源泉徴収票の提出'
    rows = after['rows']
    if rows:
        ws.append(list(rows[0].keys()))
        for r in rows:
            ws.append([outputs._safe(v) for v in r.values()])
    ws2 = wb.create_sheet('法定調書合計表（給与）')
    ws2.append(['区分', '人員', '支払金額', '源泉徴収税額'])
    lr = after['legal_records_salary']
    for k, label in (('total', '俸給・給与・賞与等の総額'), ('adjusted', 'うち年末調整をしたもの'), ('not_adjusted', 'うち年末調整をしなかったもの'),
                     ('officers', 'うち役員'), ('submit', '源泉徴収票を提出するもの')):
        ws2.append([label, lr[k]['people'], lr[k]['pay'], lr[k]['tax']])
    ws3 = wb.create_sheet('給与支払報告書（総括表）')
    ws3.append(['市区町村', '報告人員', 'うち在職者', 'うち退職者', '支払金額'])
    for m in after['salary_report']:
        ws3.append([outputs._safe(m['municipality']), m['people'], m['in_service'], m['left'], m['pay']])
    ws4 = wb.create_sheet('1月の納付')
    p = after['payment']
    for k, label in (('period', '対象'), ('withheld_salary', '給与の源泉徴収税額'), ('nencho_shortfall', '年末調整の不足額'), ('nencho_refund', '年末調整の超過額'),
                     ('due', '納付する額' if p.get('confirmed', True) else '納付する額（見込み・要確認）'), ('refund_carry', '残る超過額（翌月以降に充当・還付。要確認の繰越額）'), ('note', '注意')):
        ws4.append([label, p[k]])
    for why in p.get('review', []):
        ws4.append(['要確認', outputs._safe(why)])
    ws5 = wb.create_sheet('確認リスト')
    ws5.append(['区分', '項目', '内容', '対応'])
    for f in after['findings']:
        ws5.append([f['severity_label'], f['title'], outputs._safe(f['message']), f['action']])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def write_client_files(out: Path, row: dict, rec: dict | None) -> list[str]:
    """顧問先ごとの出力（パッケージの Excel・転記表・確認用 HTML。承認済みなら登録案も。年調の集計）。"""
    d = out / row['code']
    d.mkdir(parents=True, exist_ok=True)
    made = []
    if rec:
        pkg = rec['package']
        for name, raw in (('決算・申告パッケージ.xlsx', outputs.to_xlsx(pkg)), ('転記表.csv', outputs.transcription_csv(pkg)),
                          ('確認用.html', outputs.to_html(pkg).encode('utf-8'))):
            (d / name).write_bytes(raw)
            made.append(name)
        if pkg.get('status') == 'approved':
            (d / '登録案_freee振替伝票.json').write_bytes(posting.freee_json(pkg, (rec['meta'].get('freee_company_id'))))
            (d / '登録案_TKC仕訳.csv').write_bytes(posting.tkc_csv(pkg))
            made += ['登録案_freee振替伝票.json', '登録案_TKC仕訳.csv']
    return made


def write_nencho_files(out: Path, row: dict) -> list[str]:
    if '_after' not in row:
        return []
    d = out / row['code'] / '年末調整'
    d.mkdir(parents=True, exist_ok=True)
    for name, raw in row['_files'].items():
        (d / name).write_bytes(raw)
    (d / '年末調整_結果.json').write_text(json.dumps(row['_result'], ensure_ascii=False, indent=1, default=str), encoding='utf-8')
    (d / '年調の後工程_集計.xlsx').write_bytes(nencho_after_xlsx(row['_after']))
    return list(row['_files']) + ['年末調整_結果.json', '年調の後工程_集計.xlsx']


def write_board(out: Path, board: dict) -> None:
    out.mkdir(parents=True, exist_ok=True)
    pb = public(board)
    (out / 'ボード.json').write_text(json.dumps(pb, ensure_ascii=False, indent=1, default=str), encoding='utf-8')
    (out / 'ボード.html').write_text(board_html(pb), encoding='utf-8')
    (out / 'ボード.xlsx').write_bytes(board_xlsx(pb))
