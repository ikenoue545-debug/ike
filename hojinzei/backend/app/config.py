"""設定（環境変数）。"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]


@dataclass(frozen=True)
class Settings:
    database_url: str
    data_dir: Path
    env: str  # dev | test | prod
    token_hours: int
    max_upload_mb: int
    seed_demo: bool
    seed_users_only: bool = False  # デモの会社は入れず、デモ用の利用者だけ作る（個人利用の初回起動）
    office_dir: Path | None = None  # 事務所の自動運転の登録簿（登録簿.json）と置き場所のフォルダ（設計書 07 U1）

    @property
    def is_dev(self) -> bool:
        return self.env in ('dev', 'test')


def load_settings() -> Settings:
    env = os.environ.get('HOJINZEI_ENV', 'dev')
    if env not in ('dev', 'test', 'prod'):
        # 書き間違い（production など）で本番の安全策（専門家レビュー未了で承認不可など）が外れないよう、起動を止める
        raise RuntimeError(f'HOJINZEI_ENV は dev・test・prod のどれかにしてください（いま：{env}）')
    return Settings(
        database_url=os.environ.get('DATABASE_URL', f'sqlite:///{BACKEND_DIR / "hojinzei-dev.db"}'),
        data_dir=Path(os.environ.get('HOJINZEI_DATA_DIR', BACKEND_DIR / 'data')),
        env=env,
        token_hours=int(os.environ.get('HOJINZEI_TOKEN_HOURS', '12')),
        max_upload_mb=int(os.environ.get('HOJINZEI_MAX_UPLOAD_MB', '20')),
        seed_demo=os.environ.get('HOJINZEI_SEED_DEMO', '1' if env == 'dev' else '0') == '1',
        seed_users_only=os.environ.get('HOJINZEI_SEED_USERS_ONLY', '0') == '1',
        office_dir=Path(os.environ['HOJINZEI_OFFICE_DIR']) if os.environ.get('HOJINZEI_OFFICE_DIR') else None,
    )


settings = load_settings()
