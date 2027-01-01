"""Optional accounts: sign in with Google or a code sent by email, and keep a person's library in step between devices.

Off unless DATABASE_URL is set, with the Google keys, the mail settings or both. No passwords are
stored. Every query is limited to the user the session cookie belongs to; the browser never
says whose data it wants. What people can see of each other is in people.py."""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import secrets
import time
from contextlib import asynccontextmanager
from typing import Literal
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, Field, ValidationError

from . import friends, groups, mail, messages, people, push, together
from .config import Settings

log = logging.getLogger("uvicorn.error")
AUTH, TOKEN = "https://accounts.google.com/o/oauth2/v2/auth", "https://oauth2.googleapis.com/token"
DAYS = 180
MAX_BODY, MAX_ITEM, MAX_ITEMS, MAX_BYTES = 3_500_000, 3_000_000, 60_000, 25_000_000
PLAYS = 10_000  # the newest plays are kept
PAGE_ITEMS, PAGE_BYTES = 1000, 3_000_000
Kind = Literal["song", "playlist", "rating", "play", "words", "video", "show"]

TABLES = """
create table if not exists users (id bigint generated always as identity primary key, google_id text unique, email text unique, name text not null default '',
  rev bigint not null default 0, created timestamptz not null default now());
create table if not exists sessions (token text primary key, user_id bigint not null references users(id) on delete cascade, expires timestamptz not null);
create index if not exists sessions_user on sessions(user_id);
create table if not exists items (user_id bigint not null references users(id) on delete cascade, kind text not null, key text not null,
  value text, rev bigint not null, primary key (user_id, kind, key));
create index if not exists items_rev on items(user_id, rev);
create table if not exists codes (token text primary key, email text not null, code text not null, place text not null, tries int not null default 0,
  created timestamptz not null default now());
create table if not exists suggestions (id bigint generated always as identity primary key, text text not null, place text, done boolean not null default false,
  created timestamptz not null default now());
alter table users add column if not exists owner boolean not null default false;
do $$ begin  -- databases from before email sign-in
  if not exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'users' and column_name = 'email') then
    alter table users add column email text unique;
    alter table users alter column google_id drop not null;
  end if;
end $$;
"""


class Change(BaseModel):
    kind: Kind
    key: str = Field(pattern=r"^[0-9a-z]{1,16}$")
    value: dict | None  # None: deleted


class Sync(BaseModel):
    cursor: int = Field(ge=0)
    changes: list[Change] = Field(default=[], max_length=1000)


class Address(BaseModel):
    email: str = Field(max_length=254, pattern=r"^\s*[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+\s*$")


class Code(BaseModel):
    code: str = Field(pattern=r"^\d{6}$")


class Suggestion(BaseModel):
    text: str = Field(min_length=3, max_length=1000)
    website: str = ""  # a box people can't see; only programs fill it in


class Done(BaseModel):
    done: bool


# Suggestions: this many from one place an hour, from everyone a day, and kept in all.
FROM_PLACE, FROM_ALL, KEPT, SHOWN = 5, 200, 5000, 200

# A code works for 10 minutes, for 5 tries, in the browser that asked for it. The limits on sending
# keep strangers from flooding someone's inbox or using up the mail account's daily allowance.
MINUTES, TRIES, PER_EMAIL, PER_PLACE, PER_DAY = 10, 5, 5, 20, 400


class Store:
    def __init__(self, url: str):
        self.url, self.ready = url, False

    @asynccontextmanager
    async def open(self):
        """One connection and one transaction."""
        import psycopg  # only needed with accounts on

        async with await psycopg.AsyncConnection.connect(self.url, connect_timeout=10, prepare_threshold=None) as db:
            if not self.ready:
                await db.execute("select pg_advisory_xact_lock(7311)")  # two copies starting at once
                await db.execute(TABLES + people.TABLES + together.TABLES + groups.TABLES + messages.TABLES + push.TABLES)
                await db.commit()
                self.ready = True
            yield db


def hashed(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def claims_of(id_token: str) -> dict:
    """Read straight from Google's own reply over https, so the signature needs no second check."""
    body = id_token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))


def router(s: Settings, http: httpx.AsyncClient) -> APIRouter:
    url, client_id, client_secret, site = s.database_url, s.google_id, s.google_secret, s.site
    api, store = APIRouter(prefix="/api/account"), Store(url)

    def fail(status: int, code: str, message: str) -> JSONResponse:
        return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)

    def home(request: Request) -> str:
        """This site's address. Google only accepts the one registered there, so a made-up host gets nowhere."""
        proxied = request.headers.get("x-forwarded-proto") == "https"
        return site or (f"https://{request.headers.get('host', '')}" if proxied else str(request.base_url).rstrip("/"))

    secure = lambda request: home(request).startswith("https://")
    name = lambda request: "__Host-listen" if secure(request) else "listen"  # __Host-: only this exact site can set it

    async def user(request: Request, db, lock: bool = False):
        token = request.cookies.get(name(request))
        if not token:
            return None
        row = await db.execute("select u.id, u.name, u.rev, u.email from sessions s join users u on u.id = s.user_id where s.token = %s and s.expires > now()"
                               + (" for update of u" if lock else ""), (hashed(token),))
        return await row.fetchone()

    def foreign(request: Request) -> bool:
        """Other websites can't send this header, or read our replies."""
        return request.headers.get("x-listen") != "1" or request.headers.get("sec-fetch-site", "same-origin") != "same-origin"

    @api.get("/google")
    async def start(request: Request):
        if "google" not in s.signin:
            return fail(404, "not_set_up", "Google sign-in isn't switched on.")
        state, nonce, proof = (secrets.token_urlsafe(32) for _ in range(3))
        challenge = base64.urlsafe_b64encode(hashlib.sha256(proof.encode()).digest()).decode().rstrip("=")
        reply = RedirectResponse(f"{AUTH}?" + urlencode({
            "client_id": client_id, "redirect_uri": f"{home(request)}/api/account/back", "response_type": "code", "scope": "openid profile",
            "state": state, "nonce": nonce, "code_challenge": challenge, "code_challenge_method": "S256", "prompt": "select_account"}), 302)
        reply.set_cookie("listen-signin", f"{state}.{nonce}.{proof}", max_age=600, path="/api/account", httponly=True, secure=secure(request), samesite="lax")
        return reply

    @api.get("/back")
    async def back(request: Request, code: str = "", state: str = ""):
        def done(result: str) -> RedirectResponse:
            reply = RedirectResponse(f"{home(request)}/#settings-{result}", 302)
            reply.delete_cookie("listen-signin", path="/api/account")
            return reply

        kept = request.cookies.get("listen-signin", "").split(".")
        if not code or len(kept) != 3 or not secrets.compare_digest(kept[0].encode(), state.encode()):
            return done("notsignedin")
        try:
            r = await http.post(TOKEN, data={"code": code, "client_id": client_id, "client_secret": client_secret, "code_verifier": kept[2],
                                             "redirect_uri": f"{home(request)}/api/account/back", "grant_type": "authorization_code"}, timeout=15)
            r.raise_for_status()
            who = claims_of(r.json()["id_token"])
            if (who["aud"] != client_id or who["iss"] not in ("https://accounts.google.com", "accounts.google.com")
                    or who["exp"] < time.time() - 60 or who.get("nonce") != kept[1] or not who["sub"]):
                raise ValueError("unexpected claims")
        except (httpx.HTTPError, KeyError, ValueError, IndexError, TypeError) as exc:
            log.warning("sign-in failed: %s", type(exc).__name__)
            return done("notsignedin")
        try:
            async with store.open() as db:
                row = await (await db.execute("insert into users (google_id, name) values (%s, %s) on conflict (google_id) do update set name = excluded.name returning id",
                                              (str(who["sub"]), str(who.get("given_name") or who.get("name") or "")[:80]))).fetchone()
                token = await session(db, row[0])
        except Exception as exc:
            log.warning("accounts: %s", type(exc).__name__)
            return done("notsignedin")
        return remember(request, done("signedin"), token)

    async def session(db, user_id: int) -> str:
        token = secrets.token_urlsafe(32)
        await db.execute("delete from sessions where expires < now()")
        await db.execute("insert into sessions (token, user_id, expires) values (%s, %s, now() + make_interval(days => %s))", (hashed(token), user_id, DAYS))
        return token

    def remember(request: Request, reply, token: str):
        reply.set_cookie(name(request), token, max_age=DAYS * 86400, path="/", httponly=True, secure=secure(request), samesite="lax")
        return reply

    async def read(request: Request, shape, most: int = 2000):
        """A small JSON body, or None if it isn't what it should be."""
        body = bytearray()
        async for chunk in request.stream():
            body += chunk
            if len(body) > most:
                return None
        try:
            return shape.model_validate_json(bytes(body))
        except ValidationError:
            return None

    down = lambda: fail(503, "accounts_down", "Signing in isn't working right now. Try again in a minute.")

    @api.post("/code")
    async def send_code(request: Request):
        if "email" not in s.signin:
            return fail(404, "not_set_up", "Email sign-in isn't switched on.")
        if foreign(request):
            return fail(403, "forbidden", "Not allowed.")
        asked = await read(request, Address)
        if not asked:
            return fail(422, "bad_email", "That doesn't look like an email address.")
        email, place = asked.email.strip().lower(), hashed(request.headers.get("x-real-ip") or (request.client.host if request.client else ""))
        token, code = secrets.token_urlsafe(32), f"{secrets.randbelow(10**6):06d}"
        try:
            async with store.open() as db:
                await db.execute("select pg_advisory_xact_lock(7312)")  # so requests at the same moment are all counted
                await db.execute("delete from codes where created < now() - interval '1 day'")
                recent, waiting, near, today = await (await db.execute(
                    "select count(*) filter (where email = %s and created > now() - interval '1 hour'), count(*) filter (where email = %s and created > now() - interval '45 seconds'),"
                    " count(*) filter (where place = %s and created > now() - interval '1 hour'), count(*) from codes", (email, email, place))).fetchone()
                if waiting:
                    return fail(429, "wait", "A code was just sent. Give it a minute, and look in your spam folder too.")
                if recent >= PER_EMAIL or near >= PER_PLACE:
                    return fail(429, "wait", "Too many codes were asked for. Try again in an hour.")
                if today >= PER_DAY:
                    return fail(429, "wait", "Listen has sent all the emails it can today. Try again tomorrow.")
                await db.execute("insert into codes (token, email, code, place) values (%s, %s, %s, %s)", (hashed(token), email, hashed(token + code), place))
        except Exception as exc:
            log.warning("accounts: %s", type(exc).__name__)
            return down()
        try:
            await mail.send(s, email, f"{code} is your {s.app_name} code",
                            f"Your code to sign in to {s.app_name} is {code}\n\nIt works for {MINUTES} minutes. If you didn't ask for it, you can ignore this email.\n")
        except Exception as exc:  # the row stays, so failures count towards the limits as well
            log.warning("mail: %s", type(exc).__name__)
            return fail(503, "mail_down", "The email couldn't be sent. Try again in a minute.")
        reply = JSONResponse({"ok": True})
        reply.set_cookie("listen-code", token, max_age=MINUTES * 60, path="/api/account", httponly=True, secure=secure(request), samesite="strict")
        return reply

    @api.post("/code/check")
    async def check_code(request: Request):
        if "email" not in s.signin:
            return fail(404, "not_set_up", "Email sign-in isn't switched on.")
        if foreign(request):
            return fail(403, "forbidden", "Not allowed.")
        given, token = await read(request, Code), request.cookies.get("listen-code", "")
        if not given:
            return fail(422, "bad_code", "The code is 6 digits.")
        old = lambda: fail(410, "old_code", "That code has run out. Ask for a new one.")
        if not token:
            return old()
        try:
            async with store.open() as db:
                # Counted before it's compared, and saved either way.
                row = await (await db.execute("update codes set tries = tries + 1 where token = %s and tries < %s and created > now() - make_interval(mins => %s) returning email, code, tries",
                                              (hashed(token), TRIES, MINUTES))).fetchone()
                if not row:
                    return old()
                if not secrets.compare_digest(row[1], hashed(token + given.code)):
                    return fail(401, "wrong_code", "That code isn't right. Check the newest email.") if row[2] < TRIES else old()
                await db.execute("update codes set tries = %s where token = %s", (TRIES, hashed(token)))  # used up
                found = await (await db.execute("insert into users (email) values (%s) on conflict (email) do update set email = excluded.email returning id", (row[0],))).fetchone()
                entered = await session(db, found[0])
        except Exception as exc:
            log.warning("accounts: %s", type(exc).__name__)
            return down()
        reply = remember(request, JSONResponse({"ok": True}), entered)
        reply.delete_cookie("listen-code", path="/api/account")
        return reply

    async def signed_in(request: Request, work, lock: bool = False):
        if foreign(request):
            return fail(403, "forbidden", "Not allowed.")
        if not request.cookies.get(name(request)):
            return fail(401, "signed_out", "You're signed out. Sign in again.")
        try:
            async with store.open() as db:
                me = await user(request, db, lock)
                if not me:
                    return fail(401, "signed_out", "You're signed out. Sign in again.")
                return await work(db, me)
        except Exception as exc:  # no details to the browser, and no personal data in the log
            log.warning("accounts: %s", type(exc).__name__)
            return fail(503, "accounts_down", "Your account can't be reached right now. Your music is still in this browser.")

    async def waiting(db, me: int) -> dict:
        """What waits for someone: things shared, sessions they're asked to, lists they were put in, chats with something new, friend requests."""
        return {"unseen": await people.unseen(db, me), "invites": await together.invitations(db, me), "groups": await groups.untold(db, me), "messages": await messages.unread(db, me), "asks": await people.asks(db, me)}

    async def owns(db, me) -> bool:
        """The owner is marked by hand in the database, so nobody can become it through the app."""
        return (await (await db.execute("select owner from users where id = %s", (me[0],))).fetchone())[0]

    @api.post("/suggestions")
    async def suggest(request: Request):
        """Open to everyone, signed in or not. Who sent it isn't kept."""
        if foreign(request):
            return fail(403, "forbidden", "Not allowed.")
        given = await read(request, Suggestion, 9000)
        words = given.text.replace("\x00", "").strip() if given else ""
        if len(words) < 3:
            return fail(422, "bad_text", "A suggestion is between 3 and 1,000 characters.")
        if given.website:
            return {"ok": True}
        place = hashed(request.headers.get("x-real-ip") or (request.client.host if request.client else ""))
        try:
            async with store.open() as db:
                await db.execute("select pg_advisory_xact_lock(7313)")  # so ones sent at the same moment are all counted
                await db.execute("update suggestions set place = null where place is not null and created < now() - interval '1 day'")
                near, today, kept = await (await db.execute("select count(*) filter (where place = %s and created > now() - interval '1 hour'),"
                                                            " count(*) filter (where created > now() - interval '1 day'), count(*) from suggestions", (place,))).fetchone()
                if near >= FROM_PLACE:
                    return fail(429, "wait", "Thanks, that's a lot of suggestions. Send the next one in an hour.")
                if today >= FROM_ALL or kept >= KEPT:
                    return fail(429, "wait", "The suggestion box is full right now. Try again tomorrow.")
                await db.execute("insert into suggestions (text, place) values (%s, %s)", (words, place))
        except Exception as exc:
            log.warning("suggestions: %s", type(exc).__name__)
            return fail(503, "accounts_down", "Your suggestion couldn't be saved. Try again in a minute.")
        return {"ok": True}

    @api.get("/suggestions")
    async def suggestions(request: Request):
        async def work(db, me):
            if not await owns(db, me):
                return fail(403, "forbidden", "Not allowed.")
            rows = await (await db.execute("select id, text, extract(epoch from created)::bigint from suggestions where not done order by id desc limit %s", (SHOWN + 1,))).fetchall()
            return {"list": [{"id": i, "text": text, "at": at} for i, text, at in rows[:SHOWN]], "more": len(rows) > SHOWN}
        return await signed_in(request, work)

    @api.post("/suggestions/{number}")
    async def put_away(request: Request, number: int):
        given = await read(request, Done)

        async def work(db, me):
            if not await owns(db, me):
                return fail(403, "forbidden", "Not allowed.")
            if not given or not 0 < number < 2**63:
                return fail(422, "bad_request", "That couldn't be read.")
            await db.execute("update suggestions set done = %s where id = %s", (given.done, number))
            return {"ok": True}
        return await signed_in(request, work)

    @api.get("")
    async def who(request: Request):
        async def work(db, me):
            return {"id": str(me[0]), "name": me[1], "email": me[3], "owner": await owns(db, me)} | await people.mine(db, me[0]) | await waiting(db, me[0])
        return await signed_in(request, work)

    @api.get("/here")
    async def here(request: Request):
        """Whether this browser holds a session cookie. Pages can't see it themselves. The database isn't asked."""
        return JSONResponse({"here": bool(request.cookies.get(name(request)))}, headers={"Cache-Control": "no-store"})

    @api.post("/signout")
    async def sign_out(request: Request):
        async def work(db, _):
            await db.execute("delete from sessions where token = %s", (hashed(request.cookies[name(request)]),))
        problem = await signed_in(request, work)
        if problem is not None and problem.status_code != 401:
            return problem
        reply = JSONResponse({"ok": True})
        reply.delete_cookie(name(request), path="/", secure=secure(request), httponly=True, samesite="lax")
        return reply

    @api.delete("")
    async def delete(request: Request):
        async def work(db, me):
            await db.execute("delete from users where id = %s", (me[0],))  # sessions and items go with it
            await db.execute("delete from codes where email = %s", (me[3],))
            reply = JSONResponse({"ok": True})
            reply.delete_cookie(name(request), path="/", secure=secure(request), httponly=True, samesite="lax")
            return reply
        return await signed_in(request, work)

    @api.post("/sync")
    async def sync(request: Request):
        """Gives what changed since `cursor`. Changes are only taken from a browser that has seen
        everything, so no device can overwrite something it doesn't know about."""
        body = bytearray()
        async for chunk in request.stream():
            body += chunk
            if len(body) > MAX_BODY:
                return fail(413, "too_big", "That's too much at once.")
        try:
            asked = Sync.model_validate_json(bytes(body))
        except ValidationError:
            return fail(422, "bad_request", "That couldn't be read.")

        async def work(db, me):
            mine, _, rev, _ = me
            since = asked.cursor if asked.cursor <= rev else 0
            rows = await db.execute("select kind, key, value, rev from items where user_id = %s and rev > %s order by rev limit %s", (mine, since, PAGE_ITEMS + 1))
            news, size, more = [], 0, False
            for kind, key, value, at in await rows.fetchall():
                size += len(value or "")
                if len(news) == PAGE_ITEMS or (news and size > PAGE_BYTES):
                    more = True
                    break
                news.append({"kind": kind, "key": key, "value": json.loads(value) if value else None})
                since = at
            if news:
                return {"news": news, "cursor": since, "more": more, "saved": False}
            if not asked.changes:
                return {"news": [], "cursor": rev, "more": False, "saved": True} | await waiting(db, mine)
            values = {(c.kind, c.key): None if c.value is None else json.dumps(c.value, ensure_ascii=False, separators=(",", ":")) for c in asked.changes}
            if any(v and len(v.encode()) > MAX_ITEM for v in values.values()):
                return fail(413, "too_big", "One playlist is too big to keep online.")
            async with db.cursor() as cur:
                await cur.executemany("insert into items (user_id, kind, key, value, rev) values (%s, %s, %s, %s, %s) on conflict (user_id, kind, key) do update set value = excluded.value, rev = excluded.rev",
                                      [(mine, kind, key, value, rev + n) for n, ((kind, key), value) in enumerate(values.items(), 1)])
            if any(kind == "play" for kind, _ in values):
                await db.execute("delete from items where user_id = %s and kind = 'play' and rev <= (select rev from items where user_id = %s and kind = 'play' order by rev desc offset %s limit 1)", (mine, mine, PLAYS))
            count, kept = await (await db.execute("select count(*), coalesce(sum(pg_column_size(value)), 0) from items where user_id = %s", (mine,))).fetchone()
            if count > MAX_ITEMS or kept > MAX_BYTES:
                await db.rollback()
                return fail(413, "full", "Your account is full. Remove some playlists or history to save more.")
            await db.execute("update users set rev = %s where id = %s", (rev + len(values), mine))
            return {"news": [], "cursor": rev + len(values), "more": False, "saved": True}
        return await signed_in(request, work, lock=True)

    people.add(api, signed_in, read, fail)
    together.add(api, signed_in, read, fail)
    groups.add(api, signed_in, read, fail)
    contact = lambda request: home(request) if secure(request) else "https://localhost"
    pushing = push.Push(http, store)
    push.add(api, signed_in, read, fail, pushing, lambda request: hashed(request.cookies[name(request)]), contact)
    messages.add(api, signed_in, read, fail, waiting, pushing, contact)
    friends.add(api, signed_in, read, fail, pushing, contact)
    return api
