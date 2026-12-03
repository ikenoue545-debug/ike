import openpyxl
from openpyxl.styles import Font, Alignment, Border, Side, PatternFill

YEAR = 2026
# (支給日, 支給額)  ※社保・源泉なし → 総支給額 = 差引支給額
EMPLOYERS = {
    "株式会社ホントサヤ": [
        ("2026-01-30", 116593), ("2026-02-27", 155816), ("2026-03-31", 67692),
        ("2026-04-30", 94758), ("2026-05-29", 101267), ("2026-06-30", 87837),
        ("2026-07-31", 57108), ("2026-08-31", 23241), ("2026-09-30", 18147),
        ("2026-10-30", 23974), ("2026-11-30", 56661),
    ],
    "あしたの会計": [
        ("2026-06-25", 109618), ("2026-07-24", 160377), ("2026-08-25", 113324),
        ("2026-09-25", 61399), ("2026-10-23", 102092), ("2026-11-25", 130900),
    ],
}

MONTHS = [9, 10, 11]  # 直近3ヶ月
EMPLOYERS = {e: [r for r in rows if int(r[0].split("-")[1]) in MONTHS] for e, rows in EMPLOYERS.items()}

def jdate(s):
    y, m, d = s.split("-"); return f"{int(y)}年{int(m)}月{int(d)}日"
def yen(n): return f"¥{n:,}"

# ---------- PDF (HTML) ----------
css = """
@page { size: A4; margin: 12mm; }
body { font-family: 'IPAexGothic','Noto Sans CJK JP',sans-serif; color:#222; font-size:11pt; }
.page { page-break-after: always; }
.slip { border:1.5px solid #333; padding:8mm 12mm; margin-bottom:8mm; height:122mm; box-sizing:border-box; position:relative; }
h1 { text-align:center; font-size:18pt; letter-spacing:.4em; margin:0 0 4mm; }
.meta { display:flex; justify-content:space-between; margin-bottom:5mm; }
.name { border-bottom:1px solid #333; min-width:70mm; display:inline-block; padding:0 2mm; }
table { border-collapse:collapse; width:100%; margin-bottom:4mm; }
th, td { border:1px solid #555; padding:2mm 3mm; font-size:10.5pt; }
th { background:#eef3ea; width:22%; text-align:left; }
td.n { text-align:right; }
.total th, .total td { background:#dfeadb; font-weight:bold; font-size:12pt; }
.note { font-size:8.5pt; color:#555; margin-top:2mm; }
.sum h1 { letter-spacing:.2em; }
"""
html = [f"<html lang='ja'><head><meta charset='utf-8'><style>{css}</style></head><body>"]
for mo in MONTHS:
        html.append("<div class='page'>")
        for emp, date, amt in [(e, d, a) for e, rows in EMPLOYERS.items() for d, a in rows if int(d.split("-")[1]) == mo]:
            m = int(date.split("-")[1])
            html.append(f"""<div class='slip'>
<h1>給与明細書</h1>
<div class='meta'><div>{YEAR}年{m}月支給分</div><div>支給日：{jdate(date)}</div></div>
<div class='meta'><div><span class='name'>池上　諒</span> 様</div><div>{emp}</div></div>
<table><tr><th colspan=4 style='text-align:center'>支　給</th></tr>
<tr><th>基本給（給与）</th><td class='n'>{yen(amt)}</td><th>総支給額</th><td class='n'>{yen(amt)}</td></tr></table>
<table><tr><th colspan=4 style='text-align:center'>控　除</th></tr>
<tr><th>健康保険料</th><td class='n'>¥0</td><th>厚生年金保険料</th><td class='n'>¥0</td></tr>
<tr><th>雇用保険料</th><td class='n'>¥0</td><th>所得税</th><td class='n'>¥0</td></tr>
<tr><th>住民税</th><td class='n'>¥0</td><th>控除合計</th><td class='n'>¥0</td></tr></table>
<table class='total'><tr><th>差引支給額</th><td class='n'>{yen(amt)}</td></tr></table>
<div class='note'>※社会保険・源泉所得税の控除はありません。口座入金額に基づき作成。</div>
</div>""")
        html.append("</div>")

# 年間集計
html.append("<div class='sum'><h1>{0}年9月〜11月 給与支給額 集計</h1>".format(YEAR))
html.append("<table><tr><th>月</th>" + "".join(f"<th style='text-align:center'>{e}</th>" for e in EMPLOYERS) + "<th style='text-align:center'>合計</th></tr>")
grand = {e: 0 for e in EMPLOYERS}
for m in MONTHS:
    cells, tot = [], 0
    for e, rows in EMPLOYERS.items():
        v = sum(a for d, a in rows if int(d.split("-")[1]) == m)
        grand[e] += v; tot += v
        cells.append(f"<td class='n'>{yen(v) if v else '－'}</td>")
    html.append(f"<tr><th>{m}月</th>{''.join(cells)}<td class='n'>{yen(tot)}</td></tr>")
html.append("<tr class='total'><th>合計</th>" + "".join(f"<td class='n'>{yen(grand[e])}</td>" for e in EMPLOYERS) + f"<td class='n'>{yen(sum(grand.values()))}</td></tr></table>")
html.append("<p style='font-size:9pt;color:#555'>※2026年9月〜11月支給分。社会保険・源泉所得税の控除なし。</p></div></body></html>")

open("payslips.html", "w").write("".join(html))
import subprocess
subprocess.run(["node","-e","const {chromium}=require('playwright');(async()=>{const b=await chromium.launch();const p=await b.newPage();await p.goto('file:///home/user/ike/kyuyo/payslips.html');await p.pdf({path:'給与明細_2026年9-11月.pdf',format:'A4',printBackground:true});await b.close()})()"],check=True)

# ---------- Excel ----------
wb = openpyxl.Workbook(); ws = wb.active; ws.title = "集計"
thin = Side(style="thin"); bd = Border(left=thin, right=thin, top=thin, bottom=thin)
hdr = PatternFill("solid", fgColor="DFEADB")
ws.append(["月"] + list(EMPLOYERS) + ["合計"])
for m in MONTHS:
    r = [f"{m}月"] + [sum(a for d, a in rows if int(d.split("-")[1]) == m) for rows in EMPLOYERS.values()]
    ws.append(r); ws.cell(ws.max_row, 4, f"=B{ws.max_row}+C{ws.max_row}")
ws.append(["合計", "=SUM(B2:B4)", "=SUM(C2:C4)", "=SUM(D2:D4)"])
for e, rows in EMPLOYERS.items():
    s = wb.create_sheet(e[:20])
    s.append(["支給月", "支給日", "基本給（給与）", "総支給額", "健康保険", "厚生年金", "雇用保険", "所得税", "住民税", "控除合計", "差引支給額"])
    for d, a in rows:
        r = s.max_row + 1
        s.append([f"{int(d.split('-')[1])}月", jdate(d), a, f"=C{r}", 0, 0, 0, 0, 0, f"=SUM(E{r}:I{r})", f"=D{r}-J{r}"])
    n = s.max_row
    s.append(["合計", ""] + [f"=SUM({c}2:{c}{n})" for c in "CDEFGHIJK"])
for s in wb.worksheets:
    for row in s.iter_rows():
        for c in row:
            c.border = bd; c.font = Font(name="Meiryo", bold=(c.row == 1 or c.row == s.max_row))
            if c.row == 1 or c.row == s.max_row: c.fill = hdr
            if c.column > (2 if s.title != "集計" else 1): c.number_format = '#,##0'
    for col in "ABCDEFGHIJK": s.column_dimensions[col].width = 16
wb.save("給与明細_2026年9-11月.xlsx")
print(grand, sum(grand.values()))
