"""Finds the YouTube video for a song. Needs a free key, which stays on the server.
Only used so the browser can show YouTube's own player; nothing is downloaded."""
from __future__ import annotations

import html
import re
import time
from dataclasses import replace

import httpx

from .catalog import Catalog, CatalogError
from .recognizers.base import Candidate

WATCH, OEMBED = "https://www.youtube.com/watch?v=", "https://www.youtube.com/oembed"
SEARCH = "https://www.googleapis.com/youtube/v3/search"
KEEP_SECONDS, KEEP_ITEMS = 24 * 3600, 1000
UNWANTED = ("cover", "karaoke", "instrumental", "live", "reaction", "remix", "sped up", "slowed", "nightcore", "8d", "tutorial", "lesson")


class YouTubeError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


def words_in(text: str | None) -> str:
    return re.sub(r"[^\w]+", " ", html.unescape(text or "").casefold()).strip()


def altered(name: str, title: str) -> bool:
    """True for a cover, live or remixed version of a song that isn't called that."""
    return any(re.search(rf"\b{w}\b", words_in(name)) and w not in words_in(title) for w in UNWANTED)


def split_name(name: str, channel: str) -> tuple[str, str]:
    """Title and artist from a video's name, such as "Ann - Hey (Official Video)"."""
    noise = r"official|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|mv|m/v"
    name = re.sub(rf"\s*[(\[][^)\]]*\b(?:{noise})\b[^)\]]*[)\]]", "", html.unescape(name), flags=re.I)
    name = re.sub(r"\s+official (?:music |lyric |hd )?(?:video|audio)\s*$", "", name, flags=re.I).strip()
    name = re.sub(r"\s+(?:ft|feat|featuring)\b\.?\s[^-–—|]*$", "", name, flags=re.I)
    topic = channel.endswith(" - Topic")
    parts = [name] if topic else re.split(r"\s+[-–—|]\s+", name, maxsplit=1)
    if len(parts) == 2 and all(parts):
        return parts[1].strip(" \"“”'"), parts[0].strip()
    return name.strip(" \"“”") or "YouTube video", re.sub(r"( - Topic|VEVO)$", "", channel).strip()


async def song_from_video(client: httpx.AsyncClient, catalog: Catalog, video: str) -> Candidate:
    """What a pasted link is. YouTube's public oEmbed page needs no key."""
    try:
        r = await client.get(OEMBED, params={"format": "json", "url": WATCH + video}, timeout=10)
        if r.status_code in (401, 403):
            raise YouTubeError("youtube_blocked", "That video is private, or its owner doesn't let other apps play it. Try another video of the song.")
        if r.status_code in (400, 404):
            raise YouTubeError("youtube_missing", "YouTube has no video at that link.")
        r.raise_for_status()
        about = r.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise YouTubeError("youtube_down", "YouTube isn't answering right now. Try again in a minute.") from exc
    name, channel = about.get("title") or "", about.get("author_name") or ""
    title, artist = split_name(name, channel)
    song = Candidate(title=title, artist=artist, art_url=f"https://i.ytimg.com/vi/{video}/hqdefault.jpg")
    said = f" {words_in(name)} {words_in(channel)} "
    try:
        for c in await catalog.search(f"{artist} {title}"):
            plain, who = words_in(re.sub(r"[(\[].*?[)\]]", "", c.title)), words_in(re.split(r",|&|feat", c.artist)[0])
            if plain and who and plain in f" {words_in(title)} " and (f" {who} " in said or who.replace(" ", "") in words_in(channel).replace(" ", "")) and not altered(name, c.title):
                song = c
                break
    except CatalogError:
        pass
    return replace(song, links={**song.links, "youtube": WATCH + video})


class YouTube:
    def __init__(self, client: httpx.AsyncClient, key: str):
        self.client, self.key = client, key
        self.saved: dict[str, tuple[float, list]] = {}

    async def find(self, title: str, artist: str) -> list[str]:
        """Video ids, best first."""
        def choose(videos: list[dict]) -> list[str]:
            found = [(rank(v["snippet"], title, artist), i, v["id"]["videoId"]) for i, v in enumerate(videos)]
            return [video for _, _, video in sorted(found)][:4]
        return await self._search(f"{artist} {title}", choose)

    async def instrumental(self, title: str, artist: str) -> list[dict]:
        """Existing versions without vocals, best first. Empty if there's none: a close guess would play the wrong thing."""
        def choose(videos: list[dict]) -> list[dict]:
            ranked = [(instrumental_rank(v["snippet"], title, artist), i) for i, v in enumerate(videos)]
            best = [videos[i] for points, i in sorted(r for r in ranked if r[0] is not None)][:4]
            return [{"id": v["id"]["videoId"], "name": html.unescape(v["snippet"].get("title") or ""), "channel": html.unescape(v["snippet"].get("channelTitle") or "")} for v in best]
        plain = re.sub(r"\s*[(\[].*?[)\]]", "", title).strip() or title
        return await self._search(f"{artist} {plain} instrumental", choose)

    async def lyrics(self, title: str, artist: str) -> list[str]:
        """Videos of the song itself with its words on screen, best first. Empty if none says so."""
        def choose(videos: list[dict]) -> list[str]:
            ranked = [(lyric_rank(v["snippet"], title, artist), i) for i, v in enumerate(videos)]
            return [videos[i]["id"]["videoId"] for _, i in sorted(r for r in ranked if r[0] is not None)][:4]
        plain = re.sub(r"\s*[(\[].*?[)\]]", "", title).strip() or title
        return await self._search(f"{artist} {plain} official lyric video", choose)

    async def _search(self, words: str, choose) -> list:
        about = words.casefold()
        hit = self.saved.get(about)
        if hit and time.monotonic() - hit[0] < KEEP_SECONDS:
            return hit[1]
        try:
            r = await self.client.get(SEARCH, timeout=10, headers={"X-Goog-Api-Key": self.key}, params={
                "part": "snippet", "type": "video", "videoEmbeddable": "true", "videoCategoryId": "10", "maxResults": 8, "q": words})
            body = r.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise YouTubeError("youtube_down", "YouTube isn't answering right now. Try again in a minute.") from exc
        if r.status_code != 200:
            reasons = {e.get("reason") for e in (body.get("error") or {}).get("errors", [])}
            if r.status_code == 429 or reasons & {"quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"}:
                raise YouTubeError("youtube_limit", "Today's 100 free YouTube searches are used up. Songs that were already found still play.")
            raise YouTubeError("youtube_key", "YouTube didn't accept the server's key.")
        ids = choose([v for v in body.get("items", []) if v.get("id", {}).get("videoId") and v.get("snippet")])
        if len(self.saved) >= KEEP_ITEMS:
            self.saved.pop(next(iter(self.saved)))
        self.saved[about] = (time.monotonic(), ids)
        return ids


def rank(snippet: dict, title: str, artist: str) -> int:
    """Lower is better: the right words, from the artist's own channel, and not a cover or live version."""
    words = words_in
    name, channel = words(snippet.get("title")), words(snippet.get("channelTitle"))
    wanted, who = words(re.sub(r"[(\[].*?[)\]]", "", title)), words(re.split(r",|&|feat", artist)[0])
    points = 0 if wanted in name else 6
    points += 0 if who and (who in channel or who.replace(" ", "") in channel.replace(" ", "")) else 2 if who in name else 5
    return points + sum(4 for w in UNWANTED if re.search(rf"\b{w}\b", name) and w not in words(title))


def lyric_rank(snippet: dict, title: str, artist: str) -> int | None:
    """Lower is better. None unless the name says it's this song with lyrics."""
    name = words_in(snippet.get("title"))
    wanted, who = words_in(re.sub(r"[(\[].*?[)\]]", "", title)) or words_in(title), words_in(re.split(r",|&|feat", artist)[0])
    said = f" {name} {words_in(snippet.get('channelTitle'))} "
    if not wanted or f" {wanted} " not in f" {name} " or not re.search(r"\blyrics?\b", name) or (who and f" {who} " not in said and who.replace(" ", "") not in said.replace(" ", "")):
        return None
    if re.search(r"\b(translation|translated|meaning|reaction|karaoke)\b", name):
        return None
    return rank(snippet, title, artist) + (0 if "official" in name else 2)


def instrumental_rank(snippet: dict, title: str, artist: str) -> int | None:
    """Lower is better. None unless the name says it's this song without vocals."""
    name, channel = words_in(snippet.get("title")), words_in(snippet.get("channelTitle"))
    wanted, who = words_in(re.sub(r"[(\[].*?[)\]]", "", title)) or words_in(title), words_in(re.split(r",|&|feat", artist)[0])
    if not wanted or f" {wanted} " not in f" {name} " or not re.search(r"\b(instrumentals?|karaoke|backing track|no vocals|without vocals)\b", name):
        return None
    ours = who and (f" {who} " in f" {name} {channel} " or who.replace(" ", "") in channel.replace(" ", ""))
    if who and not ours and len(wanted.split()) < 3:  # "Hello (Instrumental)" by someone else could be another song
        return None
    points = 0 if re.search(r"\binstrumentals?\b", name) else 3  # karaoke videos often add a guide tune
    points += 0 if who and who.replace(" ", "") in channel.replace(" ", "") else 1 if re.search(r"\bofficial\b", name) else 2
    points += 0 if ours else 3
    asked = words_in(title)
    return points + sum(4 for w in ("cover", "live", "reaction", "remix", "sped up", "slowed", "nightcore", "8d", "tutorial", "lesson", "piano", "guitar", "type beat") if re.search(rf"\b{w}\b", name) and w not in asked)
