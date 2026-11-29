"""申告・届出・納付の期限（設計書 07 §2.1）。ルール filing_deadlines の値だけを使う。

期間の計算は民法第140条・第143条（初日不算入、月で定めた期間は応当日の前日に満了。応当日がなければその月の末日）。
期限が休日（日曜・国民の祝日・振替休日・国民の休日・土曜・12月29日〜1月3日）に当たれば、その翌日（国税通則法第10条第2項、地方税法第20条の5第2項）。
"""
from __future__ import annotations

import calendar
from dataclasses import asdict, dataclass, field
from datetime import date, timedelta
from typing import Any, Optional

from taxengine.rules.registry import RuleRegistry, RuleVersion, default_registry


def add_months(d: date, n: int) -> tuple[date, bool]:
    """d の n か月後の応当日。応当日がなければ (その月の末日, False)。"""
    m = d.month - 1 + n
    y, m = d.year + m // 12, m % 12 + 1
    last = calendar.monthrange(y, m)[1]
    return (date(y, m, d.day), True) if d.day <= last else (date(y, m, last), False)


def period_end(start: date, months: int) -> date:
    """start（期間の初日）から months か月の期間の末日（民法第143条第2項）。"""
    corr, exists = add_months(start, months)
    return corr - timedelta(days=1) if exists else corr


def within_months_after(day_after: date, months: int) -> date:
    """「○○の日の翌日から n 月以内」の末日。day_after はその翌日（期間の初日）。"""
    return period_end(day_after, months)


def month_end(y: int, m: int) -> date:
    return date(y, m, calendar.monthrange(y, m)[1])


# ---------------------------------------------------------------- 祝日
def _nth_monday(y: int, m: int, n: int) -> date:
    d = date(y, m, 1)
    first = d + timedelta(days=(0 - d.weekday()) % 7)
    return first + timedelta(weeks=n - 1)


def holidays(year: int, rule: RuleVersion) -> tuple[set[date], bool]:
    """その年の国民の祝日・振替休日・国民の休日。2つ目は春分・秋分が推定の年か（または表にない年）。"""
    eq = rule.get('equinox', {}).get(str(year))
    estimated = False
    if not eq:
        eq = rule.get('equinox_estimated', {}).get(str(year))
        estimated = True
    base = {date(year, 1, 1), _nth_monday(year, 1, 2), date(year, 2, 11), date(year, 2, 23), date(year, 4, 29), date(year, 5, 3),
            date(year, 5, 4), date(year, 5, 5), _nth_monday(year, 7, 3), date(year, 8, 11), _nth_monday(year, 9, 3), _nth_monday(year, 10, 2),
            date(year, 11, 3), date(year, 11, 23)}
    if eq:
        for s in eq:
            mm, dd = map(int, s.split('-'))
            base.add(date(year, mm, dd))
    out = set(base)
    # 振替休日：祝日が日曜なら、その後の最初の祝日でない日（祝日法第3条第2項）
    for h in sorted(base):
        if h.weekday() == 6:
            d = h + timedelta(days=1)
            while d in out:
                d += timedelta(days=1)
            out.add(d)
    # 国民の休日：前日と翌日が祝日の日（日曜・振替休日を除く。祝日法第3条第3項）
    for h in sorted(base):
        mid = h + timedelta(days=1)
        if (mid + timedelta(days=1)) in base and mid not in out and mid.weekday() != 6:
            out.add(mid)
    return out, estimated or not eq


def _iso(v: Any) -> Optional[date]:
    try:
        return date.fromisoformat(str(v)) if v else None
    except ValueError:
        return None


@dataclass
class Deadline:
    kind: str  # final_corporate | final_prefectural | final_municipal | final_consumption | interim_corporate | interim_consumption | legal_records | salary_report | withholding
    title: str
    due: str  # 繰り延べ後の期限（ISO）
    statutory: str  # 繰り延べ前の日
    basis: str  # 計算の根拠（文）
    period: str = ''  # 対象の期間
    uncertain: list[str] = field(default_factory=list)  # 要確認の理由

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class Calendar:
    def __init__(self, registry: Optional[RuleRegistry] = None, on: Optional[date] = None):
        reg = registry or default_registry()
        self.rule = reg.find('filing_deadlines', on or date.today())
        if self.rule is None:
            raise LookupError('期限のルール（filing_deadlines）がありません')
        self._hol: dict[int, tuple[set[date], bool]] = {}

    def _closed(self, d: date) -> tuple[bool, bool]:
        if d.year not in self._hol:
            self._hol[d.year] = holidays(d.year, self.rule)
        hs, est = self._hol[d.year]
        md = f'{d.month:02d}-{d.day:02d}'
        return d.weekday() >= 5 or d in hs or md in self.rule.get('new_year_closed', []), est

    def roll(self, d: date) -> tuple[date, list[str]]:
        """休日なら翌日へ。春分・秋分が推定の年をまたいだら理由を返す。休日の表に年がなければ、どの月でも要確認にする（会議②#7）。"""
        notes: list[str] = []
        cur = d
        for _ in range(20):
            closed, est = self._closed(cur)
            y = str(cur.year)
            if y not in self.rule.get('equinox', {}) and y not in self.rule.get('equinox_estimated', {}):
                msg = f'{cur.year}年の休日の表（春分・秋分の日）が未収録のため、期限は確定していません（要確認）'
                if msg not in notes:
                    notes.append(msg)
            elif est and cur.month in (3, 9) and f'{cur.year}年の春分・秋分の日は推定です' not in notes:
                notes.append(f'{cur.year}年の春分・秋分の日は推定です')
            if not closed:
                return cur, notes
            cur += timedelta(days=1)
        raise RuntimeError('休日が続きすぎます')

    def _mk(self, kind, title, statutory: date, basis, period='', uncertain=None) -> Deadline:
        due, notes = self.roll(statutory)
        return Deadline(kind, title, due.isoformat(), statutory.isoformat(), basis, period, list(uncertain or []) + notes)

    # ---------------------------------------------------------- 決算・申告
    def final_returns(self, fy_end: date, extensions: Optional[dict] = None) -> list[Deadline]:
        """税目ごとの確定申告の期限。extensions：{'corporate'|'prefectural'|'municipal': {'months', 'approved_on', 'evidence'},
        'consumption': {'filed_on', 'evidence'}}。承認（届出）の日か証跡がない延長は使わず、要確認にする。"""
        v = self.rule.values
        ext = extensions or {}
        nxt = fy_end + timedelta(days=1)
        out = []
        used: dict[str, int] = {}
        for key, title, basis in (
                ('corporate', '法人税・地方法人税の確定申告と納付', '法人税法第74条・第75条の2、地方法人税法第19条・第23条'),
                ('prefectural', '法人都道府県民税・事業税・特別法人事業税の確定申告と納付', '地方税法第53条・第72条の25'),
                ('municipal', '法人市町村民税の確定申告と納付', '地方税法第321条の8')):
            e = ext.get(key) or {}
            m = int(e.get('months') or 0)
            unc = []
            if m and not (_iso(e.get('approved_on')) and str(e.get('evidence') or '').strip()):
                unc.append('延長の特例の承認日（YYYY-MM-DD）・証跡が登録簿にないため、延長しない期限で出しています')
                m = 0
            elif m and not 1 <= m <= 4:
                unc.append(f'延長の月数（{m}）が1〜4か月の範囲にないため、延長しない期限で出しています')
                m = 0
            if m:
                unc.append('延長の特例を受けていても、納付の期限は延長されません（利子税・延滞金がかかります）')
            used[key] = m
            n = v['final_months'] + m
            out.append(self._mk(f'final_{key}', title, within_months_after(nxt, n),
                                f'事業年度終了の日の翌日から{n}か月以内（{basis}）' + (f'・延長 {m}か月' if m else ''), uncertain=unc))
        c = ext.get('consumption') or {}
        cm, unc = v['final_months'], []
        if c:
            if not (_iso(c.get('filed_on')) and str(c.get('evidence') or '').strip()):
                unc.append('消費税の申告期限の延長の届出の日・証跡が登録簿にないため、延長しない期限で出しています')
            elif used.get('corporate', 0) <= 0:
                unc.append('消費税の延長は、法人税の申告期限の延長の特例を受けている法人だけです（登録簿の指定が矛盾しています）')
            else:
                cm += v['consumption_extension_months']
        out.append(self._mk('final_consumption', '消費税・地方消費税の確定申告と納付', within_months_after(nxt, cm),
                            f'課税期間の末日の翌日から{cm}か月以内（消費税法第45条' + ('・第45条の2' if cm > v['final_months'] else '') + '）', uncertain=unc))
        return out

    def interim(self, fy_start: date, fy_end: date, prior_corporate_tax: Optional[int], prior_months: Optional[int],
                prior_consumption_tax: Optional[int], voluntary_consumption_interim: bool = False) -> list[Deadline]:
        """中間申告の期限。前期の確定法人税額・確定消費税額（国税）が分からなければ、要否を要確認にする。"""
        v = self.rule.values
        out: list[Deadline] = []
        months = (fy_end.year - fy_start.year) * 12 + fy_end.month - fy_start.month + 1
        if months <= 6:
            return out
        six = period_end(fy_start, 6)
        stat = within_months_after(six + timedelta(days=1), 2)
        per = f'{fy_start.isoformat()}〜{six.isoformat()}'
        if prior_corporate_tax is None or not prior_months:
            out.append(self._mk('interim_corporate', '法人税の中間申告（要否の判定に前期の確定法人税額が必要）', stat,
                                '事業年度開始の日以後6か月を経過した日から2か月以内', per, ['前期の確定法人税額が登録簿にないため、要否を判定できません']))
        else:
            # 法人税法第71条第1項（前期の確定法人税額÷前期の月数×6）。切り捨てる前の分数のまま基準と比べる（会議②#1）
            base = prior_corporate_tax * 6 // prior_months
            if prior_corporate_tax * 6 > v['interim_corporate_threshold'] * prior_months:
                out.append(self._mk('interim_corporate', '法人税・地方法人税・地方税の中間申告と納付（予定申告）', stat,
                                    f'事業年度開始の日以後6か月を経過した日から2か月以内（前期基準額 {base:,} 円）', per))
        if prior_consumption_tax is None:
            out.append(self._mk('interim_consumption', '消費税の中間申告（要否の判定に前期の確定消費税額が必要）', stat,
                                '中間申告対象期間の末日の翌日から2か月以内', per, ['直前の課税期間の確定消費税額（国税）が登録簿にないため、回数を判定できません']))
            return out
        # 年換算（直前の課税期間の確定消費税額÷その月数×12）。切り捨てる前の分数のまま帯と比べる（会議②#6）
        num, den = (prior_consumption_tax, 1) if not prior_months else (prior_consumption_tax * 12, prior_months)
        annual = num // den
        times = 0
        for limit, t in v['interim_consumption_bands']:
            if num > limit * den:
                times = t
        if times == 0 and voluntary_consumption_interim:
            times = 1
        if times == 1:
            out.append(self._mk('interim_consumption', '消費税の中間申告と納付（年1回）', stat, f'6か月の中間申告対象期間の末日の翌日から2か月以内（前期の年税額 {annual:,} 円）', per,
                                ['任意の中間申告（届出による）'] if voluntary_consumption_interim and num <= v['interim_consumption_bands'][0][0] * den else []))
        elif times == 3:
            for q in range(3):
                s = add_months(fy_start, 3 * q)[0]
                e = period_end(s, 3)
                out.append(self._mk('interim_consumption', f'消費税の中間申告と納付（年3回・{q + 1}回目）', within_months_after(e + timedelta(days=1), 2),
                                    f'3か月の中間申告対象期間の末日の翌日から2か月以内（前期の年税額 {annual:,} 円）', f'{s.isoformat()}〜{e.isoformat()}'))
        elif times == 11:
            ends = []
            for k in range(11):
                s = add_months(fy_start, k)[0]
                ends.append((s, period_end(s, 1)))
            for k, (s, e) in enumerate(ends):
                # 1か月目は2か月目と同じ期限（消費税法第42条第1項かっこ書）
                ref = ends[1][1] if k == 0 else e
                out.append(self._mk('interim_consumption', f'消費税の中間申告と納付（毎月・{k + 1}回目）', within_months_after(ref + timedelta(days=1), 2),
                                    '1か月の中間申告対象期間の末日の翌日から2か月以内（1回目は2回目と同じ）' + f'（前期の年税額 {annual:,} 円）', f'{s.isoformat()}〜{e.isoformat()}'))
        return out

    # ---------------------------------------------------------- 年末調整の後
    def year_end(self, year: int, withholding_special: bool) -> list[Deadline]:
        v = self.rule.values
        mm, dd = map(int, v['year_end_filing'].split('-'))
        out = [self._mk('legal_records', f'{year}年分の法定調書合計表・源泉徴収票（給与）の提出', date(year + 1, mm, dd), '翌年1月31日（所得税法第226条）'),
               self._mk('salary_report', f'{year}年分の給与支払報告書（総括表・個人別明細書）の提出', date(year + 1, mm, dd), '翌年1月31日（地方税法第317条の6）')]
        if withholding_special:
            out.append(self._mk('withholding', f'{year}年7月〜12月分の源泉所得税（年末調整の過不足を含む）の納付（納期の特例）',
                                date(year + 1, 1, v['withholding_special_day']), '納期の特例：7月〜12月分は翌年1月20日（所得税法第216条）'))
        else:
            out.append(self._mk('withholding', f'{year}年12月分の源泉所得税（年末調整の過不足を含む）の納付', date(year + 1, 1, v['withholding_monthly_day']),
                                '支払った月の翌月10日（所得税法第183条）'))
        return out


def fiscal_year(fiscal_end: str, today: date) -> tuple[date, date]:
    """登録簿の決算日（'MM' または 'MM-DD'。日を省くと月末）から、今日より前に終わった直近の事業年度（12か月）を返す。"""
    parts = fiscal_end.split('-')
    m = int(parts[0])
    if not 1 <= m <= 12:
        raise ValueError(f'決算月が不正です：{fiscal_end}')
    def end_in(y: int) -> date:
        if len(parts) == 1:
            return month_end(y, m)
        d = int(parts[1])
        return date(y, m, min(d, calendar.monthrange(y, m)[1]))
    end = end_in(today.year)
    if end >= today:
        end = end_in(today.year - 1)
    return _fy_start(end, len(parts) == 1), end


def _fy_start(end: date, month_end_basis: bool) -> date:
    if month_end_basis:
        y, m = (end.year, end.month + 1) if end.month < 12 else (end.year + 1, 1)
        return date(y - 1, m, 1)
    # 決算日が月の途中：前年の同じ日の翌日
    py = end.year - 1
    last = calendar.monthrange(py, end.month)[1]
    return date(py, end.month, min(end.day, last)) + timedelta(days=1)
