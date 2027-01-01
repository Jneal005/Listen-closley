"""One-to-one chats. Someone can write first to a person they follow. If that person follows them back, the chat
is open. If not, it arrives as a request: a few messages at most, until the other person accepts or answers.
Nobody is told that a request was ignored. A message is text, a song, or an invitation to listen together."""
from __future__ import annotations

import json
import re
from typing import Literal

from fastapi import Request
from pydantic import BaseModel, Field

from .people import CLEAR, FRIENDS, asks, clean_song, find, shown
from .push import TEXT

TABLES = """
create table if not exists chats (id bigint generated always as identity primary key, low bigint not null references users(id) on delete cascade, high bigint not null references users(id) on delete cascade,
  starter bigint not null, accepted boolean not null default false, ignored boolean not null default false, low_read bigint not null default 0, high_read bigint not null default 0,
  created timestamptz not null default now(), unique (low, high), check (low < high));
create index if not exists chats_high on chats(high);
create table if not exists messages (id bigint generated always as identity primary key, chat_id bigint not null references chats(id) on delete cascade, from_user bigint not null references users(id) on delete cascade,
  kind text not null, value text not null, created timestamptz not null default now());
create index if not exists messages_chat on messages(chat_id, id);
create index if not exists messages_from on messages(from_user, created);
create table if not exists message_reactions (message_id bigint not null references messages(id) on delete cascade, user_id bigint not null references users(id) on delete cascade,
  emoji text, primary key (message_id, user_id));
"""
PAGE, LISTED = 50, 100
REQUEST, A_MINUTE, A_DAY, NEW_A_DAY = 3, 30, 1000, 20  # messages before someone accepts; per sender; people written to for the first time
CODE = r"^[a-z2-9]{10}$"
ODD = re.compile(r"[\x00-\x09\x0b-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069\ud800-\udfff]")


class Reaction(BaseModel):
    emoji: Literal["❤️", "🔥", "😂", "😍", "👏", "🎉", "😢", "👎"] | None  # as in static/emoji.js; None takes it back


class Message(BaseModel):
    kind: Literal["text", "song", "session"]
    text: str = Field(default="", max_length=1000)
    song: dict | None = None
    code: str = Field(default="", max_length=10)


# Chats this person may see: nobody blocked, and not a request they ignored.
MINE = ("from chats c join profiles p on p.user_id = case when c.low = %(me)s then c.high else c.low end where (c.low = %(me)s or c.high = %(me)s)"
        " and not (c.ignored and c.starter <> %(me)s) and " + CLEAR)
READ = "case when c.low = %(me)s then c.low_read else c.high_read end"


async def unread(db, me: int) -> int:
    """In how many chats something new is waiting."""
    return (await (await db.execute(f"select count(*) from (select c.id, {READ} seen " + MINE + ") x where exists (select 1 from messages m where m.chat_id = x.id and m.id > x.seen and m.from_user <> %(me)s)", {"me": me})).fetchone())[0]


def add(api, signed_in, read, fail, waiting, push, contact):
    nobody = lambda: fail(404, "nobody", "Nobody here has that username.")
    bad = lambda: fail(422, "bad_request", "That couldn't be read.")

    async def chat(db, me, other: int):
        """id, starter, accepted, ignored"""
        return await (await db.execute("select id, starter, accepted, ignored from chats where low = %s and high = %s", (min(me[0], other), max(me[0], other)))).fetchone()

    def standing(c, me, who) -> str:
        """open; waiting: they haven't accepted; request: I haven't; new: nothing was written; closed: I'd have to follow them first."""
        friends = who[4] and who[5]
        if c and (c[2] or friends):
            return "open"
        if c:
            return "waiting" if c[1] == me[0] else "request"
        return "new" if who[4] else "closed"

    def out(me, i, sender, kind, value, at, live, reactions) -> dict:
        value = json.loads(value)
        return {"id": i, "mine": sender == me[0], "kind": kind, "at": at, "reactions": said(me, reactions)} | ({"song": value} if kind == "song" else {"code": value, "live": live} if kind == "session" else {"text": value})

    def said(me, reactions) -> list:
        return [{"emoji": emoji, "mine": who == me[0]} for emoji, who in reactions or []]

    REACTIONS = "(select json_agg(json_build_array(r.emoji, r.user_id) order by r.user_id) from message_reactions r where r.message_id = m.id and r.emoji is not null)"
    LIVE = "m.kind = 'session' and exists (select 1 from room_people x where x.code = m.value::json#>>'{}' and x.seen > now() - interval '90 seconds')"
    FIELDS = (f"m.id, m.from_user, m.kind, m.value, extract(epoch from m.created)::bigint, {LIVE}, {REACTIONS}")

    @api.get("/news")
    async def what_is_new(request: Request):
        """A small check now and then while the app is in use."""
        async def work(db, me):
            return await waiting(db, me[0])
        return await signed_in(request, work)

    @api.get("/chats")
    async def chats(request: Request, faces: bool = True):
        async def work(db, me):
            rows = await (await db.execute(f"select p.username, {'p.picture' if faces else 'null::bytea'}, c.starter, c.accepted, {FRIENDS}, (select count(*) from messages n where n.chat_id = c.id and n.from_user <> %(me)s and n.id > {READ}), t.* "
                                           + MINE.replace(" where ", f" cross join lateral (select {FIELDS} from messages m where m.chat_id = c.id order by m.id desc limit 1) t where ", 1) + " order by 7 desc limit %(most)s", {"me": me[0], "most": LISTED})).fetchall()
            return {"list": [{"username": u, "picture": shown(p), "request": starter != me[0] and not accepted and not friends, "unread": n, "last": out(me, *m)} for u, p, starter, accepted, friends, n, *m in rows]}
        return await signed_in(request, work)

    @api.get("/chats/{username}")
    async def one(request: Request, username: str, after: int = 0, before: int = 0):
        """The newest messages, those after one, or a page of older ones. Seeing them marks them as read."""
        async def work(db, me):
            who = await find(db, me, username)
            if not who or who[0] == me[0]:
                return nobody()
            c = await chat(db, me, who[0])
            limits = {"chat": c[0] if c else 0, "after": max(0, min(after, 2**62)), "before": before if 0 < before < 2**62 else 2**62, "most": PAGE + 1}
            rows = await (await db.execute(f"select {FIELDS} from messages m where m.chat_id = %(chat)s and m.id > %(after)s and m.id < %(before)s order by m.id desc limit %(most)s", limits)).fetchall()
            if c and rows and not before:
                side = "low_read" if me[0] < who[0] else "high_read"
                await db.execute(f"update chats set {side} = %s where id = %s and {side} < %s", (rows[0][0], c[0], rows[0][0]))
            # Which ones are still there, so a message taken back disappears on the other side too, and which sessions are still on.
            kept = await (await db.execute(f"select m.id, {LIVE}, {REACTIONS} from messages m where m.chat_id = %s order by m.id desc limit %s", (limits["chat"], PAGE))).fetchall() if after else []
            return {"username": who[1], "picture": None if after or before else shown(who[3]), "state": standing(c, me, who), "follows_you": who[5], "more": len(rows) > PAGE, "messages": [out(me, *r) for r in reversed(rows[:PAGE])]} | ({"kept": [i for i, *_ in kept], "live": [i for i, live, _ in kept if live], "reactions": {i: said(me, r) for i, _, r in kept if r}} if after else {})
        return await signed_in(request, work)

    @api.post("/chats/{username}")
    async def write(request: Request, username: str):
        given = await read(request, Message, 20_000)
        tell = []  # the other person's devices, and what to show there

        async def work(db, me):
            if not given:
                return fail(422, "bad_request", "A message can have up to 1,000 characters.")
            value = given.code if given.kind == "session" else clean_song(given.song) if given.kind == "song" else ODD.sub(" ", given.text).strip()
            if not value or (given.kind == "session" and not (re.match(CODE, value) and await (await db.execute("select 1 from room_people where code = %s and user_id = %s", (value, me[0]))).fetchone())):
                return bad()
            if not await (await db.execute("select 1 from profiles where user_id = %s", (me[0],))).fetchone():
                return fail(409, "no_username", "Pick a username in Settings first, so they know who it's from.")
            who = await find(db, me, username)
            if not who or who[0] == me[0]:
                return nobody()
            # This person's row is locked, so messages sent at the same moment are all counted.
            minute, today = await (await db.execute("select count(*) filter (where created > now() - interval '1 minute'), count(*) from messages where from_user = %s and created > now() - interval '1 day'", (me[0],))).fetchone()
            if minute >= A_MINUTE or today >= A_DAY:
                return fail(429, "wait", "That's a lot of messages. Wait a little and try again.")
            c = await chat(db, me, who[0])
            how = standing(c, me, who)
            if how == "closed":
                return fail(403, "closed", f"Follow @{who[1]} first, then you can write to them.")
            if not c:
                if not who[5] and (await (await db.execute("select count(*) from chats where starter = %s and not accepted and created > now() - interval '1 day'", (me[0],))).fetchone())[0] >= NEW_A_DAY:
                    return fail(429, "wait", "You wrote to a lot of new people today. Try again tomorrow.")
                await db.execute("insert into chats (low, high, starter, accepted) values (%s, %s, %s, %s) on conflict do nothing", (min(me[0], who[0]), max(me[0], who[0]), me[0], who[5]))
                c = await chat(db, me, who[0])
                how = standing(c, me, who)
            if how == "waiting" and (await (await db.execute("select count(*) from messages where chat_id = %s and from_user = %s", (c[0], me[0]))).fetchone())[0] >= REQUEST:
                return fail(409, "waiting", f"You can write more once @{who[1]} accepts or follows you back.")
            if not c[2] and how in ("request", "open"):  # answering is accepting
                await db.execute("update chats set accepted = true, ignored = false where id = %s", (c[0],))
            i, at = await (await db.execute("insert into messages (chat_id, from_user, kind, value) values (%s, %s, %s, %s) returning id, extract(epoch from created)::bigint",
                                            (c[0], me[0], given.kind, json.dumps(value, ensure_ascii=False, separators=(",", ":"))))).fetchone()
            if how != "waiting":  # a request from someone they don't follow stays quiet
                devices = await push.devices(db, who[0])
                if devices:
                    mine = (await (await db.execute("select username from profiles where user_id = %s", (me[0],))).fetchone())[0]
                    words = f"Sent a song: {value['title']} by {value['artist']}" if given.kind == "song" else "Wants to listen together" if given.kind == "session" else value
                    tell.extend((devices, {"title": f"@{mine}", "body": words if len(words) <= TEXT else words[:TEXT - 1] + "…", "url": f"/#message-{mine}", "tag": f"chat-{mine}", "count": await unread(db, who[0]) + await asks(db, who[0])}))
            return {"id": i, "at": at, "state": "open" if how == "request" else how}
        reply = await signed_in(request, work, lock=True)
        if tell and isinstance(reply, dict):  # it's saved by now, and nobody waits for a lock
            await push.send(*tell, contact(request))
        return reply

    @api.post("/chats/{username}/{answer}")
    async def answer_request(request: Request, username: str, answer: Literal["accept", "ignore"]):
        async def work(db, me):
            who = await find(db, me, username)
            c = who and await chat(db, me, who[0])
            if not c or c[1] == me[0]:
                return nobody()
            await db.execute("update chats set accepted = %s, ignored = %s where id = %s", (answer == "accept", answer == "ignore", c[0]))
            return {"ok": True}
        return await signed_in(request, work)

    @api.post("/chats/{username}/{message}/react")
    async def react(request: Request, username: str, message: int):
        """One emoji per person on a message, once the chat is open. Only the first one on a message reaches a phone."""
        given = await read(request, Reaction)
        tell = []

        async def work(db, me):
            if not given:
                return bad()
            who = await find(db, me, username)
            c = who and await chat(db, me, who[0])
            if not c or standing(c, me, who) != "open":
                return nobody()
            on = await (await db.execute("select from_user, kind, value from messages where id = %s and chat_id = %s", (message if 0 < message < 2**63 else 0, c[0]))).fetchone()
            if not on:
                return fail(404, "gone", "That message isn't there any more.")
            new = await (await db.execute("insert into message_reactions (message_id, user_id, emoji) values (%s, %s, %s) on conflict do nothing returning 1", (message, me[0], given.emoji))).fetchone()
            if not new:
                await db.execute("update message_reactions set emoji = %s where message_id = %s and user_id = %s", (given.emoji, message, me[0]))
            elif given.emoji and on[0] != me[0] and (devices := await push.devices(db, who[0])):
                mine, value = (await (await db.execute("select username from profiles where user_id = %s", (me[0],))).fetchone())[0], json.loads(on[2])
                words = value["title"] if on[1] == "song" else "Listen together" if on[1] == "session" else value
                tell.extend((devices, {"title": f"@{mine}", "body": f"{given.emoji} to: {words if len(words) <= 80 else words[:79] + '…'}", "url": f"/#message-{mine}", "tag": f"react-{mine}", "count": await unread(db, who[0]) + await asks(db, who[0])}))
            return {"ok": True}
        reply = await signed_in(request, work)
        if tell and isinstance(reply, dict):
            await push.send(*tell, contact(request))
        return reply

    @api.delete("/chats/{username}/{message}")
    async def take_back(request: Request, username: str, message: int):
        """One's own message, for both."""
        async def work(db, me):
            await db.execute("delete from messages where id = %s and from_user = %s", (message if 0 < message < 2**63 else 0, me[0]))
            return {"ok": True}
        return await signed_in(request, work)
