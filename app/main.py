from __future__ import annotations

import asyncio
import hashlib
import json
import hmac
import logging
import os
from importlib.util import find_spec
from datetime import date
from typing import Literal
from contextlib import asynccontextmanager
from urllib.parse import unquote

import httpx
from fastapi import FastAPI, Query, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .accounts import router as accounts
from .artwork import fill_missing, present
from .catalog import Catalog, CatalogError
from .audio import BadClip, is_silent, read_wav
from .config import ROOT, Settings, load_settings
from .quota import DailyCap
from .youtube import YouTube, YouTubeError, song_from_video
from .recognizers import Mode, RecognizerError, build_chains

log = logging.getLogger("uvicorn.error")
MAX_BYTES = 4_000_000
MIXES = {m["key"]: m for g in json.loads((ROOT / "static" / "mixes.json").read_text("utf-8"))["groups"] for m in g["mixes"]}
def page_version() -> str:
    """Changes whenever the page does, so an open app can tell that a newer one is online."""
    digest = hashlib.sha256()
    for path in sorted((ROOT / "static").iterdir()):
        digest.update(path.name.encode() + path.read_bytes())
    return digest.hexdigest()[:12]


SECONDS = {"listen": 10, "hum": 13}


def create_app(settings: Settings | None = None, client: httpx.AsyncClient | None = None) -> FastAPI:
    s = settings or load_settings()
    http = client or httpx.AsyncClient(timeout=20)
    chains = build_chains(s, http)
    version = page_version()
    catalog = Catalog(http)
    youtube = YouTube(http, s.youtube_key) if s.youtube_key else None
    cap = DailyCap(s.data_dir / "usage.json", s.daily_limit)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        yield
        await http.aclose()

    app = FastAPI(title=s.app_name, lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' https: data: blob:; media-src data: blob: https:; script-src 'self' 'wasm-unsafe-eval' https://www.youtube.com; "
            "frame-src https://www.youtube-nocookie.com https://www.youtube.com https://embed.music.apple.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        )
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Permissions-Policy"] = "microphone=(self), camera=(), geolocation=()"
        response.headers.setdefault("Cache-Control", "no-store" if request.url.path.startswith("/api") else "no-cache")
        return response

    def fail(status: int, code: str, message: str) -> JSONResponse:
        return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)

    @app.get("/api/config")
    async def config():
        return {
            "name": s.app_name,
            "version": version,
            "youtube": bool(youtube),
            "accounts": s.accounts_ready,
            "suggestions": s.accounts_ready,
            "push": s.accounts_ready and bool(find_spec("cryptography")),
            "signin": s.signin if s.accounts_ready else [],
            "locked": bool(s.passcode),
            "modes": {m: {"ready": bool(chains[m]), "seconds": SECONDS[m]} for m in ("listen", "hum")},
        }

    @app.post("/api/identify")
    async def identify(request: Request, mode: Mode):
        # Requiring audio/wav makes browsers block other websites from calling this.
        if request.headers.get("content-type", "").split(";")[0] != "audio/wav":
            return fail(415, "bad_clip", "Send the recording as audio/wav.")
        if s.passcode:  # optional; checked before the clip is read
            given = unquote(request.headers.get("x-passcode", ""))
            if not hmac.compare_digest(given.encode(), s.passcode.encode()):
                await asyncio.sleep(0.5)  # slows down guessing
                return fail(401, "passcode", "That passcode isn't right.")
        chain = chains[mode]
        if not chain:
            return fail(503, "not_set_up", "Humming is switched off on the server."
                        if mode == "hum" else "No song service is set up on the server.")
        body = bytearray()  # in memory only; gone when this request ends
        async for chunk in request.stream():
            body += chunk
            if len(body) > MAX_BYTES:
                return fail(413, "bad_clip", "The recording is too large.")
        wav = bytes(body)
        try:
            samples, _ = read_wav(wav)
        except BadClip as exc:
            return fail(400, "bad_clip", str(exc))
        if is_silent(samples):
            return {"status": "no_match", "reason": "silent", "mode": mode, "candidates": []}

        problem: RecognizerError | None = None
        for service in chain:
            try:
                if service.uses_quota and not cap.take():
                    raise RecognizerError("quota", "Today's lookup limit on this server has been reached. You can raise DAILY_LOOKUP_LIMIT in .env.")
                songs = await service.identify(wav, mode)
            except RecognizerError as exc:
                log.warning("%s: %s", service.name, exc.message)
                problem = exc
                continue
            if songs:
                if s.artwork_lookup:
                    await fill_missing(songs, http)
                return {"status": "match", "mode": mode, "source": service.name,
                        "candidates": [present(c) for c in songs]}
        if problem:
            return fail(503, problem.code, problem.message)
        return {"status": "no_match", "reason": "unknown", "mode": mode, "candidates": []}

    def public(body: dict, keep: int = 21600) -> JSONResponse:
        # The same for everyone, so it can be reused instead of asking Apple again.
        return JSONResponse(body, headers={"Cache-Control": f"public, max-age=600, s-maxage={keep}"})

    NO_SHOWS = "Apple's podcast directory isn't answering right now. Try again in a minute."
    unavailable = "Apple's music catalogue isn't answering right now. Try again in a minute."

    @app.get("/api/song")
    async def song(title: str = Query(min_length=1, max_length=200), artist: str = Query("", max_length=200), brief: bool = False):
        try:
            found, more = await catalog.details(title, artist, brief)
        except CatalogError:
            return fail(503, "catalog", unavailable)
        return public({"song": present(found) if found else None, "more": [present(c) for c in more]})

    @app.get("/api/artist")
    async def artist(number: int | None = Query(None, alias="id", ge=1), name: str = Query("", max_length=200)):
        try:
            number = number or (await catalog.artist_id(name) if name else None)
            found = await catalog.artist(number) if number else None
        except CatalogError:
            return fail(503, "catalog", unavailable)
        if not found:
            return fail(404, "not_found", "This artist isn't in Apple's music catalogue.")
        return public({**found, "songs": [present(c) for c in found["songs"]]})

    @app.get("/api/album")
    async def album(number: int = Query(alias="id", ge=1)):
        try:
            found = await catalog.album(number)
        except CatalogError:
            return fail(503, "catalog", unavailable)
        if not found:
            return fail(404, "not_found", "This album isn't in Apple's music catalogue.")
        return public({**found, "songs": [present(c) for c in found["songs"]]})

    @app.get("/api/search")
    async def search(q: str = Query(min_length=1, max_length=200), kind: Literal["songs", "artists", "albums"] = "songs"):
        try:
            if kind == "artists":
                return public({"artists": await catalog.find_artists(q)})
            if kind == "albums":
                return public({"albums": await catalog.find_albums(q)})
            return public({"songs": [present(c) for c in await catalog.search(q)]})
        except CatalogError:
            return fail(503, "catalog", unavailable)

    @app.get("/api/suggest")
    async def suggest(q: str = Query(min_length=1, max_length=200)):
        try:
            found = await catalog.suggest(q)
        except CatalogError:
            return fail(503, "catalog", unavailable)
        return public({**found, "songs": [present(c) for c in found["songs"]]})

    @app.get("/api/charts")
    async def charts(country: str = Query("us", pattern="^[a-z]{2}$"), genre: int | None = Query(None, ge=1, le=9999)):
        try:
            songs = await (catalog.genre_chart(country, genre) if genre else catalog.charts(country))
            return public({"songs": [present(c) for c in songs]})
        except CatalogError:
            return fail(503, "catalog", unavailable)

    @app.get("/api/podcasts")
    async def podcasts(country: str = Query("us", pattern="^[a-z]{2}$"), genre: int | None = Query(None, ge=1, le=9999), q: str = Query("", max_length=200)):
        try:
            return public({"shows": await (catalog.find_shows(q, country) if q.strip() else catalog.top_shows(country, genre))})
        except CatalogError:
            return fail(503, "catalog", NO_SHOWS)

    @app.get("/api/podcast")
    async def one_podcast(number: int = Query(alias="id", ge=1, lt=2**53), country: str = Query("us", pattern="^[a-z]{2}$")):
        try:
            found = await catalog.show(number, country)
        except CatalogError:
            return fail(503, "catalog", NO_SHOWS)
        return public(found, 1800) if found else fail(404, "not_found", "This podcast isn't in Apple's directory in your country.")

    @app.get("/api/mix")
    async def mix(key: str = Query(max_length=40), country: str = Query("us", pattern="^[a-z]{2}$")):
        if key not in MIXES:
            return fail(404, "not_found", "This playlist isn't here any more.")
        try:
            return public({"songs": [present(c) for c in await catalog.mix(MIXES[key], country, date.today().isoformat())]})
        except CatalogError:
            return fail(503, "catalog", unavailable)

    async def look_up(request: Request, find):
        if not youtube:
            return fail(503, "not_set_up", "Finding songs on YouTube isn't switched on yet.")
        if request.headers.get("sec-fetch-site") == "cross-site":  # keeps other websites off the free daily searches
            return fail(403, "forbidden", "Not allowed.")
        try:
            return public(await find())
        except YouTubeError as exc:
            log.warning("youtube: %s", exc.message)
            return fail(503, exc.code, exc.message)

    @app.get("/api/youtube")
    async def videos(request: Request, title: str = Query(min_length=1, max_length=200), artist: str = Query("", max_length=200)):
        async def find():
            return {"ids": await youtube.find(title, artist)}
        return await look_up(request, find)

    @app.get("/api/instrumental")
    async def instrumental(request: Request, title: str = Query(min_length=1, max_length=200), artist: str = Query("", max_length=200)):
        async def find():
            return {"videos": await youtube.instrumental(title, artist)}
        return await look_up(request, find)

    @app.get("/api/lyric-video")
    async def lyric_video(request: Request, title: str = Query(min_length=1, max_length=200), artist: str = Query("", max_length=200)):
        async def find():
            return {"ids": await youtube.lyrics(title, artist)}
        return await look_up(request, find)

    @app.get("/api/youtube/song")
    async def pasted(video: str = Query(alias="id", pattern=r"^[\w-]{11}$")):
        try:
            return public({"song": present(await song_from_video(http, catalog, video))})
        except YouTubeError as exc:
            return fail(503 if exc.code == "youtube_down" else 404, exc.code, exc.message)

    if s.accounts_ready:
        app.include_router(accounts(s, http))

    @app.get("/")
    async def index():
        return FileResponse(ROOT / "static" / "index.html")

    if (ROOT / "public" / "split").exists() and not os.getenv("VERCEL"):  # Vercel serves the public folder itself, without running this app
        app.mount("/split", StaticFiles(directory=ROOT / "public" / "split"))
    app.mount("/", StaticFiles(directory=ROOT / "static"))
    return app
