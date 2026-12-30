"""The one interface every recognition service implements."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal, Protocol

Mode = Literal["listen", "hum"]


@dataclass
class Candidate:
    title: str
    artist: str
    album: str | None = None
    year: str | None = None
    art_url: str | None = None
    score: int | None = None  # 0 to 100, or None when the service gives no score
    links: dict[str, str] = field(default_factory=dict)  # spotify, youtube, apple_music
    genre: str | None = None
    seconds: int | None = None
    preview_url: str | None = None
    artist_id: int | None = None  # Apple catalogue numbers, for artist and album pages
    album_id: int | None = None
    track: int | None = None
    rough_name: bool = False  # the name lacks punctuation, so take Apple's spelling when found
    heard_at: str | None = None  # how far into the song the clip was, such as "01:23"


class RecognizerError(Exception):
    """Something the user should hear about, already in plain language."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


class Recognizer(Protocol):
    name: str
    modes: frozenset[str]
    uses_quota: bool

    async def identify(self, wav: bytes, mode: Mode) -> list[Candidate]:
        """Best match first. An empty list means no match."""
        ...


def year_of(date: object) -> str | None:
    text = str(date or "")[:4]
    return text if len(text) == 4 and text.isdigit() and text != "0000" else None
