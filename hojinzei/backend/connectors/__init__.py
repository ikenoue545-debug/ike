"""会計ソフトとの連携（取込と出力）。freee は公式 API（GET のみ）と CSV、TKC は CSV。

どの取込も、標準形（standard.py の LedgerSnapshot・PayrollSnapshot）に揃えてから計算に渡す。
"""
