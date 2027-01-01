"""Usernames, other people's music and sharing, against a real Postgres like test_accounts."""
import base64
import json

import pytest

from app.people import clean_song, compare

from .test_accounts import OURS, URL, google, needs_database, new, sync  # noqa: F401

JPEG = b"\xff\xd8\xff" + b"x" * 50 + b"\xff\xd9"
pic = lambda b: base64.b64encode(b).decode()


def get(c, path):
    return c.get("/api/account" + path, headers=OURS)


def post(c, path, **body):
    return c.post("/api/account" + path, json=body, headers=OURS)


def named(new, who, name=None, private=False):
    c = new(who)
    assert post(c, "/profile", username=name or who, private=private).status_code == 200
    return c


def song(title, **more):
    return {"title": title, "artist": "Band", **more}


def entry(title, at, **more):
    return {"id": "x", "at": at, "mode": "listen", "fav": True, "times": 3, "song": song(title, heard_at="0:12", **more)}


def test_songs_from_others_are_cleaned():
    fine = {"title": "A", "artist": "B", "album": "C", "year": 1999, "seconds": 200, "artist_id": "12", "album_id": 34, "bare": True,
            "art_url": "https://is1-ssl.mzstatic.com/a.jpg", "preview_url": "https://audio-ssl.itunes.apple.com/a.m4a",
            "links": {"youtube": {"url": "https://www.youtube.com/watch?v=abcdefghijk", "direct": True}}}
    assert clean_song({**fine, "heard_at": "0:12", "score": 9, "fav": True, "lyrics": ["x"]}) == fine
    for bad in ("javascript:alert(1)", "http://open.spotify.com/x", "https://open.spotify.com@evil.test/", "https://evil.test/open.spotify.com", "https://open.spotify.com:8080/", "//open.spotify.com",
                "https://open.spotify.com\\@evil.test", "https://[", 5, None):
        assert clean_song({"title": "A", "artist": "B", "art_url": bad, "preview_url": bad, "links": {"spotify": {"url": bad, "direct": True}, "evil": {"url": bad}}}) == {"title": "A", "artist": "B"}
    assert clean_song({"title": "A\u202e\x00b", "artist": "B", "album": ["x"], "seconds": -1, "year": "²", "artist_id": "1;2", "links": "x"}) == {"title": "A  b", "artist": "B"}
    assert clean_song({"title": " ", "artist": "B"}) is None and clean_song("x") is None
    assert len(clean_song({"title": "x" * 9999, "artist": "B"})["title"]) == 300


@needs_database
def test_usernames(new):
    ann, bob = new("ann"), new("bob")
    assert get(ann, "").json()["profile"] is None
    for name in ("ab", "x" * 21, "a b", "a-b", "é" * 4, "<b>x", ""):
        assert post(ann, "/profile", username=name, private=False).status_code == 422, name
    assert post(ann, "/profile", username="Listen", private=False).status_code == 409
    assert post(ann, "/profile", username="Ann_1", private=False).json() == {"profile": {"username": "Ann_1", "private": False, "picture": None}, "unseen": 0}
    assert post(bob, "/profile", username="ann_1", private=False).json()["error"]["code"] == "taken"
    assert get(bob, "").json()["profile"] is None
    assert post(ann, "/profile", username="ANN_1", private=True).json()["profile"]["username"] == "ANN_1"  # changes to one's own name are fine
    assert post(bob, "/profile", username="bob", private=False).status_code == 200
    assert post(new(), "/profile", username="eve", private=False).status_code == 401
    assert ann.post("/api/account/profile", json={"username": "x_x", "private": False}).status_code == 403  # another website


@needs_database
def test_pictures(new):
    ann = new("ann")
    assert post(ann, "/picture", picture=pic(JPEG)).json()["error"]["code"] == "no_username"
    post(ann, "/profile", username="ann", private=True)
    assert post(ann, "/picture", picture=pic(JPEG)).json()["profile"]["picture"] == "data:image/jpeg;base64," + pic(JPEG)
    for bad in (pic(b"<svg onload=1>"), "not base64!", pic(JPEG[:-2] + b"x" * 40000 + b"\xff\xd9"), pic(b"\x89PNG")):
        assert post(ann, "/picture", picture=bad).status_code in (413, 422)
    found = get(new("bob"), "/people?q=an").json()["people"]
    assert found == [{"username": "ann", "private": True, "picture": "data:image/jpeg;base64," + pic(JPEG), "follows": False, "follows_you": False, "friend": None}]
    assert post(ann, "/picture", picture=None).json()["profile"]["picture"] is None


@needs_database
def test_what_others_see(new):
    ann, bob = new("ann"), new("bob")
    assert sync(ann, 0, ("song", "a1", entry("Old", 5)), ("song", "a2", entry("New", 9, art_url="https://evil.test/x.png")), ("playlist", "p1", {"id": 1, "name": "Mix", "note": "hi", "from": "secret", "at": 3, "songs": [song("One"), song("Two"), {"bad": 1}]}),
                ("playlist", "p2", {"odd": True}), ("play", "b1", {"at": 1, "song": song("Played")}), ("words", "c1", {"key": "k", "text": "pasted"}), ("rating", "d1", {"value": -1, "song": song("Hated")})).json()["saved"]
    everything = lambda: [get(bob, p) for p in ("/people", "/people?q=a", "/people/ann", "/people/Ann", "/people/ann/playlists/p1")]
    assert all("Mix" not in r.text and "ann" not in r.text.lower() for r in everything())  # no username yet: not there at all
    post(ann, "/profile", username="Ann", private=False)
    assert [p["username"] for p in get(bob, "/people").json()["people"]] == ["Ann"]
    page = get(bob, "/people/ann").json()
    assert page["songs"] == [song("New"), song("Old")] and page["total"] == 2 and page["next"] is None and page["you"] is False
    assert page["playlists"] == [{"key": "p1", "name": "Mix", "count": 3, "songs": [song("One"), song("Two")]}, {"key": "p2", "name": "Playlist", "count": 0, "songs": []}]
    assert get(bob, "/people/ann/playlists/p1").json() == {"username": "Ann", "name": "Mix", "note": "hi", "songs": [song("One"), song("Two")]}
    for r in everything():
        assert not any(x in r.text for x in ("Played", "pasted", "Hated", "secret", "fav", "times", "heard_at", "evil", '"at"'))
    # Private: the name can be found, and nothing else.
    post(ann, "/profile", username="Ann", private=True)
    assert get(bob, "/people").json()["people"] == [] and get(bob, "/people?q=ann").json()["people"][0]["private"] is True
    assert get(bob, "/people/ann").json() == {"username": "Ann", "private": True, "picture": None, "you": False, "follows": False, "follows_you": False, "friend": None}
    assert get(bob, "/people/ann/playlists/p1").status_code == 404
    assert get(ann, "/people/ann").json()["total"] == 2  # but they see their own
    assert get(new(), "/people/ann").status_code == 401 and bob.get("/api/account/people/ann").status_code == 403


@needs_database
def test_long_libraries_come_in_parts(new, monkeypatch):
    monkeypatch.setattr("app.people.PAGE", 2)
    ann, bob = named(new, "ann"), new("bob")
    sync(ann, 0, *[("song", f"s{n}", entry(f"S{n}", 1700000000000 + n)) for n in range(5)])
    titles, start = [], 0
    while start is not None:
        page = get(bob, f"/people/ann?start={start}").json()
        assert ("playlists" in page) == (start == 0)
        titles += [s["title"] for s in page["songs"]]
        start = page["next"]
    assert titles == ["S4", "S3", "S2", "S1", "S0"]


@needs_database
def test_searching(new):
    for n in ("a_b", "axb", "Abby"):
        named(new, n.lower(), n)
    bob = new("bob")
    names = lambda q: [p["username"] for p in bob.get("/api/account/people", params={"q": q}, headers=OURS).json()["people"]]
    assert names("a_") == ["a_b"] and names("@ab") == ["Abby"] and names("%") == [] and names("a' or 1=1") == [] and len(names("a")) == 3


@needs_database
def test_sharing(new):
    ann, bob, eve = new("ann"), named(new, "bob", private=True), named(new, "eve")
    give = lambda c=ann, **kw: post(c, "/shares", **{"to": "BOB", "kind": "song", "songs": [song("One", art_url="https://evil.test/1")], **kw})
    assert give().json()["error"]["code"] == "no_username"
    post(ann, "/profile", username="ann", private=False)
    post(ann, "/picture", picture=pic(JPEG))
    assert give().json() == {"ok": True, "to": "bob"}
    assert give(kind="playlist", name="Mix\u0000", note="n", songs=[song(f"S{n}") for n in range(20)]).status_code == 200
    assert give(to="ann").json()["error"]["code"] == "yourself" and give(to="nobody_here").status_code == 404
    assert give(songs=[]).status_code == 422 and give(songs=[song("a"), song("b")]).status_code == 422 and give(songs=[{"title": "x"}]).status_code == 422
    assert give(kind="playlist", songs=[song("x")] * 1001).status_code == 422
    assert get(bob, "").json()["unseen"] == 2 and sync(bob).json()["unseen"] == 2
    box = get(bob, "/shares").json()
    lst, one = box["list"]
    assert lst["name"] == "Mix" and lst["count"] == 20 and len(lst["songs"]) == 12 and lst["new"] and lst["from"] == "ann"
    assert one["song"] == song("One") and box["pictures"] == {"ann": "data:image/jpeg;base64," + pic(JPEG)}
    assert len(get(bob, f"/shares/{lst['id']}").json()["songs"]) == 20
    assert get(ann, f"/shares/{lst['id']}").status_code == 404 and get(eve, f"/shares/{lst['id']}").status_code == 404 and get(eve, "/shares").json()["list"] == []
    eve.delete(f"/api/account/shares/{lst['id']}", headers=OURS)
    post(bob, "/shares/seen")
    assert get(bob, "").json()["unseen"] == 0 and len(get(bob, "/shares").json()["list"]) == 2
    give()  # again: no second copy, but new once more
    box = get(bob, "/shares").json()["list"]
    assert [(x["kind"], x["new"]) for x in box] == [("song", True), ("playlist", False)]
    bob.delete(f"/api/account/shares/{box[0]['id']}", headers=OURS)
    assert len(get(bob, "/shares").json()["list"]) == 1


@needs_database
def test_sharing_has_limits(new, monkeypatch):
    monkeypatch.setattr("app.people.A_DAY", 4); monkeypatch.setattr("app.people.FROM_ONE", 2)
    ann, _, _ = named(new, "ann"), named(new, "bob"), named(new, "eve")
    give = lambda to, title: post(ann, "/shares", to=to, kind="song", songs=[song(title)]).status_code
    assert [give("bob", "1"), give("bob", "2"), give("bob", "3"), give("bob", "2"), give("eve", "1"), give("eve", "2"), give("eve", "1")] == [200, 200, 429, 200, 200, 200, 429]


@needs_database
def test_blocking_and_reporting(new):
    ann, bob = named(new, "ann"), named(new, "bob")
    give = lambda c, to: post(c, "/shares", to=to, kind="song", songs=[song("One")])
    give(ann, "bob")
    assert post(bob, "/people/ann/block", blocked=True).status_code == 200 and get(bob, "/blocked").json() == {"people": ["ann"]}
    for a, b in ((ann, "bob"), (bob, "ann")):
        assert get(a, "/people").json()["people"] == [] and get(a, f"/people/{b}").status_code == 404 and give(a, b).status_code == 404
    assert get(bob, "/shares").json() == {"list": [], "pictures": {}} and get(bob, "").json()["unseen"] == 0 and get(ann, "/blocked").json()["people"] == []
    post(bob, "/people/ann/block", blocked=False)
    assert get(ann, "/people/bob").status_code == 200 and len(get(bob, "/shares").json()["list"]) == 1
    assert [post(bob, "/people/ann/report", why="rude").status_code for _ in range(6)] == [200] * 5 + [429]
    import psycopg
    with psycopg.connect(URL) as db:
        assert db.execute("select text from suggestions limit 1").fetchone()[0] == "Report about the profile ann: rude"


@needs_database
def test_following(new):
    ann, bob, eve = new("ann"), named(new, "bob", private=True), named(new, "eve")
    follow = lambda c, who, on=True: post(c, f"/people/{who}/follow", follow=on)
    ties = lambda c: [(p["username"], p["follows"], p["follows_you"]) for p in get(c, "/friends").json()["people"]]
    assert follow(ann, "bob").json()["error"]["code"] == "no_username"
    post(ann, "/profile", username="ann", private=False)
    assert follow(ann, "ann").status_code == 422 and follow(ann, "nobody_x").status_code == 404 and follow(new(), "bob").status_code == 401
    assert follow(ann, "BOB").json() == {"follows": True, "follows_you": False, "friend": None} == follow(ann, "bob").json()
    follow(eve, "ann")
    assert get(ann, "/friends?faces=false").json() == get(ann, "/friends").json()
    assert ties(ann) == [("bob", True, False), ("eve", False, True)] and ties(bob) == [("ann", False, True)]
    page = get(ann, "/people/bob").json()
    assert page["follows"] is True and "songs" not in page and get(ann, "/people/bob/playlists/p1").status_code == 404  # private stays private
    assert follow(bob, "ann").json() == {"follows": True, "follows_you": True, "friend": None} and ties(bob) == [("ann", True, True)]
    assert follow(bob, "ann", False).json()["follows"] is False and ties(ann)[0] == ("bob", True, False)
    # Blocking ends it both ways, for good.
    follow(bob, "ann"); post(bob, "/people/ann/block", blocked=True)
    assert ties(ann) == [("eve", False, True)] and ties(bob) == [] and follow(ann, "bob").status_code == 404
    post(bob, "/people/ann/block", blocked=False)
    assert ties(bob) == [] and ties(ann) == [("eve", False, True)]
    eve.delete("/api/account/profile", headers=OURS); post(eve, "/profile", username="eve", private=False)
    assert ties(ann) == [] == ties(eve)


@needs_database
def test_leaving(new):
    ann, bob = named(new, "ann"), named(new, "bob")
    post(ann, "/shares", to="bob", kind="song", songs=[song("One")])
    sync(ann, 0, ("song", "a1", entry("Mine", 1)))
    assert ann.delete("/api/account/profile", headers=OURS).json()["profile"] is None
    assert get(bob, "/people/ann").status_code == 404 and get(bob, "/shares").json()["list"] == [] and len(sync(ann).json()["news"]) == 1  # the music stays
    post(ann, "/profile", username="ann", private=False)
    post(ann, "/shares", to="bob", kind="song", songs=[song("One")]); post(bob, "/people/ann/block", blocked=True)
    assert ann.delete("/api/account", headers=OURS).status_code == 200
    import psycopg
    with psycopg.connect(URL) as db:
        assert db.execute("select (select count(*) from shares) + (select count(*) from blocks) + (select count(*) from profiles)").fetchone()[0] == 1


def test_comparing():
    by = lambda artist, *titles, **more: [{"title": t, "artist": artist, **more} for t in titles]
    a, b = by("Abba", "1", "2", "3") + by("Blur", "4", "5"), by("Abba feat. Cher", "6") + by("ABBA", "1", "7") + by("Cure", "8", "9")
    got = compare(a, b)
    assert 30 < got["score"] < 80 and got["shared"] == 1 and got["songs"] == by("Abba", "1") and got["artists"] == ["Abba"]
    titles = [s["title"] for s in got["mix"]]
    assert titles[:3] == ["1", "6", "2"] and sorted(titles) == list("123456789")
    assert compare(a, a)["score"] == 100 and compare(a, by("Zed", *"abcde"))["score"] == 0
    assert compare(a, b[:2])["score"] is None


@needs_database
def test_friends_songs_and_match(new):
    ann, bob, eve = named(new, "ann"), named(new, "bob"), named(new, "eve")
    sync(ann, 0, *[("song", f"s{n}", entry(f"S{n}", 1700000000000 + n)) for n in range(12)], ("song", "im", {**entry("Brought", 1800000000000), "mode": "imported"}), ("play", "p", {"at": 1, "song": song("Played")}))
    sync(bob, 0, *[("song", f"s{n}", entry(f"S{n}", n)) for n in range(6, 9)], ("playlist", "l", {"name": "x", "songs": [song("L1"), song("L2"), 5]}))
    follow = lambda c, who: post(c, f"/people/{who}/follow", follow=True)
    follow(bob, "ann"); follow(ann, "eve")
    assert get(bob, "/friends/songs").json()["songs"] == [] and get(bob, "/people/ann/match").status_code == 404  # not friends yet
    follow(ann, "bob")
    new_songs = get(bob, "/friends/songs").json()["songs"]
    assert new_songs == [{"song": song(f"S{n}"), "from": "ann"} for n in range(11, 3, -1)]
    got = get(bob, "/people/ann/match").json()
    assert got["username"] == "ann" and got["shared"] == 3 and got["score"] > 80 and "Played" not in str(got) and '"at"' not in str(got)
    assert get(eve, "/people/ann/match").status_code == 404
    post(ann, "/profile", username="ann", private=True)
    assert get(bob, "/friends/songs").json()["songs"] == [] and get(bob, "/people/ann/match").json()["error"]["code"] == "private"
    assert get(ann, "/people/bob/match").json()["score"] > 80
