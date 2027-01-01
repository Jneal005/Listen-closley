"""Song details, search and charts from Apple's free, keyless services.
Only text is sent (titles, artists, search words, a country code), never audio."""
from __future__ import annotations

import asyncio
import html
import re
import random
import time
import unicodedata

import httpx

from .artwork import ITUNES, same_song
from .recognizers.base import Candidate, year_of

LOOKUP = "https://itunes.apple.com/lookup"
CHARTS = "https://rss.marketingtools.apple.com/api/v2/{country}/music/most-played/50/songs.json"
GENRE_CHART = "https://itunes.apple.com/{country}/rss/topsongs/limit=50/genre={genre}/json"
SHOWS = "https://itunes.apple.com/{country}/rss/toppodcasts/limit=50{genre}/json"
UNFIT = re.compile(r"\b(live|karaoke|christmas|interview|commentary|demo|medley)\b", re.I)
KEEP_SECONDS, KEEP_ITEMS = 6 * 3600, 300


def plain(text: str) -> str:
    """Lower case and without accents, for comparing with what someone typed."""
    return "".join(c for c in unicodedata.normalize("NFD", text) if not unicodedata.combining(c)).casefold()


class CatalogError(Exception):
    pass


class Catalog:
    def __init__(self, client: httpx.AsyncClient):
        self.client = client
        self.saved: dict[str, tuple[float, dict]] = {}

    async def _get(self, url: str, patient: bool = True, keep: bool = True, **params) -> dict:
        key = str(httpx.URL(url, params=params))
        hit = self.saved.get(key)
        if hit and time.monotonic() - hit[0] < KEEP_SECONDS:
            return hit[1]
        try:
            for wait in (0.4, 1.0, 2.0, None) if patient else (None,):  # Apple now and then refuses one request, then accepts the next
                r = await self.client.get(url, params=params, timeout=8, follow_redirects=True)
                if r.status_code not in (403, 429, 500, 502, 503) or wait is None:
                    break
                await asyncio.sleep(wait)
            r.raise_for_status()
            body = r.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise CatalogError from exc
        if not keep:
            return body
        if len(self.saved) >= KEEP_ITEMS:
            self.saved.pop(next(iter(self.saved)))
        self.saved[key] = (time.monotonic(), body)
        return body

    async def search(self, words: str, limit: int = 25) -> list[Candidate]:
        body = await self._get(ITUNES, term=words, entity="song", limit=limit)
        return [c for c in map(from_itunes, body.get("results", [])) if c]

    async def suggest(self, words: str) -> dict:
        """Songs and artists for words that are still being typed. One request, the same one a full search makes, so that is then ready."""
        body = await self._get(ITUNES, patient=False, term=words, entity="song", limit=25)
        songs = list({(c.title.casefold(), c.artist.casefold()): c for c in reversed([c for c in map(from_itunes, body.get("results", [])) if c])}.values())[::-1]
        start = re.compile(r"(?:^|\W)" + re.escape(plain(words).strip()))
        # "A & B" carries only one artist's number, so it is left out.
        artists: dict[int, str] = {}
        for c in songs:
            if c.artist_id and (not re.search("[,&]", c.artist) or re.search("[,&]", words)) and start.search(plain(c.artist)) and len(c.artist) < len(artists.get(c.artist_id, c.artist + " ")):
                artists[c.artist_id] = c.artist
        return {"songs": songs[:8], "artists": [{"id": i, "name": n} for i, n in artists.items()][:3]}

    async def details(self, title: str, artist: str, brief: bool = False) -> tuple[Candidate | None, list[Candidate]]:
        """The song itself, and other songs by the same artist (left out if brief, which saves a request)."""
        body = await self._get(ITUNES, term=f"{title} {artist}", entity="song", limit=10)
        wanted = Candidate(title=title, artist=artist)
        row = next((r for r in body.get("results", []) if same_song(wanted, r)), None)
        if not row:
            return None, []
        more: list[Candidate] = []
        if row.get("artistId") and not brief:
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

    async def find_artists(self, words: str, limit: int = 25) -> list[dict]:
        body = await self._get(ITUNES, term=words, entity="musicArtist", limit=limit)
        return [{"id": r["artistId"], "name": r["artistName"], "genre": r.get("primaryGenreName")}
                for r in body.get("results", []) if r.get("wrapperType") == "artist" and r.get("artistId")]

    async def find_albums(self, words: str) -> list[dict]:
        body = await self._get(ITUNES, term=words, entity="album", limit=30)
        return albums_in(body, newest_first=False)  # best match first

    async def artist_id(self, name: str) -> int | None:
        """The number for a name. "A & B" or "A, B" falls back to A."""
        for wanted in dict.fromkeys([name, re.split(r"\s*(?:,|&|\bfeat\.?|\bfeaturing\b|\bx\b)\s*", name, flags=re.I)[0]]):
            for a in await self.find_artists(wanted, 10) if wanted else []:
                if a["name"].casefold() == wanted.casefold():
                    return a["id"]
        return None

    async def artist(self, number: int) -> dict | None:
        albums = await self._get(LOOKUP, id=number, entity="album", limit=200)
        who = next((r for r in albums.get("results", []) if r.get("wrapperType") == "artist"), None)
        if not who:
            return None
        try:
            songs = await self._get(LOOKUP, id=number, entity="song", limit=30)
        except CatalogError:
            songs = {}
        unique: dict[str, Candidate] = {}
        for c in map(from_itunes, songs.get("results", [])):
            if c:
                unique.setdefault(c.title.casefold(), c)
        return {"id": number, "name": who["artistName"], "genre": who.get("primaryGenreName"),
                "songs": list(unique.values())[:25], "albums": albums_in(albums)}

    async def album(self, number: int) -> dict | None:
        body = await self._get(LOOKUP, id=number, entity="song", limit=200)
        found = next((a for a in albums_in(body) if a["id"] == number), None)
        if not found:
            return None
        return {**found, "songs": [c for c in map(from_itunes, body["results"]) if c]}

    async def charts(self, country: str) -> list[Candidate]:
        body = await self._get(CHARTS.format(country=country))
        return [Candidate(
            title=r["name"], artist=r.get("artistName") or "", year=year_of(r.get("releaseDate")),
            art_url=big(r.get("artworkUrl100")), links={"apple_music": r["url"]} if r.get("url") else {},
        ) for r in (body.get("feed") or {}).get("results", []) if r.get("name")]

    async def genre_chart(self, country: str, genre: int) -> list[Candidate]:
        entries = ((await self._get(GENRE_CHART.format(country=country, genre=genre))).get("feed") or {}).get("entry") or []
        try:
            songs = [from_feed(e) for e in (entries if isinstance(entries, list) else [entries])]
        except (KeyError, TypeError) as exc:
            raise CatalogError from exc
        # Christmas songs fill every style's chart in December.
        return list({(c.title.casefold(), c.artist.casefold()): c for c in reversed(songs) if c.genre != "Holiday"}.values())[::-1]

    async def top_shows(self, country: str, genre: int | None) -> list[dict]:
        entries = ((await self._get(SHOWS.format(country=country, genre=f"/genre={genre}" if genre else ""))).get("feed") or {}).get("entry") or []
        try:
            return [{"id": int(e["id"]["attributes"]["im:id"]), "name": e["im:name"]["label"], "by": (e.get("im:artist") or {}).get("label") or "",
                     "art_url": big((e.get("im:image") or [{}])[-1].get("label"))} for e in (entries if isinstance(entries, list) else [entries])]
        except (KeyError, TypeError, ValueError) as exc:
            raise CatalogError from exc

    async def find_shows(self, words: str, country: str) -> list[dict]:
        body = await self._get(ITUNES, term=words, media="podcast", entity="podcast", limit=40, country=country)
        return [s for s in map(show_from, body.get("results", [])) if s]

    async def show(self, number: int, country: str) -> dict | None:
        """A podcast and its newest episodes. Not kept here: the answers are large, and new episodes should show up soon."""
        results = (await self._get(LOOKUP, keep=False, id=number, entity="podcastEpisode", limit=100, country=country)).get("results", [])
        show = next((s for r in results if r.get("kind") == "podcast" and (s := show_from(r))), None)
        if not show:
            return None
        return {**show, "episodes": [{
            "id": r["trackId"], "title": r["trackName"], "art_url": big(r.get("artworkUrl160")), "date": r.get("releaseDate"), "seconds": (r.get("trackTimeMillis") or 0) // 1000,
            "about": tidy(r.get("description") or ""), "url": re.sub(r"^http://", "https://", r["episodeUrl"]),
        } for r in results if r.get("wrapperType") == "podcastEpisode" and r.get("episodeContentType") == "audio" and r.get("trackId") and r.get("trackName") and re.match(r"https?://", r.get("episodeUrl") or "")]}

    async def mix(self, mix: dict, country: str, day: str) -> list[Candidate]:
        """About 40 songs for one of the playlists in mixes.json: a style's chart, or a pick from a list of artists that changes daily."""
        if mix.get("genre"):
            return (await self.genre_chart(country, mix["genre"]))[:40]
        body = await self._get(LOOKUP, id=",".join(map(str, mix["artists"])), entity="song", limit=15)
        dice, picked, seen, by = random.Random(f"{mix['key']} {day}"), [], set(), {}
        for c in map(from_itunes, body.get("results", [])):
            if not c or c.artist_id not in mix["artists"] or c.genre in ("Holiday", "Christmas") or UNFIT.search(c.title):
                continue
            name = (re.sub(r"[(\[].*", "", c.title).strip().casefold(), c.artist_id)
            if name not in seen:
                seen.add(name)
                by.setdefault(c.artist_id, []).append(c)
        for songs in by.values():
            picked += dice.sample(songs, min(5, len(songs)))
        dice.shuffle(picked)
        return picked


def show_from(r: dict) -> dict | None:
    if not r.get("collectionId") or not r.get("collectionName"):
        return None
    return {"id": r["collectionId"], "name": r["collectionName"], "by": r.get("artistName") or "", "genre": r.get("primaryGenreName"), "art_url": big(r.get("artworkUrl100")), "link": r.get("collectionViewUrl")}


def tidy(text: str) -> str:
    """An episode's description without markup, and not longer than someone would read here."""
    text = re.sub(r"\n{3,}", "\n\n", html.unescape(re.sub(r"<[^>]*>", " ", re.sub(r"(?i)<br\s*/?>|</p>", "\n", text)))).strip()
    return text if len(text) <= 1200 else text[:1200].rsplit(" ", 1)[0] + "…"


def from_feed(e: dict) -> Candidate:
    """One entry of a style's chart, which uses its own layout."""
    links = e.get("link") if isinstance(e.get("link"), list) else [e.get("link") or {}]
    attrs = [x.get("attributes", {}) for x in links]
    album = e.get("im:collection") or {}
    number = lambda node, pattern: int(m[1]) if (m := re.search(pattern, node.get("attributes", {}).get("href", ""))) else None
    page = next((a["href"] for a in attrs if a.get("rel") == "alternate"), None)
    return Candidate(
        title=e["im:name"]["label"], artist=e["im:artist"]["label"], album=(album.get("im:name") or {}).get("label"),
        year=year_of((e.get("im:releaseDate") or {}).get("label")), art_url=big((e.get("im:image") or [{}])[-1].get("label")),
        links={"apple_music": page} if page else {}, genre=e.get("category", {}).get("attributes", {}).get("label"),
        preview_url=next((a["href"] for a in attrs if a.get("rel") == "enclosure"), None),
        artist_id=number(e["im:artist"], r"/artist/[^?]*?(\d+)(?:\?|$)"), album_id=number(album.get("link") or {}, r"/album/[^?]*?(\d+)(?:\?|$)"),
    )


def albums_in(body: dict, newest_first: bool = True) -> list[dict]:
    """One entry per title."""
    out: dict[str, dict] = {}
    for r in body.get("results", []):
        if r.get("wrapperType") != "collection" or not r.get("collectionName"):
            continue
        name = r["collectionName"]
        kind = "single" if name.endswith(" - Single") else "ep" if name.endswith(" - EP") else "album"
        title = re.sub(r" - (Single|EP)$", "", name)
        link = r.get("collectionViewUrl") or ""
        out.setdefault(f"{kind} {title.casefold()} {r.get('artistId')}", {
            "id": r["collectionId"], "title": title, "kind": kind, "artist": r.get("artistName") or "", "artist_id": r.get("artistId"),
            "year": year_of(r.get("releaseDate")), "date": r.get("releaseDate") or "", "art_url": big(r.get("artworkUrl100")),
            "tracks": r.get("trackCount"), "genre": r.get("primaryGenreName"), "url": link if link.startswith("https://") else None,
        })
    return sorted(out.values(), key=lambda a: a["date"], reverse=True) if newest_first else list(out.values())


def big(url: str | None) -> str | None:
    return re.sub(r"/(?:100x100|170x170)bb\.", "/600x600bb.", url) if url else None


def from_itunes(row: dict) -> Candidate | None:
    if row.get("wrapperType") != "track" or row.get("kind") != "song" or not row.get("trackName"):
        return None
    return Candidate(
        title=row["trackName"], artist=row.get("artistName") or "", album=row.get("collectionName"),
        year=year_of(row.get("releaseDate")), art_url=big(row.get("artworkUrl100")),
        links={"apple_music": row["trackViewUrl"]} if row.get("trackViewUrl") else {},
        artist_id=row.get("artistId"), album_id=row.get("collectionId"), track=row.get("trackNumber"),
        genre=row.get("primaryGenreName"), preview_url=row.get("previewUrl"),
        seconds=round(row["trackTimeMillis"] / 1000) if row.get("trackTimeMillis") else None,
    )
