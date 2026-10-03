from pathlib import Path

from pydantic import PostgresDsn
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: PostgresDsn
    pwa_origin: str = "http://localhost:3000"
    media_root: Path = Path("./data/media")
    auth_key_dir: Path | None = None
    jwt_issuer: str = "vscout"
    jwt_audience: str = "vscout"
    trust_caddy_client_ip: bool = False
