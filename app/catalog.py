"""Song details, search and charts from Apple's free, keyless services.
Only text is sent (titles, artists, search words, a country code), never audio."""
from __future__ import annotations

import asyncio
import re
import time

import httpx

from .artwork import ITUNES, same_song
from .recognizers.base import Candidate, year_of

LOOKUP = "https://itunes.apple.com/lookup"
CHARTS = "https://rss.marketingtools.apple.com/api/v2/{country}/music/most-played/50/songs.json"
KEEP_SECONDS, KEEP_ITEMS = 6 * 3600, 300


class CatalogError(Exception):
    pass


class Catalog:
    def __init__(self, client: httpx.AsyncClient):
        self.client = client
        self.saved: dict[str, tuple[float, dict]] = {}

    async def _get(self, url: str, **params) -> dict:
        key = str(httpx.URL(url, params=params))
        hit = self.saved.get(key)
        if hit and time.monotonic() - hit[0] < KEEP_SECONDS:
            return hit[1]
        try:
            for wait in (0.4, 1.0, None):  # Apple now and then refuses one request, then accepts the next
                r = await self.client.get(url, params=params, timeout=8, follow_redirects=True)
                if r.status_code not in (403, 429, 500, 502, 503) or wait is None:
                    break
                await asyncio.sleep(wait)
            r.raise_for_status()
            body = r.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise CatalogError from exc
        if len(self.saved) >= KEEP_ITEMS:
            self.saved.pop(next(iter(self.saved)))
        self.saved[key] = (time.monotonic(), body)
        return body

    async def search(self, words: str, limit: int = 25) -> list[Candidate]:
        body = await self._get(ITUNES, term=words, entity="song", limit=limit)
        return [c for c in map(from_itunes, body.get("results", [])) if c]

    async def details(self, title: str, artist: str) -> tuple[Candidate | None, list[Candidate]]:
        """The song itself, and other songs by the same artist."""
        body = await self._get(ITUNES, term=f"{title} {artist}", entity="song", limit=10)
        wanted = Candidate(title=title, artist=artist)
        row = next((r for r in body.get("results", []) if same_song(wanted, r)), None)
        if not row:
            return None, []
        more: list[Candidate] = []
        if row.get("artistId"):
            try:
                found = await self._get(LOOKUP, id=row["artistId"], entity="song", limit=20)
            except CatalogError:
                found = {}
            seen = {title.casefold()}
            for c in map(from_itunes, found.get("results", [])):
                if c and c.title.casefold() not in seen:
                    seen.add(c.title.casefold())
                    more.append(c)
        return from_itunes(row), more[:12]

    async def charts(self, country: str) -> list[Candidate]:
        body = await self._get(CHARTS.format(country=country))
        return [Candidate(
            title=r["name"], artist=r.get("artistName") or "", year=year_of(r.get("releaseDate")),
            art_url=big(r.get("artworkUrl100")), links={"apple_music": r["url"]} if r.get("url") else {},
        ) for r in (body.get("feed") or {}).get("results", []) if r.get("name")]


def big(url: str | None) -> str | None:
    return re.sub(r"/100x100bb\.", "/600x600bb.", url) if url else None


def from_itunes(row: dict) -> Candidate | None:
    if row.get("wrapperType") != "track" or row.get("kind") != "song" or not row.get("trackName"):
        return None
    return Candidate(
        title=row["trackName"], artist=row.get("artistName") or "", album=row.get("collectionName"),
        year=year_of(row.get("releaseDate")), art_url=big(row.get("artworkUrl100")),
        links={"apple_music": row["trackViewUrl"]} if row.get("trackViewUrl") else {},
        genre=row.get("primaryGenreName"), preview_url=row.get("previewUrl"),
        seconds=round(row["trackTimeMillis"] / 1000) if row.get("trackTimeMillis") else None,
    )
