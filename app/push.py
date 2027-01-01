"""Notifications on a phone or computer while Listen is closed (Web Push). Each message is encrypted for one browser
(RFC 8291) and signed with this server's own key (RFC 8292), so the service that carries it can't read it.
No account anywhere is needed. The signing key is made on first use and stays in the database."""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import re
import secrets
import time
from urllib.parse import urlsplit

import httpx
from fastapi import Request
from pydantic import BaseModel, Field

log = logging.getLogger("uvicorn.error")
TABLES = """
create table if not exists server_keys (name text primary key, value text not null);
create table if not exists pushes (session text primary key references sessions(token) on delete cascade, endpoint text not null unique, p256dh text not null, auth text not null,
  tested timestamptz, created timestamptz not null default now());
"""
# Only the services browsers really use, so nobody can make this server call an address of their choice.
HOSTS = re.compile(r"(fcm\.googleapis\.com|jmt17\.google\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)+notify\.windows\.com)")
KEEP, WAIT, MOST, TEXT = 86400, 4, 10, 200  # seconds a phone that's off can still get it; seconds to wait for the service; devices per person; letters shown

b64 = lambda raw: base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
raw = lambda text: base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class Device(BaseModel):
    endpoint: str = Field(max_length=1000)
    p256dh: str = Field(pattern=r"^[A-Za-z0-9_-]{87}$")
    auth: str = Field(pattern=r"^[A-Za-z0-9_-]{22}$")


def allowed(endpoint: str) -> bool:
    try:
        u = urlsplit(endpoint)
        return u.scheme == "https" and u.netloc == u.hostname and bool(HOSTS.fullmatch(u.netloc)) and endpoint.isascii() and endpoint.isprintable()
    except ValueError:
        return False


def point(key) -> bytes:
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

    return key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)


def private(text: str):
    from cryptography.hazmat.primitives.asymmetric import ec

    return ec.derive_private_key(int.from_bytes(raw(text), "big"), ec.SECP256R1())


def encrypt(message: bytes, p256dh: str, auth: str, own=None, salt: bytes | None = None) -> bytes:
    """One aes128gcm record that only the browser holding the other half of p256dh can open."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    def derive(secret, salt, info, length):
        return HKDF(hashes.SHA256(), length, salt, info).derive(secret)

    own, salt, theirs = own or ec.generate_private_key(ec.SECP256R1()), salt or secrets.token_bytes(16), raw(p256dh)
    shared = own.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), theirs))
    secret = derive(shared, raw(auth), b"WebPush: info\0" + theirs + point(own), 32)
    key, nonce = derive(secret, salt, b"Content-Encoding: aes128gcm\0", 16), derive(secret, salt, b"Content-Encoding: nonce\0", 12)
    return salt + (4096).to_bytes(4, "big") + bytes([65]) + point(own) + AESGCM(key).encrypt(nonce, message + b"\2", None)


def signed(key, audience: str, contact: str) -> str:
    """Says who sends this. Good for 12 to 18 hours."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

    part = lambda d: b64(json.dumps(d, separators=(",", ":")).encode())
    words = f"{part({'typ': 'JWT', 'alg': 'ES256'})}.{part({'aud': audience, 'exp': (int(time.time()) // 21600 + 3) * 21600, 'sub': contact})}"
    r, s = decode_dss_signature(key.sign(words.encode(), ec.ECDSA(hashes.SHA256())))
    return f"{words}.{b64(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}"


class Push:
    def __init__(self, http: httpx.AsyncClient, store):
        self.http, self.store, self.key, self.tokens = http, store, None, {}

    async def own_key(self, db):
        if not self.key:
            await db.execute("insert into server_keys (name, value) values ('push', %s) on conflict do nothing", (self._new(),))
            self.key = private((await (await db.execute("select value from server_keys where name = 'push'")).fetchone())[0])
        return self.key

    @staticmethod
    def _new() -> str:
        from cryptography.hazmat.primitives.asymmetric import ec

        return b64(ec.generate_private_key(ec.SECP256R1()).private_numbers().private_value.to_bytes(32, "big"))

    async def devices(self, db, person: int) -> list:
        """Where someone who's signed in wants to hear about things."""
        found = await (await db.execute("select p.endpoint, p.p256dh, p.auth from pushes p join sessions s on s.token = p.session where s.user_id = %s and s.expires > now() order by p.created desc limit %s", (person, MOST))).fetchall()
        if found:
            await self.own_key(db)
        return found

    def token(self, audience: str, contact: str) -> str:
        kept = self.tokens.get(audience)
        if not kept or time.time() - kept[0] > 21600:
            kept = self.tokens[audience] = (time.time(), signed(self.key, audience, contact))
        return kept[1]

    async def send(self, devices: list, what: dict, contact: str) -> list[int]:
        """Never fails: a message that was written counts, whether or not a phone could be told."""
        body = json.dumps(what, ensure_ascii=False).encode()

        async def one(endpoint, p256dh, auth) -> int:
            try:
                if not allowed(endpoint):
                    return 410
                audience = f"https://{urlsplit(endpoint).netloc}"
                reply = await asyncio.wait_for(self.http.post(endpoint, content=encrypt(body, p256dh, auth), follow_redirects=False, headers={
                    "TTL": str(KEEP), "Urgency": "high", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
                    "Authorization": f"vapid t={self.token(audience, contact)}, k={b64(point(self.key))}"}), WAIT)
                if reply.status_code >= 300:
                    log.warning("push: %s from %s", reply.status_code, urlsplit(endpoint).netloc)
                return reply.status_code
            except Exception as exc:
                log.warning("push: %s", type(exc).__name__)
                return 0

        codes = list(await asyncio.gather(*(one(*d) for d in devices)))
        gone = [d[0] for d, code in zip(devices, codes) if code in (404, 410)]  # switched off, or the app was removed
        if gone:
            try:
                async with self.store.open() as db:
                    await db.execute("delete from pushes where endpoint = any(%s)", (gone,))
            except Exception as exc:
                log.warning("push: %s", type(exc).__name__)
        return codes


def add(api, signed_in, read, fail, push: Push, session, contact):
    @api.get("/push")
    async def key(request: Request):
        async def work(db, me):
            return {"key": b64(point(await push.own_key(db)))}
        return await signed_in(request, work)

    @api.post("/push")
    async def turn_on(request: Request):
        given = await read(request, Device)

        async def work(db, me):
            if not given or not allowed(given.endpoint):
                return fail(422, "bad_request", "This browser's notifications aren't supported.")
            try:
                encrypt(b"", given.p256dh, given.auth)
            except ValueError:
                return fail(422, "bad_request", "That couldn't be read.")
            await db.execute("delete from pushes where endpoint = %s and session <> %s", (given.endpoint, session(request)))
            await db.execute("insert into pushes (session, endpoint, p256dh, auth) values (%s, %s, %s, %s) on conflict (session) do update set endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth",
                             (session(request), given.endpoint, given.p256dh, given.auth))
            return {"ok": True}
        return await signed_in(request, work)

    @api.delete("/push")
    async def turn_off(request: Request):
        async def work(db, me):
            await db.execute("delete from pushes where session = %s", (session(request),))
            return {"ok": True}
        return await signed_in(request, work)

    @api.post("/push/test")
    async def test(request: Request):
        device = []

        async def work(db, me):
            await push.own_key(db)
            device.extend(await (await db.execute("update pushes set tested = now() where session = %s and (tested is null or tested < now() - interval '5 seconds') returning endpoint, p256dh, auth", (session(request),))).fetchall())
            return {"ok": True}
        reply = await signed_in(request, work)
        if not isinstance(reply, dict):
            return reply
        if not device:
            return fail(409, "wait", "Wait a few seconds and try again. If that doesn't help, turn notifications off and on.")
        (code,) = await push.send(device, {"title": "Listen", "body": "Notifications work on this device.", "url": "/#settings", "tag": "test"}, contact(request))
        return reply if 200 <= code < 300 else fail(502, "push", f"The notification service didn't take it ({code or 'no answer'}). Turn notifications off and on, then try again.")
