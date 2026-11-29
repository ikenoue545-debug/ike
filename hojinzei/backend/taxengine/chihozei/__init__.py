"""地方税（法人住民税・事業税・特別法人事業税）の計算。1つの都道府県・市町村だけに事務所がある、外形標準課税の対象外の普通法人。"""
from .engine import LocalRates, LocalTaxInput, LocalTaxResult, compute_local_tax  # noqa: F401
