from pathlib import Path

from pydantic import Field, PostgresDsn, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from semver import Version


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: PostgresDsn
    pwa_origin: str = "http://localhost:3000"
    media_root: Path = Path("./data/media")
    auth_key_dir: Path | None = None
    tba_api_key: SecretStr | None = None
    jwt_issuer: str = "vscout"
    jwt_audience: str = "vscout"
    min_client_version: str = Field(default="2.0.0-alpha.0", max_length=128)

    @field_validator("min_client_version")
    @classmethod
    def valid_minimum(cls, value):
        Version.parse(value)
        return value
