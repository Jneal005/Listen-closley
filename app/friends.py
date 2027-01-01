"""Friend requests. Friends are two people who follow each other; a request that's accepted makes both follow the other.
Nobody is told that a request was ignored, and taking one back and asking again doesn't bring it up once more."""
from __future__ import annotations

from typing import Literal

from fastapi import Request
from pydantic import BaseModel

from .people import FOLLOWS, asks, find
from .messages import unread as unread_chats

A_DAY, IN_ALL = 30, 300  # requests one person can send a day, and have open


class Step(BaseModel):
    do: Literal["ask", "accept", "ignore", "cancel", "end"]


def add(api, signed_in, read, fail, push, contact):
    @api.post("/people/{username}/friend")
    async def friend(request: Request, username: str):
        given = await read(request, Step)
        tell = []  # the other person's devices, and what to show there

        async def work(db, me):
            if not given:
                return fail(422, "bad_request", "That couldn't be read.")
            mine = await (await db.execute("select username from profiles where user_id = %s", (me[0],))).fetchone()
            if not mine:
                return fail(409, "no_username", "Pick a username in Settings first, so they know who's asking.")
            who = await find(db, me, username)
            if not who:
                return fail(404, "nobody", "Nobody here has that username.")
            if who[0] == me[0]:
                return fail(422, "yourself", "That's you. Pick someone else.")
            pair = {"me": me[0], "other": who[0]}

            async def say(title: str, body: str, tag: str, **more):
                if devices := await push.devices(db, who[0]):
                    tell.extend((devices, {"title": title, "body": body, "url": f"/#person-{mine[0]}", "tag": tag, "count": await unread_chats(db, who[0]) + await asks(db, who[0]), **more}))

            async def both():
                for one in (me[0], who[0]):
                    if (await (await db.execute("select count(*) from follows where user_id = %s", (one,))).fetchone())[0] >= FOLLOWS:
                        return fail(429, "full", f"{'You' if one == me[0] else '@' + who[1]} can't have more than {FOLLOWS} people.")
                await db.execute("insert into follows (user_id, followed) values (%(me)s, %(other)s), (%(other)s, %(me)s) on conflict do nothing", pair)
                await db.execute("delete from friend_asks where (from_user = %(me)s and to_user = %(other)s) or (from_user = %(other)s and to_user = %(me)s)", pair)

            asked_me = await (await db.execute("select 1 from friend_asks where from_user = %(other)s and to_user = %(me)s and not withdrawn", pair)).fetchone()
            if given.do == "accept" and not asked_me and not (who[4] and who[5]):
                return fail(404, "gone", f"@{who[1]} took the request back.")
            if given.do in ("ask", "accept") and not (who[4] and who[5]):
                if asked_me or who[5]:  # they want this already
                    if problem := await both():
                        return problem
                    await say(f"@{mine[0]}", "Accepted your friend request." if asked_me else "You're friends on Listen now.", f"friend-{mine[0]}", told=True)
                else:
                    # This person's row is locked, so requests sent at the same moment are all counted.
                    today, open_ = await (await db.execute("select count(*) filter (where created > now() - interval '1 day'), count(*) filter (where not withdrawn) from friend_asks where from_user = %s", (me[0],))).fetchone()
                    old = await (await db.execute("select ignored, created > now() - interval '1 day' from friend_asks where from_user = %(me)s and to_user = %(other)s", pair)).fetchone()
                    if not old and (today >= A_DAY or open_ >= IN_ALL):
                        return fail(429, "wait", "You sent a lot of friend requests. Wait until some are answered, or try again tomorrow.")
                    await db.execute("insert into friend_asks (from_user, to_user) values (%(me)s, %(other)s) on conflict (from_user, to_user) do update set withdrawn = false,"
                                     " created = case when friend_asks.created < now() - interval '1 day' then now() else friend_asks.created end", pair)
                    if not old or not (old[0] or old[1]):
                        await say("Friend request", f"@{mine[0]} wants to be friends.", f"friend-{mine[0]}")
            elif given.do == "ignore":
                await db.execute("update friend_asks set ignored = true where from_user = %(other)s and to_user = %(me)s", pair)
            elif given.do == "cancel":
                await db.execute("update friend_asks set withdrawn = true where from_user = %(me)s and to_user = %(other)s", pair)
            elif given.do == "end":
                await db.execute("delete from follows where (user_id = %(me)s and followed = %(other)s) or (user_id = %(other)s and followed = %(me)s)", pair)
            now = await find(db, me, username)
            return {"follows": now[4], "follows_you": now[5], "friend": now[6]}
        reply = await signed_in(request, work, lock=True)
        if tell and isinstance(reply, dict):
            await push.send(*tell, contact(request))
        return reply
