"""Settings, read from .env on the server only."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class Settings:
    app_name: str = "Refrain"
    listen_services: str = "auto"
    hum_services: str = "auto"
    audd_token: str = "test"
    acr_host: str = ""
    acr_key: str = ""
    acr_secret: str = ""
    daily_limit: int = 100
    artwork_lookup: bool = True
    passcode: str = ""
    hosted: bool = False  # on the public internet, so a passcode is required
    data_dir: Path = ROOT / "data"

    @property
    def acr_ready(self) -> bool:
        return bool(self.acr_host and self.acr_key and self.acr_secret)


def load_settings() -> Settings:
    load_dotenv(ROOT / ".env")

    def get(name: str, default: str = "") -> str:
        return os.getenv(name, default).strip()

    hosted = bool(os.getenv("VERCEL"))
    return Settings(
        app_name=get("APP_NAME") or "Refrain",
        listen_services=get("LISTEN_SERVICES") or "auto",
        hum_services=get("HUM_SERVICES") or "auto",
        audd_token=get("AUDD_API_TOKEN", "test"),
        acr_host=get("ACRCLOUD_HOST").removeprefix("https://").strip("/"),
        acr_key=get("ACRCLOUD_ACCESS_KEY"),
        acr_secret=get("ACRCLOUD_ACCESS_SECRET"),
        daily_limit=int(get("DAILY_LOOKUP_LIMIT") or 100),
        artwork_lookup=get("ARTWORK_LOOKUP", "on").lower() not in ("off", "0", "false", "no"),
        passcode=get("APP_PASSCODE"),
        hosted=hosted,
        # Vercel only allows writing to its temporary folder.
        data_dir=Path(get("DATA_DIR") or ("/tmp/refrain" if hosted else ROOT / "data")),
    )
