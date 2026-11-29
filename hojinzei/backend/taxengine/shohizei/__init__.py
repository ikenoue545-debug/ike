"""消費税・地方消費税（法人の確定申告）の計算。DB・HTTP に依存しない。"""
from .model import Confirmations, NiwariAnswers, ShohizeiInput, TaxLine  # noqa: F401
from .engine import ShohizeiResult, compute_shohizei  # noqa: F401
