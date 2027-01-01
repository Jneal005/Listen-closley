"""Listening together: a session keeps what's playing, so every device in it can play the same spot itself.

No sound goes through here. Devices ask for the state every few seconds and send changes with the number of
the state they saw (`rev`). A change to an older state is refused, so when a song ends on everyone's device at
once, the list moves on by one song and not by five. Times come from the database, the one clock all servers share."""
from __future__ import annotations

import json
import secrets
import time

from fastapi import Request
from pydantic import BaseModel, Field

from .people import CLEAR, NAME, clean, shown

TABLES = """
create table if not exists rooms (code text primary key, host bigint not null unique references users(id) on delete cascade, rev int not null default 1, queue_rev int not null default 1,
  queue text not null, spot int not null, media text, position double precision not null, playing boolean not null, stamp timestamptz not null default now(), device text not null, created timestamptz not null default now());
create table if not exists room_people (code text not null references rooms(code) on delete cascade, user_id bigint not null references users(id) on delete cascade, seen timestamptz not null default now(), primary key (code, user_id));
create table if not exists room_invites (code text not null references rooms(code) on delete cascade, to_user bigint not null references users(id) on delete cascade, primary key (code, to_user));
create index if not exists room_invites_to on room_invites(to_user);
"""
SONGS, PEOPLE, INVITES = 500, 10, 30
AWAY = "interval '90 seconds'"  # a phone with its screen off checks in about once a minute
CODE = r"^[a-z2-9]{10}$"


class State(BaseModel):
    """What changed. Anything left out stays as it was."""
    rev: int = 0
    queue_rev: int = 0  # the list this device has
    device: str = Field(pattern=r"^[a-z0-9]{1,20}$")
    songs: list[dict] | None = Field(default=None, min_length=1, max_length=SONGS)
    spot: int = Field(ge=0, lt=SONGS)
    media: str | None = Field(pattern=r"^(preview|[\w-]{11})$")  # a YouTube video, a preview, or not known yet
    position: float = Field(ge=0, le=86400, allow_inf_nan=False)
    playing: bool
    age: float = Field(default=0, ge=0, le=10, allow_inf_nan=False)  # how many seconds ago it was so


class Here(BaseModel):
    queue_rev: int = 0
    faces: bool = False  # pictures are big, so they're only sent when a device asks


class Invite(BaseModel):
    to: str = Field(pattern=f"^{NAME}$")


async def invitations(db, me: int) -> list:
    """Sessions this person was asked to, while someone is in them."""
    rows = await (await db.execute("select r.code, p.username from room_invites i join rooms r on r.code = i.code join profiles p on p.user_id = r.host where i.to_user = %(me)s and " + CLEAR +
                                   f" and exists (select 1 from room_people x where x.code = r.code and x.user_id <> %(me)s and x.seen > now() - {AWAY}) order by r.created desc limit 5", {"me": me})).fetchall()
    return [{"code": code, "from": who} for code, who in rows]


def add(api, signed_in, read, fail):
    gone = lambda: fail(404, "gone", "This session has ended.")

    async def state(db, me, code: str, queue_rev: int, began: float, lock: bool = False):
        """What a device needs, or None if there's no such session for this person."""
        r = await (await db.execute("select r.host, r.rev, r.queue_rev, case when r.queue_rev <> %(q)s then r.queue end, r.spot, r.media, r.position, r.playing, r.device,"
                                    " extract(epoch from r.stamp) * 1000, p.username, extract(epoch from clock_timestamp()) * 1000, json_array_length(r.queue::json) from rooms r join profiles p on p.user_id = r.host where r.code = %(code)s and " + CLEAR
                                    + (" for update of r" if lock else ""), {"q": queue_rev, "code": code, "me": me[0]})).fetchone()
        waited = (time.monotonic() - began) * 1000
        if not r:
            return None
        out = {"code": code, "host": r[10], "rev": r[1], "queue_rev": r[2], "spot": r[4], "media": r[5], "position": r[6], "playing": r[7], "device": r[8], "stamp": float(r[9]), "now": float(r[11]), "waited": waited, "length": r[12]}
        return out | ({"songs": json.loads(r[3])} if r[3] else {})

    async def people(db, code: str, faces: bool = True) -> list:
        rows = await (await db.execute(f"select p.username, {'p.picture' if faces else 'null'} from room_people x join profiles p on p.user_id = x.user_id where x.code = %s and x.seen > now() - {AWAY} order by lower(p.username)", (code,))).fetchall()
        return [{"username": name} | ({"picture": shown(picture)} if faces else {}) for name, picture in rows]

    async def named(db, me):
        return await (await db.execute("select username from profiles where user_id = %s", (me[0],))).fetchone()
    nameless = lambda: fail(409, "no_username", "Pick a username first, so others know who's there.")

    @api.post("/together")
    async def start(request: Request):
        began, given = time.monotonic(), await read(request, State, 1_000_000)

        async def work(db, me):
            songs = clean(given.songs) if given else []
            if not songs or len(songs) != len(given.songs) or given.spot >= len(songs):
                return fail(422, "bad_request", "These songs can't be played together.")
            if not await named(db, me):
                return nameless()
            await db.execute(f"delete from rooms r where host = %s or (created < now() - interval '1 hour' and not exists (select 1 from room_people x where x.code = r.code and x.seen > now() - interval '1 hour'))", (me[0],))
            code = "".join(secrets.choice("abcdefghijkmnpqrstuvwxyz23456789") for _ in range(10))
            await db.execute("insert into rooms (code, host, queue, spot, media, position, playing, device, stamp) values (%s, %s, %s, %s, %s, %s, %s, %s, clock_timestamp() - make_interval(secs => %s))",
                             (code, me[0], json.dumps(songs, ensure_ascii=False, separators=(",", ":")), given.spot, given.media, given.position, given.playing, given.device, given.age))
            await db.execute("insert into room_people (code, user_id) values (%s, %s)", (code, me[0]))
            return await state(db, me, code, 1, began) | {"people": await people(db, code)}
        return await signed_in(request, work, lock=True)

    @api.get("/together/{code}")
    async def peek(request: Request, code: str):
        """What someone sees before they join."""
        async def work(db, me):
            s = await state(db, me, code, 0, time.monotonic())
            return {"host": s["host"], "song": s["songs"][s["spot"]], "people": await people(db, code)} if s else gone()
        return await signed_in(request, work)

    @api.post("/together/{code}/here")
    async def here(request: Request, code: str):
        """Joins, and after that says every few seconds that this device is still there."""
        began, given = time.monotonic(), await read(request, Here)

        async def work(db, me):
            s = await state(db, me, code, given.queue_rev if given else 0, began)
            if not s:
                return gone()
            there = await (await db.execute("select x.seen > now() - interval '20 seconds' from room_people x where code = %s and user_id = %s", (code, me[0]))).fetchone()
            if not there:
                if not await named(db, me):
                    return nameless()
                if (await (await db.execute(f"select count(*) from room_people where code = %s and seen > now() - {AWAY}", (code,))).fetchone())[0] >= PEOPLE:
                    return fail(409, "full", f"This session is full. Up to {PEOPLE} people can listen together.")
            if not there or not there[0]:  # not written every time, to go easy on the database
                await db.execute("insert into room_people (code, user_id) values (%s, %s) on conflict (code, user_id) do update set seen = now()", (code, me[0]))
            return s | {"people": await people(db, code, bool(given and given.faces))}
        return await signed_in(request, work)

    @api.post("/together/{code}/change")
    async def change(request: Request, code: str):
        began, given = time.monotonic(), await read(request, State, 1_000_000)

        async def work(db, me):
            if not given:
                return fail(422, "bad_request", "That couldn't be read.")
            s = await state(db, me, code, given.queue_rev, began, lock=True)
            if not s or not await (await db.execute("select 1 from room_people where code = %s and user_id = %s", (code, me[0]))).fetchone():
                return gone()
            if s["rev"] != given.rev:
                return s | {"stale": True}
            songs = clean(given.songs) if given.songs else None
            if given.spot >= (len(songs) if songs else s["length"]) or (songs is not None and len(songs) != len(given.songs)):
                return fail(422, "bad_request", "These songs can't be played together.")
            queue_rev = s["queue_rev"] + (songs is not None)
            await db.execute("update rooms set rev = rev + 1, queue_rev = %s, queue = coalesce(%s, queue), spot = %s, media = %s, position = %s, playing = %s, device = %s, stamp = clock_timestamp() - make_interval(secs => %s) where code = %s",
                             (queue_rev, json.dumps(songs, ensure_ascii=False, separators=(",", ":")) if songs else None, given.spot, given.media, given.position, given.playing, given.device, given.age, code))
            return await state(db, me, code, queue_rev, began)
        return await signed_in(request, work)

    @api.post("/together/{code}/leave")
    async def leave(request: Request, code: str):
        async def work(db, me):
            await db.execute("delete from room_people where code = %s and user_id = %s", (code, me[0]))
            await db.execute(f"delete from rooms r where code = %s and not exists (select 1 from room_people x where x.code = r.code and x.seen > now() - {AWAY})", (code,))
            return {"ok": True}
        return await signed_in(request, work)

    @api.post("/together/{code}/invite")
    async def invite(request: Request, code: str):
        given = await read(request, Invite)

        async def work(db, me):
            inside = await (await db.execute("select (select count(*) from room_invites i where i.code = x.code) from room_people x where code = %s and user_id = %s", (code, me[0]))).fetchone()
            if not inside:
                return gone()
            # Hidden if this person, or the one who started the session, has blocked them or is blocked by them.
            to = given and await (await db.execute("select p.user_id, p.username from profiles p where lower(p.username) = %(to)s and " + CLEAR +
                                                   " and not exists (select 1 from blocks b, rooms r where r.code = %(code)s and ((b.user_id = p.user_id and b.blocked = r.host) or (b.user_id = r.host and b.blocked = p.user_id)))",
                                                   {"to": given.to.lower(), "me": me[0], "code": code})).fetchone()
            if not to or to[0] == me[0]:
                return fail(404, "nobody", "Nobody else here has that username.")
            if inside[0] >= INVITES:
                return fail(429, "wait", "That's a lot of invitations. Send the link instead.")
            await db.execute("insert into room_invites (code, to_user) values (%s, %s) on conflict do nothing", (code, to[0]))
            return {"ok": True, "to": to[1]}
        return await signed_in(request, work, lock=True)
