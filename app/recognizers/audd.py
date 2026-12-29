"""AudD: playing songs only. https://docs.audd.io/"""
from __future__ import annotations

import httpx

from .base import Candidate, Mode, RecognizerError, year_of

URL = "https://api.audd.io/"


class AudD:
    name = "audd"
    modes = frozenset({"listen"})
    uses_quota = True

    def __init__(self, token: str, client: httpx.AsyncClient):
        self.token, self.client = token, client

    async def identify(self, wav: bytes, mode: Mode) -> list[Candidate]:
        try:
            r = await self.client.post(
                URL,
                data={"api_token": self.token, "return": "apple_music,spotify"},
                files={"file": ("clip.wav", wav, "audio/wav")},
            )
            body = r.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise RecognizerError("service_down", "Couldn't reach the song service. Check the server's internet connection and try again.") from exc

        if body.get("status") != "success":
            code = (body.get("error") or {}).get("error_code")
            if code == 901 or code == 902:
                raise RecognizerError("quota", "The free song lookups are used up for now. Try again tomorrow, or add your own AudD token.")
            if code == 900:
                raise RecognizerError("bad_key", "AudD didn't accept the token in the server's .env file.")
            if code == 300:  # audio could not be fingerprinted
                return []
            raise RecognizerError("service_error", f"The song service reported a problem (AudD code {code}).")

        song = body.get("result")
        if not song:
            return []
        apple, spotify = song.get("apple_music") or {}, song.get("spotify") or {}
        art = None
        if url := (apple.get("artwork") or {}).get("url"):
            art = url.replace("{w}", "600").replace("{h}", "600")
        elif images := (spotify.get("album") or {}).get("images"):
            art = images[0].get("url")
        links = {
            "apple_music": apple.get("url"),
            "spotify": (spotify.get("external_urls") or {}).get("spotify"),
        }
        return [Candidate(
            title=song.get("title") or "Unknown title",
            artist=song.get("artist") or "Unknown artist",
            album=song.get("album") or None,
            year=year_of(song.get("release_date")),
            art_url=art,
            links={k: v for k, v in links.items() if v},
            heard_at=song.get("timecode") or None,
        )]
