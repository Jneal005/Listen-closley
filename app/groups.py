"""Playlists that friends make together. Unlike a shared copy, there is one list, kept online, and everyone in
it adds songs. Only the person who made it chooses who's in, and only from their friends, so nobody can be put
in a stranger's list. Each song shows who added it; that person and the maker can take it out."""
from __future__ import annotations

import json

from fastapi import Request
from pydantic import BaseModel, Field

from .people import CLEAR, NAME, clean, same, shown, words

TABLES = """
create table if not exists groups (id bigint generated always as identity primary key, owner bigint not null references users(id) on delete cascade, name text not null,
  rev bigint not null default 1, updated timestamptz not null default now());
create index if not exists groups_owner on groups(owner);
create table if not exists group_people (group_id bigint not null references groups(id) on delete cascade, user_id bigint not null references users(id) on delete cascade,
  told boolean not null default false, seen bigint not null default 0, primary key (group_id, user_id));
create index if not exists group_people_user on group_people(user_id);
create table if not exists group_songs (id bigint generated always as identity primary key, group_id bigint not null references groups(id) on delete cascade, user_id bigint references users(id) on delete set null,
  key text not null, value text not null, unique (group_id, key));
"""
SONGS, PEOPLE, OWN, AT_ONCE = 500, 20, 50, 500
FRIENDS = "exists (select 1 from follows f where f.user_id = %(me)s and f.followed = p.user_id) and exists (select 1 from follows f where f.user_id = p.user_id and f.followed = %(me)s)"


class Group(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    songs: list[dict] = Field(default=[], max_length=AT_ONCE)


class Songs(BaseModel):
    songs: list[dict] = Field(min_length=1, max_length=AT_ONCE)


class Member(BaseModel):
    username: str = Field(pattern=f"^{NAME}$")
    member: bool


async def untold(db, me: int) -> int:
    """Lists this person was put in and hasn't seen yet."""
    return (await (await db.execute("select count(*) from group_people where user_id = %s and not told", (me,))).fetchone())[0]


def add(api, signed_in, read, fail):
    gone = lambda: fail(404, "gone", "This playlist isn't here any more, or you're not in it.")
    bad = lambda: fail(422, "bad_request", "That couldn't be read.")
    number = lambda n: n if 0 < n < 2**63 else 0

    async def member(db, me, group: int):
        """The list, locked, if this person is in it: id, owner, name, rev."""
        return await (await db.execute("select g.id, g.owner, g.name, g.rev from groups g join group_people m on m.group_id = g.id where g.id = %s and m.user_id = %s for update of g", (number(group), me[0]))).fetchone()

    async def put(db, me, group: int, songs: list) -> int:
        """Adds songs that aren't there yet. Returns how many, or -1 if there's no room."""
        have = {k for k, in await (await db.execute("select key from group_songs where group_id = %s", (group,))).fetchall()}
        fresh = {}
        for s in songs:
            if same(s) not in have:
                fresh.setdefault(same(s), s)
        if len(have) + len(fresh) > SONGS:
            return -1
        async with db.cursor() as cur:
            await cur.executemany("insert into group_songs (group_id, user_id, key, value) values (%s, %s, %s, %s)",
                                  [(group, me[0], k, json.dumps(s, ensure_ascii=False, separators=(",", ":"))) for k, s in fresh.items()])
        return len(fresh)

    async def touch(db, me, group: int):
        rev = (await (await db.execute("update groups set rev = rev + 1, updated = now() where id = %s returning rev", (group,))).fetchone())[0]
        await db.execute("update group_people set seen = %s where group_id = %s and user_id = %s", (rev, group, me[0]))  # one's own changes aren't news

    @api.get("/groups")
    async def groups(request: Request):
        async def work(db, me):
            rows = await (await db.execute("select g.id, g.name, p.username, g.rev > m.seen, (select count(*) from group_songs s where s.group_id = g.id), (select count(*) from group_people x where x.group_id = g.id),"
                                           " (select json_agg(v::json) from (select value v from group_songs s where s.group_id = g.id order by s.id limit 12) t)"
                                           " from group_people m join groups g on g.id = m.group_id left join profiles p on p.user_id = g.owner where m.user_id = %s order by g.updated desc limit 200", (me[0],))).fetchall()
            return {"list": [{"id": i, "name": name, "by": by, "new": new, "count": n, "people": people, "songs": few or []} for i, name, by, new, n, people, few in rows]}
        return await signed_in(request, work)

    @api.post("/groups/told")
    async def told(request: Request):
        async def work(db, me):
            await db.execute("update group_people set told = true where user_id = %s and not told", (me[0],))
            return {"ok": True}
        return await signed_in(request, work)

    @api.post("/groups")
    async def make(request: Request):
        given = await read(request, Group, 1_500_000)

        async def work(db, me):
            name = words(given.name, 80) if given else ""
            if not name:
                return bad()
            if not await (await db.execute("select 1 from profiles where user_id = %s", (me[0],))).fetchone():
                return fail(409, "no_username", "Pick a username in Settings first, so others know who's there.")
            if (await (await db.execute("select count(*) from groups where owner = %s", (me[0],))).fetchone())[0] >= OWN:
                return fail(429, "full", f"You can make up to {OWN} playlists together. Delete one first.")
            group = (await (await db.execute("insert into groups (owner, name) values (%s, %s) returning id", (me[0], name))).fetchone())[0]
            await db.execute("insert into group_people (group_id, user_id, told) values (%s, %s, true)", (group, me[0]))
            await put(db, me, group, clean(given.songs))
            await touch(db, me, group)
            return {"id": group}
        return await signed_in(request, work, lock=True)

    @api.get("/groups/{group}")
    async def one(request: Request, group: int, rev: int = 0):
        async def work(db, me):
            g = await (await db.execute("select g.id, g.owner, g.name, g.rev, m.seen from groups g join group_people m on m.group_id = g.id where g.id = %s and m.user_id = %s", (number(group), me[0]))).fetchone()
            if not g:
                return gone()
            if g[3] == rev:
                return {"same": True}
            if g[4] != g[3]:
                await db.execute("update group_people set seen = %s, told = true where group_id = %s and user_id = %s", (g[3], g[0], me[0]))
            songs = await (await db.execute("select s.id, s.value, p.username, s.user_id = %s from group_songs s left join profiles p on p.user_id = s.user_id where s.group_id = %s order by s.id", (me[0], g[0]))).fetchall()
            people = await (await db.execute("select p.username, p.picture, p.user_id = %s from group_people m join profiles p on p.user_id = m.user_id where m.group_id = %s order by p.user_id <> %s, lower(p.username)", (g[1], g[0], g[1]))).fetchall()
            mine = g[1] == me[0]
            return {"id": g[0], "name": g[2], "rev": g[3], "yours": mine, "people": [{"username": u, "picture": shown(p), "made": made} for u, p, made in people],
                    "songs": [{"id": i, "song": json.loads(v), "by": by, "yours": mine or bool(own)} for i, v, by, own in songs]}
        return await signed_in(request, work)

    @api.post("/groups/{group}/name")
    async def rename(request: Request, group: int):
        given = await read(request, Group)

        async def work(db, me):
            name, g = words(given.name, 80) if given else "", await member(db, me, group)
            if not g or g[1] != me[0]:
                return gone()
            if not name:
                return bad()
            await db.execute("update groups set name = %s where id = %s", (name, g[0]))
            await touch(db, me, g[0])
            return {"ok": True}
        return await signed_in(request, work)

    @api.delete("/groups/{group}")
    async def leave(request: Request, group: int):
        """The maker deletes it for everyone. Anyone else only leaves; the songs they added stay."""
        async def work(db, me):
            g = await member(db, me, group)
            if g and g[1] == me[0]:
                await db.execute("delete from groups where id = %s", (g[0],))
            elif g:
                await db.execute("delete from group_people where group_id = %s and user_id = %s", (g[0], me[0]))
                await db.execute("update groups set rev = rev + 1 where id = %s", (g[0],))
            return {"ok": True}
        return await signed_in(request, work)

    @api.post("/groups/{group}/songs")
    async def add_songs(request: Request, group: int):
        given = await read(request, Songs, 1_500_000)

        async def work(db, me):
            g, songs = await member(db, me, group), clean(given.songs) if given else []
            if not g:
                return gone()
            if not songs:
                return bad()
            added = await put(db, me, g[0], songs)
            if added < 0:
                return fail(413, "full", f"A playlist you make together holds up to {SONGS} songs.")
            if added:
                await touch(db, me, g[0])
            return {"added": added}
        return await signed_in(request, work)

    @api.delete("/groups/{group}/songs/{song}")
    async def take_out(request: Request, group: int, song: int):
        async def work(db, me):
            g = await member(db, me, group)
            if not g:
                return gone()
            done = await (await db.execute("delete from group_songs where id = %s and group_id = %s and (user_id = %s or %s) returning 1", (number(song), g[0], me[0], g[1] == me[0]))).fetchone()
            if not done:
                return fail(403, "forbidden", "Only the person who added a song, or who made the playlist, can take it out.")
            await touch(db, me, g[0])
            return {"ok": True}
        return await signed_in(request, work)

    @api.post("/groups/{group}/people")
    async def people(request: Request, group: int):
        given = await read(request, Member)

        async def work(db, me):
            g = await member(db, me, group)
            if not g or g[1] != me[0]:
                return gone()
            if not given:
                return bad()
            who = await (await db.execute(f"select p.user_id, {FRIENDS} from profiles p where lower(p.username) = %(who)s and p.user_id <> %(me)s" + (" and " + CLEAR if given.member else ""), {"who": given.username.lower(), "me": me[0]})).fetchone()
            if not who or (given.member and not who[1]):
                return fail(404, "not_friends", "You can add friends, which means you follow each other.")
            if given.member:
                if (await (await db.execute("select count(*) from group_people where group_id = %s", (g[0],))).fetchone())[0] >= PEOPLE:
                    return fail(429, "full", f"Up to {PEOPLE} people can make a playlist together.")
                await db.execute("insert into group_people (group_id, user_id) values (%s, %s) on conflict do nothing", (g[0], who[0]))
            else:
                await db.execute("delete from group_people where group_id = %s and user_id = %s", (g[0], who[0]))
            await touch(db, me, g[0])
            return {"ok": True}
        return await signed_in(request, work)
