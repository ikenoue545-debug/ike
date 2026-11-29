"""出力：Excel（決算書・各申告書・確認リスト・計算根拠）、転記表 CSV（TKC・申告ソフトへの手入力用）、HTML（確認用の1枚）。

すべて「ドラフト」。国税庁・地方公共団体の正式様式でも、電子申告（e-Tax・eLTAX）のデータでもない。
"""
from __future__ import annotations

import csv
import html
import io
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill

DRAFT = '【ドラフト】確認用の出力です。正式様式・電子申告データではありません。提出・納付・会計ソフトへの登録は人が行います。'
FORM_LABEL = {
    'sz1': ('消費税', '第一表'), 'f13': ('消費税', '付表1-3（簡易は4-3、2割特例は6）'), 'f23': ('消費税', '付表2-3'), 'f53': ('消費税', '付表5-3'),
    'f6': ('消費税', '付表6'), 'b1': ('法人税', '別表一'), 'b1n1': ('法人税', '別表一次葉一'), 'b1n2': ('法人税', '別表一次葉二'), 'b4': ('法人税', '別表四'),
    'b5_1': ('法人税', '別表五(一)'), 'b5_2': ('法人税', '別表五(二)'), 'b6_1': ('法人税', '別表六(一)'), 'b7_1': ('法人税', '別表七(一)'),
    'b15': ('法人税', '別表十五'), 'lt': ('地方税', '法人住民税・事業税・特別法人事業税'), 'sz9': ('消費税', '決算整理'),
}
CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳㉑㉒㉓㉔㉕㉖'


def _safe(v: Any) -> Any:
    if isinstance(v, str) and v[:1] in ('=', '+', '-', '@', '\t', '\r'):
        return "'" + v
    return v


def _line_label(schedule: str, line: str) -> str:
    if schedule == 'sz1' and line.isdigit() and 1 <= int(line) <= 26:
        return CIRCLED[int(line) - 1]
    return line


def transcription_rows(pkg: dict) -> list[list[Any]]:
    """転記表：税目・様式・欄・名称・金額・計算式・根拠。人が TKC の申告書システム・freee申告・eLTAX に入力するための一覧。"""
    rows = [['税目', '様式', '欄', '名称', '金額', '計算式', '根拠', '出所']]
    for part in ('shohizei', 'corporate', 'local'):
        cells = pkg[part]['cells']
        for k, c in cells.items():
            sch = c['schedule']
            tax, form = FORM_LABEL.get(sch, (part, sch))
            val = c['value'] if c.get('unit', 'yen') == 'yen' else (c.get('text') or '')
            if val is None:
                val = '未確定'
            rows.append([tax, form, _line_label(sch, c['line']) + ('' if c['col'] in ('v', 'value', 'total') else f'（{c["col"]}）'), c['label'], val,
                         c.get('formula', ''), '、'.join(c.get('basis') or []), c.get('source', '')])
    return rows


def transcription_csv(pkg: dict) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator='\r\n')
    w.writerow([DRAFT])
    for r in transcription_rows(pkg):
        w.writerow([_safe(v) for v in r])
    return buf.getvalue().encode('utf-8-sig')


def to_xlsx(pkg: dict) -> bytes:
    wb = Workbook()
    bold, red = Font(bold=True), Font(bold=True, color='9C0006')
    fills = {'critical': PatternFill('solid', fgColor='FFC7CE'), 'warning': PatternFill('solid', fgColor='FFF4CC'), 'info': PatternFill('solid', fgColor='DDEBF7')}
    ws = wb.active
    ws.title = '概要'
    ws.append([DRAFT])
    ws['A1'].font = red
    st, sz, corp, loc = pkg['statements'], pkg['shohizei']['summary'], pkg['corporate']['summary'], pkg['local']['summary']
    counts = {s: sum(1 for f in pkg['findings'] if f['severity'] == s) for s in ('critical', 'warning', 'info')}
    for r in [
        ('会社', pkg['company_name']), ('事業年度', f'{pkg["period_start"]}〜{pkg["period_end"]}'), ('取込元', f'{pkg["source"]["source"]}（列の対応 {pkg["source"]["profile"]}）'),
        ('状態', {'draft': 'ドラフト（未承認）', 'approved': '承認済み'}.get(pkg.get('status'), pkg.get('status'))),
        ('重大エラー', counts['critical']), ('要確認', counts['warning']), ('参考情報', counts['info']), ('', ''),
        ('税引前当期純利益', st['figures']['pretax_income']), ('法人税、住民税及び事業税', st['figures']['income_taxes']), ('当期純利益', st['figures']['net_income']),
        ('所得金額（別表四）', corp['income']), ('法人税・地方法人税・防衛特別法人税（確定）', corp['national_final_total']),
        ('道府県民税（差引）', loc.get('pref_due')), ('市町村民税（差引）', loc.get('muni_due')), ('事業税・特別法人事業税（差引）', loc.get('enterprise_due')),
        ('消費税（差引税額）', sz['national_annual']), ('地方消費税（譲渡割額）', sz['local_annual']), ('消費税等の納付（中間後）', sz['payable_total']),
        ('パッケージのハッシュ', pkg['hashes']['package']),
    ]:
        ws.append(list(r))
    ws.column_dimensions['A'].width = 38
    ws.column_dimensions['B'].width = 60

    ws = wb.create_sheet('確認リスト')
    ws.append(['区分', '段階', '分類', '内容', '詳細', '対応', '確認ID'])
    for c in ws[1]:
        c.font = bold
    for f in pkg['findings']:
        ws.append([f['severity_label'], f.get('stage', ''), f['category'], _safe(f['title']), _safe(f['message']), _safe(f['action']), f['fingerprint']])
        for c in ws[ws.max_row]:
            c.fill = fills[f['severity']]
            c.alignment = Alignment(wrap_text=True, vertical='top')
    for col, wd in zip('ABCDEFG', (10, 12, 10, 40, 60, 40, 22)):
        ws.column_dimensions[col].width = wd

    ws = wb.create_sheet('貸借対照表')
    ws.append([f'貸借対照表（{st["period"]}）'])
    from taxengine.kessansho.engine import BS_GROUPS, PL_GROUPS
    for g, (part, label) in BS_GROUPS.items():
        if not st['bs']['detail'][g] and not st['bs']['groups'][g]:
            continue
        ws.append([part, label, st['bs']['groups'][g] + (st['figures']['net_income'] if g == 'retained' and not st['figures']['retained_includes_ni'] else 0)])
        for d in st['bs']['detail'][g]:
            ws.append(['', '  ' + d['name'], d['amount']])
    ws.append(['資産合計', '', st['figures']['assets']])
    ws.append(['負債合計', '', st['figures']['liabilities']])
    ws.append(['純資産合計', '', st['figures']['equity']])

    ws = wb.create_sheet('損益計算書')
    ws.append([f'損益計算書（{st["period"]}）'])
    for label, amt in st['pl']['lines']:
        ws.append([label, amt])
        g = next((k for k, v in PL_GROUPS.items() if v == label), None)
        if g:
            for d in st['pl']['detail'][g]:
                ws.append(['  ' + d['name'], d['amount']])
    ws = wb.create_sheet('株主資本等変動計算書')
    ws.append(['科目', '当期首残高', '剰余金の配当', '当期純利益', 'その他', '当期末残高'])
    for e in st['equity_changes']:
        ws.append([e['name'], e['opening'], e['dividends'], e['net_income'], e['other'], e['closing']])
    ws = wb.create_sheet('個別注記表')
    for n in st['notes']:
        ws.append([n['title']])
        ws[ws.max_row][0].font = bold
        for k, v in n['items']:
            ws.append(['', k, v])
    ws = wb.create_sheet('販管費の明細')
    for d in st['sga_detail']:
        ws.append([d['name'], d['amount']])

    ws = wb.create_sheet('決算整理の候補')
    ws.append(['候補', '借方科目', '借方金額', '貸方科目', '貸方金額', '根拠'])
    for c in pkg['candidates']:
        for l in c['lines']:
            ws.append([c['title'], l['account'] if l['side'] == 'debit' else '', l['amount'] if l['side'] == 'debit' else '',
                       l['account'] if l['side'] == 'credit' else '', l['amount'] if l['side'] == 'credit' else '', c.get('basis', '')])

    ws = wb.create_sheet('転記表')
    for r in transcription_rows(pkg):
        ws.append([_safe(v) for v in r])
    for c in ws[1]:
        c.font = bold
    for col, wd in zip('ABCDEFGH', (8, 26, 10, 46, 14, 48, 48, 10)):
        ws.column_dimensions[col].width = wd
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _yen(v: Any) -> str:
    return '' if v is None else (f'{v:,}' if isinstance(v, int) else html.escape(str(v)))


def to_html(pkg: dict) -> str:
    """確認用の1枚（印刷できる）。外部の読み込みはしない。"""
    st, sz, corp, loc = pkg['statements'], pkg['shohizei'], pkg['corporate']['summary'], pkg['local']['summary']
    e = html.escape
    counts = {s: sum(1 for f in pkg['findings'] if f['severity'] == s) for s in ('critical', 'warning', 'info')}

    def cell(part, key):
        c = pkg[part]['cells'].get(key)
        return _yen(c['value']) if c else ''
    sz_rows = ''.join(f'<tr><td>{CIRCLED[int(n) - 1]}</td><td>{e(pkg["shohizei"]["cells"][f"sz1:{n}:v"]["label"])}</td><td class=n>{cell("shohizei", f"sz1:{n}:v")}</td></tr>'
                      for n in ('1', '2', '4', '5', '7', '8', '9', '10', '11', '18', '20', '21', '22', '26') if f'sz1:{n}:v' in pkg['shohizei']['cells'])
    f_rows = ''.join(f'<li class={f["severity"]}><b>{e(f["severity_label"])}</b> {e(f["title"])}<br><small>{e(f["message"])}</small></li>' for f in pkg['findings'])
    pl_rows = ''.join(f'<tr><td>{e(l)}</td><td class=n>{_yen(a)}</td></tr>' for l, a in st['pl']['lines'])
    cand = ''.join(f'<tr><td>{e(c["title"])}</td><td>' + '<br>'.join(f'{"借" if l["side"] == "debit" else "貸"} {e(l["account"])} {l["amount"]:,}' for l in c['lines']) + '</td></tr>'
                   for c in pkg['candidates'])
    return f"""<!doctype html><html lang=ja><meta charset=utf-8><title>決算・申告パッケージ {e(pkg['company_name'])}</title>
<style>body{{font-family:system-ui,'Hiragino Sans','Yu Gothic',sans-serif;margin:24px;color:#1b2430}}h1{{font-size:20px}}h2{{font-size:16px;border-bottom:2px solid #2f6fdf;padding-bottom:4px;margin-top:28px}}
table{{border-collapse:collapse;min-width:420px}}td,th{{border:1px solid #d5dbe5;padding:4px 8px;font-size:13px}}.n{{text-align:right;font-variant-numeric:tabular-nums}}
.draft{{background:#fff0f0;border:1px solid #f3b4b4;padding:8px;color:#8a1010}}.critical{{background:#ffe3e6}}.warning{{background:#fff6d6}}.info{{background:#e6f0ff}}
li{{list-style:none;margin:4px 0;padding:6px 8px;border-radius:6px}}.kpi{{display:flex;gap:12px;flex-wrap:wrap}}.kpi div{{border:1px solid #d5dbe5;border-radius:8px;padding:8px 12px;min-width:170px}}.kpi b{{display:block;font-size:18px}}</style>
<p class=draft>{e(DRAFT)}</p><h1>{e(pkg['company_name'])}　{e(pkg['period_start'])}〜{e(pkg['period_end'])}</h1>
<p>取込元：{e(pkg['source']['source'])}（{e(pkg['source']['profile'])}）　状態：{'承認済み' if pkg.get('status') == 'approved' else 'ドラフト（未承認）'}　重大エラー {counts['critical']}・要確認 {counts['warning']}・参考 {counts['info']}</p>
<div class=kpi><div>当期純利益<b>{_yen(st['figures']['net_income'])}</b></div><div>所得金額<b>{_yen(corp['income'])}</b></div>
<div>法人税等（確定・国税）<b>{_yen(corp['national_final_total'])}</b></div><div>住民税＋事業税等（差引）<b>{_yen((loc.get('pref_due') or 0) + (loc.get('muni_due') or 0) + (loc.get('enterprise_due') or 0))}</b></div>
<div>消費税等（納付）<b>{_yen(sz['summary']['payable_total'])}</b></div></div>
<h2>確認リスト</h2><ul>{f_rows}</ul><h2>損益計算書</h2><table>{pl_rows}</table>
<h2>貸借対照表</h2><table><tr><td>資産合計</td><td class=n>{_yen(st['figures']['assets'])}</td></tr><tr><td>負債合計</td><td class=n>{_yen(st['figures']['liabilities'])}</td></tr><tr><td>純資産合計</td><td class=n>{_yen(st['figures']['equity'])}</td></tr></table>
<h2>消費税及び地方消費税（第一表）</h2><table>{sz_rows}</table><h2>決算整理の候補（会計ソフトへの登録は人が行う）</h2><table>{cand}</table>
<p><small>パッケージのハッシュ：{e(pkg['hashes']['package'])}</small></p></html>"""
