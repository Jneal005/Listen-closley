"""Usernames, pictures, looking at each other's music, and sharing songs and playlists.

Nothing of an account shows to anyone until its owner picks a username. A private profile shows only the
username and picture. History, thumbs, likes, pasted words, email addresses and Google names are never given
out here. What one person gives another goes through `clean_song`, so it can't carry odd links or extra fields."""
from __future__ import annotations

import base64
import hashlib
import json
import re
from collections import Counter
from itertools import zip_longest
from math import sqrt
from urllib.parse import urlsplit

from fastapi import Request
from pydantic import BaseModel, Field

TABLES = """
create table if not exists profiles (user_id bigint primary key references users(id) on delete cascade, username text not null, private boolean not null default false,
  picture bytea, created timestamptz not null default now());
create unique index if not exists profiles_name on profiles (lower(username) text_pattern_ops);
create table if not exists shares (id bigint generated always as identity primary key, from_user bigint not null references users(id) on delete cascade,
  to_user bigint not null references users(id) on delete cascade, kind text not null, key text not null, value text not null, seen boolean not null default false,
  created timestamptz not null default now(), unique (from_user, to_user, kind, key));
create index if not exists shares_to on shares(to_user);
create table if not exists blocks (user_id bigint not null references users(id) on delete cascade, blocked bigint not null references users(id) on delete cascade, primary key (user_id, blocked));
create index if not exists blocks_other on blocks(blocked);
create table if not exists follows (user_id bigint not null references users(id) on delete cascade, followed bigint not null references users(id) on delete cascade, created timestamptz not null default now(), primary key (user_id, followed));
create index if not exists follows_other on follows(followed);
create table if not exists friend_asks (from_user bigint not null references users(id) on delete cascade, to_user bigint not null references users(id) on delete cascade,
  ignored boolean not null default false, withdrawn boolean not null default false, created timestamptz not null default now(), primary key (from_user, to_user));
create index if not exists friend_asks_to on friend_asks(to_user);
"""
NAME = r"[A-Za-z0-9_]{3,20}"
RESERVED = {"listen", "admin", "administrator", "owner", "support", "help", "official", "settings", "moderator", "staff", "security", "system", "team", "everyone", "nobody", "apple", "google", "youtube", "spotify"}
PICTURE = 30_000
PAGE, LISTS, SONGS, FOUND = 200, 300, 1000, 20
FOLLOWS = 500
LATELY, EACH = 40, 8  # songs friends added: in all, and from one friend
A_DAY, FROM_ONE, INBOX = 100, 50, 500  # shares one person can send a day, have waiting with someone, and have in all


class Profile(BaseModel):
    username: str = Field(pattern=f"^{NAME}$")
    private: bool


class Picture(BaseModel):
    picture: str | None = Field(max_length=PICTURE * 2)


class Blocked(BaseModel):
    blocked: bool


class Follow(BaseModel):
    follow: bool


class Report(BaseModel):
    why: str = Field(default="", max_length=300)


class Share(BaseModel):
    to: str = Field(pattern=f"^{NAME}$")
    kind: str = Field(pattern="^(song|playlist)$")
    name: str = Field(default="", max_length=200)
    note: str = Field(default="", max_length=400)
    songs: list[dict] = Field(min_length=1, max_length=SONGS)


CONTROL = re.compile(r"[\x00-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069\ud800-\udfff]")
words = lambda v, most: CONTROL.sub(" ", v).strip()[:most] if isinstance(v, str) else ""
HOSTS = {"spotify": {"open.spotify.com"}, "youtube": {"www.youtube.com", "youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"}, "apple_music": {"music.apple.com", "itunes.apple.com"}}


def address(url, allowed) -> str | None:
    """The address, if it's a plain https one on a site we expect."""
    if not isinstance(url, str) or len(url) > 1000 or re.search(r"[\s\\\x00-\x1f\x7f-\uffff]", url):
        return None
    try:
        u = urlsplit(url)
        fine = u.scheme == "https" and u.netloc == u.hostname and allowed(u.hostname)
    except ValueError:
        return None
    return url if fine else None


def clean_song(song) -> dict | None:
    """Only what's needed to show and play a song."""
    if not isinstance(song, dict) or not (title := words(song.get("title"), 300)) or not (artist := words(song.get("artist"), 300)):
        return None
    out = {"title": title, "artist": artist, "album": words(song.get("album"), 300), "genre": words(song.get("genre"), 80),
           "art_url": address(song.get("art_url"), lambda h: h.endswith(".mzstatic.com") or h == "i.ytimg.com"),
           "preview_url": address(song.get("preview_url"), lambda h: h == "audio-ssl.itunes.apple.com")}
    for k, most in (("year", 9999), ("seconds", 86400)):
        v = song.get(k)
        if str(v).isascii() and str(v).isdigit() and len(str(v)) < 6 and 0 < int(v) <= most:
            out[k] = str(v) if isinstance(v, str) else int(v)
    for k in ("artist_id", "album_id"):
        if re.fullmatch(r"[0-9]{1,20}", str(song.get(k))):
            out[k] = song[k] if isinstance(song[k], str) else int(song[k])
    for k in ("instrumental", "bare"):
        if song.get(k) is True:
            out[k] = True
    links = song.get("links") if isinstance(song.get("links"), dict) else {}
    kept = {k: {"url": url, "direct": v.get("direct") is True} for k, v in links.items()
            if k in HOSTS and isinstance(v, dict) and (url := address(v.get("url"), lambda h, k=k: h in HOSTS[k]))}
    if kept:
        out["links"] = kept
    return {k: v for k, v in out.items() if v}


clean = lambda songs: [s for s in map(clean_song, songs if isinstance(songs, list) else []) if s]
same = lambda s: f"{s['title']}\n{s['artist']}".lower()
shown = lambda picture: "data:image/jpeg;base64," + base64.b64encode(picture).decode() if picture else None
# What the person asking and the other one have blocked, either way round.
CLEAR = "not exists (select 1 from blocks b where (b.user_id = p.user_id and b.blocked = %(me)s) or (b.user_id = %(me)s and b.blocked = p.user_id))"
# The fields of a playlist's list, without its songs. Values are always JSON, but a browser could have sent any shape.
COVERS = "(select json_agg(x) from (select x from json_array_elements(case json_typeof(value::json->'songs') when 'array' then value::json->'songs' else '[]' end) x limit 12) t)"
# Whether the person asking follows the other one, and the other way round.
TIES = "exists (select 1 from follows f where f.user_id = %(me)s and f.followed = p.user_id), exists (select 1 from follows f where f.user_id = p.user_id and f.followed = %(me)s)"
FRIENDS = "exists (select 1 from follows f where f.user_id = %(me)s and f.followed = p.user_id) and exists (select 1 from follows f where f.user_id = p.user_id and f.followed = %(me)s)"
# An open friend request: "asks" if they asked me and I didn't ignore it, "asked" if I asked them.
ASK = ("(select case when a.from_user = %(me)s then 'asked' else 'asks' end from friend_asks a where not a.withdrawn and ((a.from_user = %(me)s and a.to_user = p.user_id)"
       " or (a.to_user = %(me)s and a.from_user = p.user_id and not a.ignored)) order by a.from_user = %(me)s limit 1)")
LENGTH = "case json_typeof(value::json->'songs') when 'array' then json_array_length(value::json->'songs') else 0 end"


async def mine(db, me: int) -> dict:
    """What a person's own devices need to know."""
    row = await (await db.execute("select username, private, picture from profiles where user_id = %s", (me,))).fetchone()
    return {"profile": {"username": row[0], "private": row[1], "picture": shown(row[2])} if row else None, "unseen": await unseen(db, me)}


async def asks(db, me: int) -> int:
    """How many friend requests wait for an answer."""
    return (await (await db.execute("select count(*) from friend_asks a join profiles p on p.user_id = a.from_user where a.to_user = %(me)s and not a.ignored and not a.withdrawn and " + CLEAR, {"me": me})).fetchone())[0]


async def unseen(db, me: int) -> int:
    return (await (await db.execute("select count(*) from shares s join profiles p on p.user_id = s.from_user where s.to_user = %(me)s and not s.seen and " + CLEAR, {"me": me})).fetchone())[0]



async def find(db, me, username: str):
    """Someone by username: id, username, private, picture, whether I follow them, whether they follow me, an open friend request (see ASK). Not if either has blocked the other."""
    if not re.fullmatch(NAME, username):
        return None
    return await (await db.execute(f"select p.user_id, p.username, p.private, p.picture, {TIES}, {ASK} from profiles p where lower(p.username) = %(who)s and " + CLEAR,
                                   {"who": username.lower(), "me": me[0]})).fetchone()


MATCHED, MIXED, ENOUGH = 1000, 30, 5
lead = lambda artist: re.split(r",| & | x | feat\.? | ft\.? | with ", artist, flags=re.I)[0].strip().lower()


def compare(mine: list, theirs: list) -> dict:
    """A rough score from 0 to 100 for how alike two collections are, what they share, and songs both might like."""
    if min(len(mine), len(theirs)) < ENOUGH:
        return {"score": None, "songs": [], "artists": [], "mix": [], "enough": ENOUGH}
    have, other = {same(s) for s in mine}, {same(s) for s in theirs}
    both = [s for s in mine if same(s) in other]
    a, b = Counter(lead(s["artist"]) for s in mine), Counter(lead(s["artist"]) for s in theirs)
    overlap = lambda x, y: sum(sqrt(x[k] * y[k]) for k in x.keys() & y.keys()) / sqrt(x.total() * y.total()) if x and y else None
    parts = [(0.6, overlap(a, b)), (0.2, sqrt(len(both) / min(len(mine), len(theirs)))),
             (0.2, overlap(Counter(s["genre"] for s in mine if "genre" in s), Counter(s["genre"] for s in theirs if "genre" in s)))]
    parts = [(w, v) for w, v in parts if v is not None]
    score = round(100 * sum(w * v for w, v in parts) / sum(w for w, _ in parts))
    names = {lead(s["artist"]): s["artist"] for s in theirs + mine}
    artists = sorted(a.keys() & b.keys(), key=lambda k: -min(a[k], b[k]))[:8]
    # Songs only one of them has: artists they share first. Taken in turns, so neither side takes over.
    turns = [sorted((s for s in songs if same(s) not in known), key=lambda s: -min(a[lead(s["artist"])], b[lead(s["artist"])])) for songs, known in ((theirs, have), (mine, other))]
    mix = both[:MIXED // 3]
    for pair in zip_longest(*turns):
        mix += [s for s in pair if s]
    return {"score": score, "songs": both[:20], "shared": len(both), "artists": [names[k] for k in artists], "mix": mix[:MIXED]}


def add(api, signed_in, read, fail):
    """Adds these to the account's own routes, which see to signing in."""
    nobody = lambda: fail(404, "nobody", "Nobody here has that username.")
    unread = lambda: fail(422, "bad_request", "That couldn't be read.")

    @api.post("/profile")
    async def save_profile(request: Request):
        given = await read(request, Profile)

        async def work(db, me):
            import psycopg
            if not given:
                return fail(422, "bad_username", "A username is 3 to 20 letters, numbers or underscores, without spaces.")
            old = await (await db.execute("select username from profiles where user_id = %s", (me[0],))).fetchone()
            if given.username.lower() in RESERVED and not (old and old[0].lower() == given.username.lower()):
                return fail(409, "taken", "That username can't be used. Try another.")
            try:
                await db.execute("insert into profiles (user_id, username, private) values (%s, %s, %s) on conflict (user_id) do update set username = excluded.username, private = excluded.private",
                                 (me[0], given.username, given.private))
            except psycopg.errors.UniqueViolation:
                await db.rollback()
                return fail(409, "taken", "Someone already has that username. Try another.")
            return await mine(db, me[0])
        return await signed_in(request, work, lock=True)

    @api.post("/picture")
    async def save_picture(request: Request):
        given = await read(request, Picture, PICTURE * 2)

        async def work(db, me):
            image = None
            if not given:
                return fail(413, "bad_picture", "That picture is too big.")
            if given.picture:
                try:
                    image = base64.b64decode(given.picture, validate=True)
                except ValueError:
                    return unread()
                if len(image) > PICTURE or not image.startswith(b"\xff\xd8\xff") or not image.endswith(b"\xff\xd9"):
                    return fail(422, "bad_picture", "That picture can't be used. Try another one.")
            done = await (await db.execute("update profiles set picture = %s where user_id = %s returning 1", (image, me[0]))).fetchone()
            return await mine(db, me[0]) if done else fail(409, "no_username", "Pick a username first.")
        return await signed_in(request, work)

    @api.delete("/profile")
    async def remove_profile(request: Request):
        async def work(db, me):
            await db.execute("delete from profiles where user_id = %s", (me[0],))
            await db.execute("delete from shares where from_user = %s", (me[0],))
            await db.execute("delete from follows where user_id = %s or followed = %s", (me[0], me[0]))
            await db.execute("delete from friend_asks where from_user = %s or to_user = %s", (me[0], me[0]))
            await db.execute("delete from groups where owner = %s", (me[0],))
            await db.execute("delete from chats where low = %s or high = %s", (me[0], me[0]))
            await db.execute("delete from group_people where user_id = %s", (me[0],))
            return await mine(db, me[0])
        return await signed_in(request, work)

    @api.get("/people")
    async def people(request: Request, q: str = ""):
        """By the start of a username; without words, the newest public profiles."""
        async def work(db, me):
            start = q.strip().lstrip("@").lower()
            if start and not re.fullmatch(r"[a-z0-9_]{1,20}", start):
                return {"people": []}
            like = start.replace("_", r"\_") + "%"
            rows = await (await db.execute(f"select p.username, p.private, p.picture, {TIES}, {ASK} from profiles p where p.user_id <> %(me)s and " + CLEAR +
                                           (" and lower(p.username) like %(like)s order by lower(p.username)" if start else " and not p.private order by p.created desc") + " limit %(most)s",
                                           {"me": me[0], "like": like, "most": FOUND})).fetchall()
            return {"people": [face(*r) for r in rows]}
        return await signed_in(request, work)

    @api.get("/people/{username}")
    async def person(request: Request, username: str, start: int = 0):
        async def work(db, me):
            who = await find(db, me, username)
            if not who:
                return nobody()
            out = {"username": who[1], "private": who[2], "picture": shown(who[3]), "you": who[0] == me[0], "follows": who[4], "follows_you": who[5], "friend": who[6]}
            if who[2] and not out["you"]:
                return out
            total = (await (await db.execute("select count(*) from items where user_id = %s and kind = 'song' and value is not null", (who[0],))).fetchone())[0]
            rows = await (await db.execute("select value::json->'song' from items where user_id = %s and kind = 'song' and value is not null order by (value::json->'at')::text desc nulls last, key offset %s limit %s",
                                           (who[0], max(0, min(start, 10**6)), PAGE))).fetchall()
            out |= {"total": total, "songs": clean([r[0] for r in rows]), "next": start + PAGE if start + PAGE < total else None}
            if not start:
                lists = await (await db.execute(f"select key, value::json->'name', {LENGTH}, {COVERS} from items where user_id = %s and kind = 'playlist' and value is not null"
                                                " order by (value::json->'at')::text desc nulls last, key limit %s", (who[0], LISTS))).fetchall()
                out["playlists"] = [{"key": key, "name": words(name, 200) or "Playlist", "count": n, "songs": clean(few)} for key, name, n, few in lists]
            return out
        return await signed_in(request, work)

    @api.get("/people/{username}/playlists/{key}")
    async def one_playlist(request: Request, username: str, key: str):
        async def work(db, me):
            who = await find(db, me, username)
            if not who or (who[2] and who[0] != me[0]):
                return nobody()
            row = await (await db.execute("select value from items where user_id = %s and kind = 'playlist' and key = %s and value is not null", (who[0], key[:16]))).fetchone()
            if not row:
                return fail(404, "gone", "This playlist isn't here any more.")
            return {"username": who[1]} | playlist(json.loads(row[0]))
        return await signed_in(request, work)

    def playlist(p: dict) -> dict:
        return {"name": words(p.get("name"), 200) or "Playlist", "note": words(p.get("note"), 400), "songs": clean(p.get("songs"))}

    def face(username, private, picture, follows, follows_you, friend) -> dict:
        return {"username": username, "private": private, "picture": shown(picture), "follows": follows, "follows_you": follows_you, "friend": friend}

    # ---- following. Two people who follow each other are friends. It opens nothing that a private profile hides. ----
    @api.post("/people/{username}/follow")
    async def follow(request: Request, username: str):
        given = await read(request, Follow)

        async def work(db, me):
            if not given:
                return unread()
            if given.follow and not await (await db.execute("select 1 from profiles where user_id = %s", (me[0],))).fetchone():
                return fail(409, "no_username", "Pick a username in Settings first, so they know who follows them.")
            who = await find(db, me, username)
            if not who:
                return nobody()
            if who[0] == me[0]:
                return fail(422, "yourself", "That's you. Pick someone else.")
            if given.follow:
                if (await (await db.execute("select count(*) from follows where user_id = %s", (me[0],))).fetchone())[0] >= FOLLOWS:
                    return fail(429, "full", f"You can follow up to {FOLLOWS} people.")
                await db.execute("insert into follows (user_id, followed) values (%s, %s) on conflict do nothing", (me[0], who[0]))
                if who[5]:  # friends now, so nothing is left to ask
                    await db.execute("delete from friend_asks where (from_user = %s and to_user = %s) or (from_user = %s and to_user = %s)", (me[0], who[0], who[0], me[0]))
            else:
                await db.execute("delete from follows where user_id = %s and followed = %s", (me[0], who[0]))
            return {"follows": given.follow, "follows_you": who[5], "friend": None if given.follow and who[5] else who[6]}
        return await signed_in(request, work, lock=True)

    @api.get("/friends")
    async def friends(request: Request, faces: bool = True):
        """Everyone I follow, the newest of those who follow me, and open friend requests. Nobody else can ask for this list."""
        async def work(db, me):
            rows = await (await db.execute(f"select * from (select p.username, p.private, {'p.picture' if faces else 'null::bytea'}, {TIES}, {ASK}, (select max(created) from follows f where f.user_id = p.user_id and f.followed = %(me)s) at from profiles p where p.user_id in"
                                           " (select followed from follows where user_id = %(me)s union select user_id from follows where followed = %(me)s union select from_user from friend_asks where to_user = %(me)s and not ignored and not withdrawn"
                                           " union select to_user from friend_asks where from_user = %(me)s and not withdrawn) and " + CLEAR + ") t(username, private, picture, follows, follows_you, friend, at)"
                                           " order by friend is not distinct from 'asks' desc, follows desc, case when not follows then at end desc, lower(username) limit %(most)s", {"me": me[0], "most": FOLLOWS + 300})).fetchall()
            from .together import open_to_friends  # it builds on this file
            on = await open_to_friends(db, me[0])
            return {"people": [face(*r[:6]) | ({"session": on[r[0]]} if r[0] in on else {}) for r in rows]}
        return await signed_in(request, work)

    @api.get("/friends/songs")
    async def lately(request: Request):
        """What friends with a public profile put in their library last. Favorites and plays aren't mentioned."""
        async def work(db, me):
            rows = await (await db.execute(f"select p.username, s.song from profiles p cross join lateral (select value::json->'song' song, (value::json->'at')::text at from items where user_id = p.user_id and kind = 'song' and value is not null"
                                           " and (value::json->'mode')::text is distinct from '\"imported\"' order by (value::json->'at')::text desc nulls last limit %(each)s) s where not p.private and " + FRIENDS + " and " + CLEAR
                                           + " order by s.at desc nulls last limit %(most)s", {"me": me[0], "each": EACH, "most": LATELY})).fetchall()
            return {"songs": [{"song": song, "from": who} for who, raw in rows if (song := clean_song(raw))]}
        return await signed_in(request, work)

    @api.get("/people/{username}/match")
    async def match(request: Request, username: str):
        """How alike two friends' libraries and playlists are. Only for friends, and not with a private profile."""
        async def work(db, me):
            who = await find(db, me, username)
            if not who or not (who[4] and who[5]):
                return fail(404, "not_friends", "A music match needs a friend: you both have to follow each other.")
            if who[2]:
                return fail(404, "private", f"@{who[1]} keeps their library and playlists private.")
            return {"username": who[1]} | compare(await everything(db, me[0]), await everything(db, who[0]))
        return await signed_in(request, work)

    async def everything(db, user: int) -> list:
        """Songs from the library and playlists, newest first."""
        rows = await (await db.execute("select value::json->'song' from items where user_id = %s and kind = 'song' and value is not null order by (value::json->'at')::text desc nulls last limit %s", (user, MATCHED))).fetchall()
        lists = await (await db.execute("select x from items i, lateral json_array_elements(case json_typeof(i.value::json->'songs') when 'array' then i.value::json->'songs' else '[]' end) t(x) where user_id = %s and kind = 'playlist' and i.value is not null limit %s", (user, MATCHED))).fetchall()
        return list({same(s): s for s in reversed(clean([r[0] for r in rows + lists]))}.values())[::-1]

    # ---- sharing ----
    @api.post("/shares")
    async def share(request: Request):
        given = await read(request, Share, 1_500_000)

        async def work(db, me):
            if not given:
                return fail(422, "bad_request", f"That can't be shared. A playlist can have up to {SONGS} songs.")
            if not await (await db.execute("select 1 from profiles where user_id = %s", (me[0],))).fetchone():
                return fail(409, "no_username", "Pick a username first, so they know who it's from.")
            to, songs = await find(db, me, given.to), clean(given.songs)
            if not to:
                return nobody()
            if to[0] == me[0]:
                return fail(422, "yourself", "That's you. Pick someone else.")
            if not songs or (given.kind == "song" and len(songs) != 1):
                return unread()
            value = songs[0] if given.kind == "song" else playlist({"name": given.name, "note": given.note, "songs": songs})
            key = same(songs[0]) if given.kind == "song" else value["name"].lower()
            # This person's row is locked, so shares sent at the same moment are all counted.
            today, old = await (await db.execute("select count(*) filter (where created > now() - interval '1 day'), coalesce(bool_or(to_user = %s and kind = %s and key = %s), false) from shares where from_user = %s",
                                                 (to[0], given.kind, key, me[0]))).fetchone()
            inbox, waiting = await (await db.execute("select count(*), count(*) filter (where from_user = %s) from shares where to_user = %s", (me[0], to[0]))).fetchone()
            if today >= A_DAY:
                return fail(429, "wait", "That's a lot of sharing for one day. Try again tomorrow.")
            if not old and (waiting >= FROM_ONE or inbox >= INBOX):
                return fail(429, "full", f"{to[1]} has too many shared things waiting. They need to remove some first.")
            await db.execute("insert into shares (from_user, to_user, kind, key, value) values (%s, %s, %s, %s, %s) on conflict (from_user, to_user, kind, key)"
                             " do update set value = excluded.value, seen = false, created = now()", (me[0], to[0], given.kind, key, json.dumps(value, ensure_ascii=False, separators=(",", ":"))))
            return {"ok": True, "to": to[1]}
        return await signed_in(request, work, lock=True)

    @api.get("/shares")
    async def shares(request: Request):
        async def work(db, me):
            rows = await (await db.execute(f"select s.id, s.kind, s.seen, extract(epoch from s.created)::bigint, p.username, case s.kind when 'song' then value end, value::json->'name', {LENGTH}, {COVERS}"
                                           " from shares s join profiles p on p.user_id = s.from_user where s.to_user = %(me)s and " + CLEAR + " order by s.created desc, s.id desc", {"me": me[0]})).fetchall()
            faces = await (await db.execute("select p.username, p.picture from profiles p where p.user_id in (select from_user from shares where to_user = %s)", (me[0],))).fetchall()
            senders = {r[4] for r in rows}
            return {"list": [{"id": i, "kind": kind, "new": not seen, "at": at, "from": who} | ({"song": json.loads(song)} if kind == "song" else {"name": name, "count": n, "songs": few or []})
                             for i, kind, seen, at, who, song, name, n, few in rows], "pictures": {who: shown(p) for who, p in faces if p and who in senders}}
        return await signed_in(request, work)

    @api.get("/shares/{number}")
    async def one_share(request: Request, number: int):
        async def work(db, me):
            row = await (await db.execute("select p.username, s.kind, s.value from shares s join profiles p on p.user_id = s.from_user where s.id = %(id)s and s.to_user = %(me)s and " + CLEAR,
                                          {"id": number if 0 < number < 2**63 else 0, "me": me[0]})).fetchone()
            if not row:
                return fail(404, "gone", "This isn't here any more.")
            return {"from": row[0], "kind": row[1]} | ({"song": json.loads(row[2])} if row[1] == "song" else json.loads(row[2]))
        return await signed_in(request, work)

    @api.post("/shares/seen")
    async def see_all(request: Request):
        async def work(db, me):
            await db.execute("update shares set seen = true where to_user = %s and not seen", (me[0],))
            return {"ok": True}
        return await signed_in(request, work)

    @api.delete("/shares/{number}")
    async def remove_share(request: Request, number: int):
        async def work(db, me):
            await db.execute("delete from shares where id = %s and to_user = %s", (number if 0 < number < 2**63 else 0, me[0]))
            return {"ok": True}
        return await signed_in(request, work)

    # ---- keeping people away ----
    @api.get("/blocked")
    async def blocked(request: Request):
        async def work(db, me):
            rows = await (await db.execute("select p.username from blocks b join profiles p on p.user_id = b.blocked where b.user_id = %s order by lower(p.username)", (me[0],))).fetchall()
            return {"people": [r[0] for r in rows]}
        return await signed_in(request, work)

    @api.post("/people/{username}/block")
    async def block(request: Request, username: str):
        given = await read(request, Blocked)

        async def work(db, me):
            if not given:
                return unread()
            row = await (await db.execute("select user_id from profiles where lower(username) = %s and user_id <> %s", (username.lower()[:20], me[0]))).fetchone()
            if not row:
                return nobody()
            if given.blocked:
                await db.execute("insert into blocks (user_id, blocked) values (%s, %s) on conflict do nothing", (me[0], row[0]))
                await db.execute("delete from follows where (user_id = %s and followed = %s) or (user_id = %s and followed = %s)", (me[0], row[0], row[0], me[0]))
                await db.execute("delete from friend_asks where (from_user = %s and to_user = %s) or (from_user = %s and to_user = %s)", (me[0], row[0], row[0], me[0]))
                await db.execute("delete from group_people m using groups g where g.id = m.group_id and ((g.owner = %s and m.user_id = %s) or (g.owner = %s and m.user_id = %s))", (me[0], row[0], row[0], me[0]))
            else:
                await db.execute("delete from blocks where user_id = %s and blocked = %s", (me[0], row[0]))
            return {"ok": True}
        return await signed_in(request, work)

    @api.post("/people/{username}/report")
    async def report(request: Request, username: str):
        """Lands in the owner's suggestion list. Who sent it isn't shown, and is forgotten after a day."""
        given = await read(request, Report)

        async def work(db, me):
            row = await (await db.execute("select username from profiles where lower(username) = %s", (username.lower()[:20],))).fetchone()
            if not given or not row:
                return nobody()
            place = hashlib.sha256(f"report {me[0]}".encode()).hexdigest()
            near = (await (await db.execute("select count(*) from suggestions where place = %s and created > now() - interval '1 day'", (place,))).fetchone())[0]
            if near >= 5:
                return fail(429, "wait", "That's enough reports for today. Thank you.")
            await db.execute("insert into suggestions (text, place) values (%s, %s)", (f"Report about the profile {row[0]}: {words(given.why, 300) or 'no reason given'}", place))
            return {"ok": True}
        return await signed_in(request, work, lock=True)
