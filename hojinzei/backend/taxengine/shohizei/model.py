"""消費税の計算の入力（DB・画面に依存しない dataclass）。金額は整数円。"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Optional

from ..model import Period

# 標準の取引区分（connectors/taxcodes.py が freee・TKC の税区分をこれに読み替える）
KINDS = {
    'sales': '課税売上',
    'sales_return': '売上の返還等（課税）',
    'export': '輸出免税売上',
    'nontaxable_sales': '非課税売上',
    'nontaxable_sales_return': '非課税売上の返還等',
    'securities_sales': '有価証券等の譲渡（非課税・対価の5%を課税売上割合の分母に）',
    'purchase': '課税仕入れ',
    'purchase_return': '仕入の返還等（課税）',
    'bad_debt': '貸倒れ（課税売上に係るもの）',
    'bad_debt_recovery': '貸倒れの回収（控除過大調整）',
    'nontaxable_purchase': '非課税仕入',
    'out_of_scope': '対象外（不課税）',
}
SALES_KINDS = {'sales', 'sales_return', 'bad_debt', 'bad_debt_recovery'}
PURCHASE_KINDS = {'purchase', 'purchase_return'}
RATES = {'standard': '標準税率（7.8%）', 'reduced': '軽減税率（6.24%）', 'none': '税率なし'}
USES = {'taxable': '課税売上にのみ要するもの', 'nontaxable': '非課税売上にのみ要するもの', 'common': '共通して要するもの'}


@dataclass
class TaxTxn:
    """消費税の計算に使う取引1件（仕訳の1行から作る）。"""
    date: date
    kind: str
    gross: int  # 税込金額（返還等も正の数で入れる。区分で向きを決める）
    rate: str = 'standard'  # standard | reduced | none
    tax: Optional[int] = None  # 仕訳（帳簿）の消費税額（積上げ計算に使う）
    use: Optional[str] = None  # 仕入の用途区分 taxable | nontaxable | common（個別対応方式に必要）
    qualified: bool = True  # 仕入：適格請求書等の保存がある
    supplier: str = ''  # 仕入先（経過措置の1者あたり上限の判定）
    business_type: Optional[int] = None  # 簡易課税の事業区分（1〜6。売上・売上返還）
    source: str = ''  # 元の仕訳の番号など（指摘の移動先）


@dataclass
class TwoTenthsEligibility:
    """2割特例の要件。None は未確認。"""
    registered_invoice_issuer: Optional[bool] = None  # 適格請求書発行事業者の登録をしている
    base_period_sales_le_10m: Optional[bool] = None  # 基準期間の課税売上高1,000万円以下
    specified_period_le_10m: Optional[bool] = None  # 特定期間の課税売上高（又は給与等）1,000万円以下
    not_elected_taxable: Optional[bool] = None  # 課税事業者選択届出書による課税事業者でない
    not_special_new_corp: Optional[bool] = None  # 新設法人・特定新規設立法人・調整対象固定資産等の特例に当たらない
    no_period_shortening: Optional[bool] = None  # 課税期間の短縮の特例を受けていない


@dataclass
class SimplifiedEligibility:
    notification_effective: Optional[bool] = None  # 簡易課税制度選択届出書の効力がある
    base_period_taxable_sales: Optional[int] = None  # 基準期間の課税売上高
    permanent_establishment_ok: Optional[bool] = True  # 国外事業者でない（内国法人なら True）


@dataclass
class ShohizeiInput:
    company_name: str
    period: Period
    method: str = 'general'  # general 一般課税 | simplified 簡易課税 | two_tenths 2割特例
    sales_calc: str = 'warimodoshi'  # warimodoshi 割戻し | tsumiage 積上げ
    purchase_calc: str = 'warimodoshi'  # warimodoshi | invoice_tsumiage 請求書等積上げ | book_tsumiage 帳簿積上げ
    accounting: str = 'exclusive'  # exclusive 税抜経理 | inclusive 税込経理
    txns: list[TaxTxn] = field(default_factory=list)
    interim_national: int = 0  # 中間納付税額（消費税）
    interim_local: int = 0  # 中間納付譲渡割額
    proportional_choice: Optional[str] = None  # kobetsu 個別対応 | ikkatsu 一括比例配分（人が選ぶ）
    ikkatsu_locked: Optional[bool] = None  # 前期までに一括比例配分方式を選び、2年継続の期間内である
    simplified: SimplifiedEligibility = field(default_factory=SimplifiedEligibility)
    simplified_choice: Optional[str] = None  # principle | special1:<区分> | special2:<区分>-<区分>
    two_tenths: TwoTenthsEligibility = field(default_factory=TwoTenthsEligibility)
    booked_received_tax: Optional[int] = None  # 仮受消費税等の残高（税抜経理の決算整理）
    booked_paid_tax: Optional[int] = None  # 仮払消費税等の残高
    booked_interim_paid: int = 0  # 中間納付を仮払処理した額
    confirmed: dict[str, bool] = field(default_factory=dict)  # 確認事項のキー → 確認済み
