"""Fills in missing art, year and links by title and artist. No audio is sent."""
from __future__ import annotations

import asyncio
import re
from urllib.parse import quote_plus, quote

import httpx

from .recognizers.base import Candidate, year_of

ITUNES = "https://itunes.apple.com/search"


def _plain(text: str) -> str:
    text = re.sub(r"[\(\[].*?[\)\]]| - .*$|\bfeat\..*$", " ", re.sub(r"['\u2019]", "", text.casefold()))
    return " ".join(re.findall(r"\w+", text))


def same_song(c: Candidate, row: dict) -> bool:
    title, other = _plain(c.title), _plain(row.get("trackName") or "")
    ours, theirs = set(_plain(c.artist).split()), set(_plain(row.get("artistName") or "").split())
    if not title or title != other or not ours or not theirs:
        return False
    return len(ours & theirs) >= 0.5 * min(len(ours), len(theirs))


async def _fill(c: Candidate, client: httpx.AsyncClient) -> None:
    if c.art_url and c.year and "apple_music" in c.links:
        return
    try:
        r = await client.get(ITUNES, params={"term": f"{c.title} {c.artist}", "entity": "song", "limit": 10}, timeout=4)
        rows = r.json().get("results", [])
    except (httpx.HTTPError, ValueError, AttributeError):
        return  # art is a nicety; the match still stands
    row = next((x for x in rows if same_song(c, x)), None)
    if not row:
        return
    if c.rough_name:
        c.title = re.sub(r"\s*[\(\[][^\)\]]*(remaster|version|mix|mono|stereo)[^\)\]]*[\)\]]| - .*$", "", row["trackName"], flags=re.I) or c.title
        c.artist = row["artistName"]
    if not c.art_url and row.get("artworkUrl100"):
        c.art_url = row["artworkUrl100"].replace("100x100", "600x600")
    c.album = c.album or row.get("collectionName")
    c.year = c.year or year_of(row.get("releaseDate"))
    if row.get("trackViewUrl"):
        c.links.setdefault("apple_music", row["trackViewUrl"])


async def fill_missing(songs: list[Candidate], client: httpx.AsyncClient) -> None:
    await asyncio.gather(*(_fill(c, client) for c in songs))


def present(c: Candidate) -> dict:
    """What the browser receives. A link we don't have becomes a search link."""
    q = f"{c.title} {c.artist}"
    search = {
        "spotify": f"https://open.spotify.com/search/{quote(q, safe='')}",
        "youtube": f"https://www.youtube.com/results?search_query={quote_plus(q)}",
        "apple_music": f"https://music.apple.com/us/search?term={quote_plus(q)}",
    }

    def https(url):
        return url if isinstance(url, str) and url.startswith("https://") else None

    return {
        "title": c.title, "artist": c.artist, "album": c.album, "year": c.year,
        "art_url": https(c.art_url), "score": c.score, "genre": c.genre, "seconds": c.seconds,
        "preview_url": https(c.preview_url), "heard_at": c.heard_at,
        "artist_id": c.artist_id, "album_id": c.album_id, "track": c.track,
        "links": {k: {"url": https(c.links.get(k)) or v, "direct": bool(https(c.links.get(k)))} for k, v in search.items()},
    }
