"""消費税の計算の入力。仕訳を標準の税区分に読み替えた明細（TaxLine）と、会社の選択・届出の情報。"""
from __future__ import annotations

from typing import Optional

from dataclasses import dataclass, field
from datetime import date
from typing import Optional

from ..money import Yen

# 標準の税区分（connectors/taxcodes.py が freee・TKC の区分からここへ読み替える）
KINDS = {
    'sales_taxable': '課税売上',
    'sales_export': '輸出免税売上',
    'sales_nontaxable': '非課税売上',
    'sales_securities': '有価証券等の譲渡（非課税・分母に5%）',
    'sales_return': '売上の返還等（課税売上の値引・返品・割戻し）',
    'bad_debt': '貸倒れ（課税売上に係る売掛金等）',
    'bad_debt_recovered': '貸倒れの回収',
    'purchase_taxable': '課税仕入れ',
    'purchase_return': '仕入の返還等（課税仕入れの値引・返品・割戻し）',
    'purchase_nontaxable': '非課税仕入れ・対象外',
    'out_of_scope': '対象外（不課税）',
}
SALES_KINDS = {'sales_taxable', 'sales_export', 'sales_nontaxable', 'sales_securities', 'sales_return', 'bad_debt', 'bad_debt_recovered'}


@dataclass
class TaxLine:
    on: date  # 取引の日（仕入れの日で経過措置の割合を選ぶ）
    kind: str  # KINDS のキー
    amount: int  # 税込の金額（返還等・貸倒れも正の値）
    rate: str = '10'  # '10' 標準 | '8' 軽減（課税売上・課税仕入れ・返還等・貸倒れ）
    tax: Yen = None  # 仕訳・請求書に記載の消費税額（積上げ計算で使う）
    usage: str = ''  # 課税仕入れの用途：taxable 課税売上のみ | nontaxable 非課税売上のみ | common 共通 | '' 未区分
    business_type: str = ''  # 簡易課税の事業区分 '1'〜'6'（課税売上・売上の返還等）
    qualified: Optional[bool] = True  # 課税仕入れ：適格請求書発行事業者からか（False＝免税事業者等、None＝不明）
    partner: str = ''
    source_ref: str = ''  # 元の仕訳の番号など（根拠として表示）
    food: Optional[bool] = None  # 軽減税率の明細：飲食料品か（False＝新聞の定期購読など。令和9年4月以後の税率の判定に使う）


@dataclass
class NiwariAnswers:
    """2割特例の適用判定の材料。None は「不明」（不明が1つでもあれば候補にとどめる）。"""
    base_period_sales: Yen = None  # 基準期間の課税売上高
    specific_period_sales: Yen = None  # 特定期間の課税売上高（給与等の額で判定する場合はその額）
    taxable_by_registration_only: Optional[bool] = None  # インボイス登録がなければ免税事業者だった
    elected_taxable_notice: Optional[bool] = None  # 課税事業者選択届出書の提出により課税事業者（登録日の前から）
    new_corp_capital_10m: Optional[bool] = None  # 資本金1,000万円以上の新設法人・特定新規設立法人
    high_value_asset: Optional[bool] = None  # 調整対象固定資産・高額特定資産の取得等による免税の制限
    short_period_election: Optional[bool] = None  # 課税期間の特例（短縮）の選択


@dataclass
class Confirmations:
    invoice_copies_kept: Optional[bool] = None  # 売上の積上げ：交付した適格請求書の写しを保存している
    purchase_invoices_kept: Optional[bool] = None  # 仕入の積上げ：受け取った適格請求書を保存している
    simplified_notice_effective: Optional[bool] = None  # 簡易課税制度選択届出書が当期から有効
    proportional_locked: Optional[bool] = None  # 前期に一括比例配分方式を選び、2年継続の期間中


@dataclass
class ShohizeiInput:
    company_name: str
    start: date
    end: date
    method: str = 'general'  # general 原則課税 | simplified 簡易課税 | niwari 2割特例
    accounting: str = 'exclusive'  # exclusive 税抜経理 | inclusive 税込経理
    sales_calc: str = 'warimodoshi'  # warimodoshi 割戻し | tsumiage 積上げ
    purchase_calc: str = 'warimodoshi'  # warimodoshi 割戻し | invoice 請求書積上げ | ledger 帳簿積上げ
    ledger_rounding: str = 'floor'  # 帳簿積上げの1円未満：floor 切捨て | half_up 四捨五入
    allocation: str = ''  # '' 自動（有利な方を候補）| individual 個別対応 | proportional 一括比例配分
    lines: list[TaxLine] = field(default_factory=list)
    interim_national: int = 0  # 中間納付税額
    interim_local: int = 0  # 中間納付譲渡割額
    niwari: NiwariAnswers = field(default_factory=NiwariAnswers)
    simplified_base_period_sales: Yen = None  # 簡易課税：基準期間の課税売上高
    simplified_choice: Optional[str] = None  # 簡易課税：人が選んだみなし仕入率の計算方法（候補の名前）。None なら最も有利な候補を仮に使い要確認
    confirmations: Confirmations = field(default_factory=Confirmations)
    # 帳簿の仮受消費税・仮払消費税（税抜経理の決算整理の候補に使う）
    book_output_tax: Yen = None
    book_input_tax: Yen = None
    book_interim_paid: Yen = None  # 中間納付を仮払税金等で処理した額
