"""年末調整の計算（所得税法第190条）。DB・HTTP に依存しない。

金額は整数円。None は「未確定」（資料がない）で、0円とは区別する。
個人番号（マイナンバー）は入力にも出力にも持たない。
"""
from .model import (Dependent, Employee, Insurance, NenchoInput, Payment, PriorJob, SelfStatus, Spouse)  # noqa: F401
from .engine import compute_employee, compute_nencho  # noqa: F401
