"""Settings, read from .env on the server only."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class Settings:
    app_name: str = "Listen"
    listen_services: str = "auto"
    hum_services: str = "auto"
    audd_token: str = "test"
    acr_host: str = ""
    acr_key: str = ""
    acr_secret: str = ""
    youtube_key: str = ""
    daily_limit: int = 100
    artwork_lookup: bool = True
    passcode: str = ""
    database_url: str = ""
    google_id: str = ""
    google_secret: str = ""
    mail_address: str = ""
    mail_password: str = ""
    mail_user: str = ""  # only if it differs from the address
    mail_host: str = "smtp.gmail.com"
    mail_port: int = 465
    site: str = ""
    data_dir: Path = ROOT / "data"

    @property
    def accounts_ready(self) -> bool:
        return bool(self.database_url and self.signin)

    @property
    def signin(self) -> list[str]:
        """The ways to sign in that are set up."""
        google, email = self.google_id and self.google_secret, self.mail_address and self.mail_password
        return ["google"] * bool(google) + ["email"] * bool(email)

    @property
    def acr_ready(self) -> bool:
        return bool(self.acr_host and self.acr_key and self.acr_secret)


def load_settings() -> Settings:
    load_dotenv(ROOT / ".env")

    def get(name: str, default: str = "") -> str:
        return os.getenv(name, default).strip()

    hosted = bool(os.getenv("VERCEL"))
    return Settings(
        app_name=get("APP_NAME") or "Listen",
        listen_services=get("LISTEN_SERVICES") or "auto",
        hum_services=get("HUM_SERVICES") or "auto",
        audd_token=get("AUDD_API_TOKEN", "test"),
        acr_host=get("ACRCLOUD_HOST").removeprefix("https://").strip("/"),
        acr_key=get("ACRCLOUD_ACCESS_KEY"),
        acr_secret=get("ACRCLOUD_ACCESS_SECRET"),
        youtube_key=get("YOUTUBE_API_KEY"),
        daily_limit=int(get("DAILY_LOOKUP_LIMIT") or 100),
        artwork_lookup=get("ARTWORK_LOOKUP", "on").lower() not in ("off", "0", "false", "no"),
        passcode=get("APP_PASSCODE"),
        database_url=get("DATABASE_URL"),
        google_id=get("GOOGLE_CLIENT_ID"),
        google_secret=get("GOOGLE_CLIENT_SECRET"),
        mail_address=get("MAIL_ADDRESS"),
        mail_password="".join(get("MAIL_PASSWORD").split()) if "gmail" in (get("MAIL_HOST") or "gmail") else get("MAIL_PASSWORD"),  # Google shows it with spaces
        mail_user=get("MAIL_USER"),
        mail_host=get("MAIL_HOST") or "smtp.gmail.com",
        mail_port=int(get("MAIL_PORT") or 465),
        site=get("SITE_URL").rstrip("/") or (f"https://{get('VERCEL_PROJECT_PRODUCTION_URL')}" if hosted and get("VERCEL_PROJECT_PRODUCTION_URL") else ""),
        # Vercel only allows writing to its temporary folder.
        data_dir=Path(get("DATA_DIR") or ("/tmp/listen" if hosted else ROOT / "data")),
    )
