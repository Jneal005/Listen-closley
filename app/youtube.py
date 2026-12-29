"""Finds the YouTube video for a song. Needs a free key, which stays on the server.
Only used so the browser can show YouTube's own player; nothing is downloaded."""
from __future__ import annotations

import html
import re
import time

import httpx

SEARCH = "https://www.googleapis.com/youtube/v3/search"
KEEP_SECONDS, KEEP_ITEMS = 24 * 3600, 1000
UNWANTED = ("cover", "karaoke", "instrumental", "live", "reaction", "remix", "sped up", "slowed", "nightcore", "8d", "tutorial", "lesson")


class YouTubeError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


class YouTube:
    def __init__(self, client: httpx.AsyncClient, key: str):
        self.client, self.key = client, key
        self.saved: dict[tuple[str, str], tuple[float, list[str]]] = {}

    async def find(self, title: str, artist: str) -> list[str]:
        """Video ids, best first."""
        about = (title.casefold(), artist.casefold())
        hit = self.saved.get(about)
        if hit and time.monotonic() - hit[0] < KEEP_SECONDS:
            return hit[1]
        try:
            r = await self.client.get(SEARCH, timeout=10, headers={"X-Goog-Api-Key": self.key}, params={
                "part": "snippet", "type": "video", "videoEmbeddable": "true", "videoCategoryId": "10", "maxResults": 8, "q": f"{artist} {title}"})
            body = r.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise YouTubeError("youtube_down", "YouTube isn't answering right now. Try again in a minute.") from exc
        if r.status_code != 200:
            reasons = {e.get("reason") for e in (body.get("error") or {}).get("errors", [])}
            if r.status_code == 429 or reasons & {"quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"}:
                raise YouTubeError("youtube_limit", "Today's 100 free YouTube searches are used up. Songs that were already found still play.")
            raise YouTubeError("youtube_key", "YouTube didn't accept the server's key.")
        found = [(rank(v["snippet"], title, artist), i, v["id"]["videoId"])
                 for i, v in enumerate(body.get("items", [])) if v.get("id", {}).get("videoId") and v.get("snippet")]
        ids = [video for _, _, video in sorted(found)][:4]
        if len(self.saved) >= KEEP_ITEMS:
            self.saved.pop(next(iter(self.saved)))
        self.saved[about] = (time.monotonic(), ids)
        return ids


def rank(snippet: dict, title: str, artist: str) -> int:
    """Lower is better: the right words, from the artist's own channel, and not a cover or live version."""
    words = lambda s: re.sub(r"[^\w]+", " ", html.unescape(s or "").casefold()).strip()
    name, channel = words(snippet.get("title")), words(snippet.get("channelTitle"))
    wanted, who = words(re.sub(r"[(\[].*?[)\]]", "", title)), words(re.split(r",|&|feat", artist)[0])
    points = 0 if wanted in name else 6
    points += 0 if who and (who in channel or who.replace(" ", "") in channel.replace(" ", "")) else 2 if who in name else 5
    return points + sum(4 for w in UNWANTED if re.search(rf"\b{w}\b", name) and w not in words(title))
