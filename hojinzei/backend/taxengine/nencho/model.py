"""年末調整の入力。扶養控除等申告書・配偶者控除等申告書・保険料控除申告書・賃金台帳に対応する。"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Optional

from ..money import Yen


@dataclass
class Payment:
    """給与・賞与の1回分（賃金台帳）。"""
    paid_on: date
    kind: str  # salary 給与 | bonus 賞与
    gross: int  # 課税支給額（非課税の通勤手当などを除く）
    social_insurance: int = 0  # 給与から差し引いた社会保険料（健康・介護・厚生年金・雇用）
    tax_withheld: int = 0  # 源泉徴収税額


@dataclass
class PriorJob:
    """前職分（前職の源泉徴収票）。"""
    payer: str
    gross: int
    social_insurance: int
    tax_withheld: int
    has_slip: bool = True  # 源泉徴収票がある


@dataclass
class Dependent:
    """扶養親族等（扶養控除等申告書・特定親族特別控除申告書）。"""
    name: str
    relation: str  # 子・父・母 など
    birth: date
    income: Yen  # 合計所得金額の見積額（None＝未記入）
    cohabit: bool = True  # 同居
    disability: str = ''  # '' | general 障害者 | special 特別障害者
    resident: bool = True  # 居住者
    lineal_ascendant: bool = False  # 本人又は配偶者の直系尊属（同居老親等の判定）
    nonresident_proof: Optional[str] = None  # 非居住者の親族：study 留学 | disabled 障害者 | remit38 38万円以上の送金 | None
    single_parent_child: bool = False  # ひとり親の対象の子


@dataclass
class Spouse:
    name: str
    birth: date
    income: Yen  # 合計所得金額の見積額
    disability: str = ''
    cohabit: bool = True
    resident: bool = True


@dataclass
class SelfStatus:
    disability: str = ''  # '' | general | special
    widow: bool = False  # 寡婦
    single_parent: bool = False  # ひとり親
    working_student: bool = False  # 勤労学生
    student_non_work_income: int = 0  # 勤労学生：給与所得等以外の所得（10万円以下が要件）


@dataclass
class Insurance:
    """保険料控除申告書（証明書の金額）。"""
    life_new_general: int = 0
    life_old_general: int = 0
    life_new_care: int = 0  # 介護医療保険料
    life_new_pension: int = 0
    life_old_pension: int = 0
    quake: int = 0  # 地震保険料
    quake_old_long_term: int = 0  # 旧長期損害保険料
    social_declared: int = 0  # 本人が支払った社会保険料（国民年金など）
    small_business_mutual: int = 0  # 小規模企業共済等掛金（iDeCo を含む）
    certificate_missing: list[str] = field(default_factory=list)  # 証明書がない項目


@dataclass
class Employee:
    code: str  # 社員番号
    name: str
    birth: date
    tax_column: str = 'kou'  # kou 甲欄 | otsu 乙欄
    resident: bool = True
    payments: list[Payment] = field(default_factory=list)
    prior_jobs: list[PriorJob] = field(default_factory=list)
    other_income: Yen = 0  # 給与所得以外の合計所得金額の見積額
    self_status: SelfStatus = field(default_factory=SelfStatus)
    spouse: Optional[Spouse] = None
    dependents: list[Dependent] = field(default_factory=list)
    insurance: Insurance = field(default_factory=Insurance)
    housing_loan_credit: int = 0  # 住宅借入金等特別控除額（申告書の「年末調整で控除する額」）
    housing_loan_first_year: bool = False  # 初年度（確定申告が必要。年末調整では控除しない）
    joined_on: Optional[date] = None
    left_on: Optional[date] = None  # 年の途中の退職（年末調整の対象外になることが多い）
    flags: list[dict] = field(default_factory=list)  # 読み取りの自信がない箇所など {"item":..., "reason":...}


@dataclass
class NenchoInput:
    year: int
    employer: str
    employees: list[Employee] = field(default_factory=list)
    run_on: Optional[date] = None  # 年末調整を行う日（12月1日以後が前提）
