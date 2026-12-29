from __future__ import annotations

import asyncio
import hmac
import logging
from contextlib import asynccontextmanager
from urllib.parse import unquote

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .artwork import fill_missing, present
from .audio import BadClip, is_silent, read_wav
from .config import ROOT, Settings, load_settings
from .quota import DailyCap
from .recognizers import Mode, RecognizerError, build_chains

log = logging.getLogger("uvicorn.error")
MAX_BYTES = 4_000_000
SECONDS = {"listen": 10, "hum": 13}


def create_app(settings: Settings | None = None, client: httpx.AsyncClient | None = None) -> FastAPI:
    s = settings or load_settings()
    http = client or httpx.AsyncClient(timeout=20)
    chains = build_chains(s, http)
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
            "default-src 'self'; img-src 'self' https: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        )
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Permissions-Policy"] = "microphone=(self), camera=(), geolocation=()"
        response.headers["Cache-Control"] = "no-store" if request.url.path.startswith("/api") else "no-cache"
        return response

    def fail(status: int, code: str, message: str) -> JSONResponse:
        return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)

    @app.get("/api/config")
    async def config():
        return {
            "name": s.app_name,
            "locked": bool(s.passcode or s.hosted),
            "modes": {m: {"ready": bool(chains[m]), "seconds": SECONDS[m]} for m in ("listen", "hum")},
        }

    @app.post("/api/identify")
    async def identify(request: Request, mode: Mode):
        # Requiring audio/wav makes browsers block other websites from calling this.
        if request.headers.get("content-type", "").split(";")[0] != "audio/wav":
            return fail(415, "bad_clip", "Send the recording as audio/wav.")
        # Checked before the clip is read. A hosted copy without a passcode stays shut,
        # so strangers can't use up the lookups.
        if s.hosted and not s.passcode:
            return fail(503, "not_set_up", "Set APP_PASSCODE in the hosting settings, then redeploy.")
        if s.passcode:
            given = unquote(request.headers.get("x-passcode", ""))
            if not hmac.compare_digest(given.encode(), s.passcode.encode()):
                await asyncio.sleep(0.5)  # slows down guessing
                return fail(401, "passcode", "That passcode isn't right.")
        chain = chains[mode]
        if not chain:
            return fail(503, "not_set_up", "Humming needs an ACRCloud key in the server's .env file."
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

    @app.get("/")
    async def index():
        return FileResponse(ROOT / "static" / "index.html")

    app.mount("/", StaticFiles(directory=ROOT / "static"))
    return app
