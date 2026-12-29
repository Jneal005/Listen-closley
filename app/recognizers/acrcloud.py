"""ACRCloud: playing songs and humming.
https://docs.acrcloud.com/reference/identification-api/identification-api"""
from __future__ import annotations

import base64
import hashlib
import hmac
import time

import httpx

from .base import Candidate, Mode, RecognizerError, year_of

PATH = "/v1/identify"
NO_RESULT = {1001, 2004}  # nothing found; clip could not be fingerprinted


def sign(key: str, secret: str, timestamp: str) -> str:
    text = "\n".join(["POST", PATH, key, "audio", "1", timestamp])
    return base64.b64encode(hmac.new(secret.encode(), text.encode(), hashlib.sha1).digest()).decode()


def clock(ms: object) -> str | None:
    return f"{int(ms) // 60000:02}:{int(ms) // 1000 % 60:02}" if isinstance(ms, (int, float)) and ms > 0 else None


class ACRCloud:
    name = "acrcloud"
    modes = frozenset({"listen", "hum"})
    uses_quota = True

    def __init__(self, host: str, key: str, secret: str, client: httpx.AsyncClient):
        self.host, self.key, self.secret, self.client = host, key, secret, client

    async def identify(self, wav: bytes, mode: Mode) -> list[Candidate]:
        timestamp = str(int(time.time()))
        try:
            r = await self.client.post(
                f"https://{self.host}{PATH}",
                data={
                    "access_key": self.key,
                    "sample_bytes": str(len(wav)),
                    "timestamp": timestamp,
                    "signature": sign(self.key, self.secret, timestamp),
                    "data_type": "audio",
                    "signature_version": "1",
                },
                files={"sample": ("clip.wav", wav, "audio/wav")},
            )
            body = r.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise RecognizerError("service_down", "Couldn't reach the song service. Check the server's internet connection and try again.") from exc

        code = (body.get("status") or {}).get("code")
        if code in NO_RESULT:
            return []
        if code in (3003, 3015):
            raise RecognizerError("quota", "The ACRCloud lookup limit has been reached. Try again later or check the plan in its console.")
        if code in (3001, 3014):
            raise RecognizerError("bad_key", "ACRCloud didn't accept the keys in the server's .env file.")
        if code != 0:
            raise RecognizerError("service_error", f"The song service reported a problem (ACRCloud code {code}).")

        found = (body.get("metadata") or {}).get("humming" if mode == "hum" else "music") or []
        songs = [self._candidate(item, mode) for item in found]
        songs.sort(key=lambda c: c.score or 0, reverse=True)
        unique: dict[tuple[str, str], Candidate] = {}
        for c in songs:  # the same song often appears once per album release
            unique.setdefault((c.title.casefold(), c.artist.casefold()), c)
        return list(unique.values())[: 5 if mode == "hum" else 1]

    @staticmethod
    def _candidate(item: dict, mode: Mode) -> Candidate:
        score = item.get("score")
        if score is not None:
            # Humming scores run from 0 to 1, music scores from 0 to 100.
            score = float(score) * (100 if mode == "hum" else 1)
            score = round(min(100, max(0, score)))
        ext = item.get("external_metadata") or {}

        def first(value):  # some entries are a list of releases
            return (value[0] if value else {}) if isinstance(value, list) else (value or {})

        links = {}
        if track := (first(ext.get("spotify")).get("track") or {}).get("id"):
            links["spotify"] = f"https://open.spotify.com/track/{track}"
        if vid := first(ext.get("youtube")).get("vid"):
            links["youtube"] = f"https://www.youtube.com/watch?v={vid}"
        return Candidate(
            title=item.get("title") or "Unknown title",
            artist=", ".join(a["name"] for a in item.get("artists") or [] if a.get("name")) or "Unknown artist",
            album=(item.get("album") or {}).get("name"),
            year=year_of(item.get("release_date")),
            score=score,
            links=links,
            heard_at=clock(item.get("play_offset_ms")) if mode == "listen" else None,
        )
