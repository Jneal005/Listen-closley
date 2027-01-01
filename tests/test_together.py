"""Listening together, against a real Postgres."""
import time

import pytest

from .test_accounts import OURS, URL, google, needs_database, new, sync  # noqa: F401
from .test_people import get, named, post, song

pytestmark = needs_database
now = lambda **kw: {"device": "a", "spot": 0, "media": "preview", "position": 0, "playing": True, **kw}
start = lambda c, **kw: post(c, "/together", **now(songs=[song("One"), song("Two")], **kw))


def test_a_session(new):
    ann, bob, eve = named(new, "ann"), named(new, "bob", private=True), new("eve")
    assert start(eve).json()["error"]["code"] == "no_username"
    a = start(ann, position=10, age=2).json()
    at = f"/together/{a['code']}"
    assert a["rev"] == 1 and "songs" not in a and [p["username"] for p in a["people"]] == ["ann"]
    assert 2000 <= a["now"] - a["stamp"] < 3000 and a["waited"] >= 0
    assert get(bob, at).json() == {"host": "ann", "song": song("One"), "people": [{"username": "ann", "picture": None}]}
    assert post(bob, at + "/change", **now(rev=1)).status_code == 404  # not before joining
    b = post(bob, at + "/here").json()
    assert b["songs"] == [song("One"), song("Two")] and b["position"] == 10 and b["people"] == [{"username": "ann"}, {"username": "bob"}]
    assert post(bob, at + "/here", faces=True).json()["people"][0] == {"username": "ann", "picture": None}
    assert "songs" not in post(bob, at + "/here", queue_rev=b["queue_rev"]).json()
    # The song ends on both at once: only the first one moves the list on.
    assert post(ann, at + "/change", **now(rev=1, spot=1, media=None)).json()["rev"] == 2
    late = post(bob, at + "/change", **now(rev=1, spot=1, device="b")).json()
    assert late["stale"] and late["rev"] == 2 and late["media"] is None and late["device"] == "a"
    done = post(bob, at + "/change", **now(rev=2, songs=[song("Three", art_url="https://evil.test/x")], media="abcdefghijk", playing=False, device="b")).json()
    assert done["rev"] == 3 and done["queue_rev"] == 2
    assert post(ann, at + "/here", queue_rev=1).json()["songs"] == [song("Three")]
    for bad in (dict(spot=1), dict(spot=-1), dict(media="javascript:1"), dict(position=-1), dict(songs=[]), dict(songs=[{"x": 1}]), dict(age=99)):
        assert post(ann, at + "/change", **now(rev=3, **bad)).status_code == 422, bad
    assert post(eve, at + "/here").json()["error"]["code"] == "no_username" and get(new(), at).status_code == 401
    # It goes on without the one who started it, and ends with the last.
    post(ann, at + "/leave")
    assert [p["username"] for p in post(bob, at + "/here").json()["people"]] == ["bob"]
    post(bob, at + "/leave")
    assert post(ann, at + "/here").status_code == 404


def test_invitations_blocks_and_limits(new, monkeypatch):
    ann, bob, eve = named(new, "ann"), named(new, "bob"), named(new, "eve")
    at = f"/together/{start(ann).json()['code']}"
    assert post(eve, at + "/invite", to="bob").status_code == 404
    assert post(ann, at + "/invite", to="BOB").json() == {"ok": True, "to": "bob"} and post(ann, at + "/invite", to="ann").status_code == 404
    assert get(bob, "").json()["invites"] == sync(bob).json()["invites"] == [{"code": at[-10:], "from": "ann"}] and get(eve, "").json()["invites"] == []
    post(bob, at + "/here"); post(eve, "/people/bob/block", blocked=True)
    assert post(bob, at + "/invite", to="eve").status_code == 404
    post(ann, "/people/bob/block", blocked=True)  # puts bob out
    assert post(bob, at + "/here").status_code == 404 and get(bob, "").json()["invites"] == []
    monkeypatch.setattr("app.together.PEOPLE", 2)  # bob's place is still counted for a moment
    assert post(eve, at + "/here").json()["error"]["code"] == "full"
    other = start(ann).json()["code"]  # a new one ends the old one
    assert post(ann, at + "/here").status_code == 404 and post(ann, f"/together/{other}/here").status_code == 200
    ann.delete("/api/account", headers=OURS)
    assert get(eve, f"/together/{other}").status_code == 404


def test_a_check_is_cheap(new):
    ann = named(new, "ann")
    at = f"/together/{start(ann).json()['code']}/here"
    post(ann, at, queue_rev=1)
    cpu = time.process_time()
    for _ in range(20):
        assert len(post(ann, at, queue_rev=1).content) < 1000
    print("ms of processor time each:", (time.process_time() - cpu) * 50)


def befriend(a, b, an, bn):
    post(a, f"/people/{bn}/follow", follow=True); post(b, f"/people/{an}/follow", follow=True)


def test_friends_can_join(new):
    ann, bob, eve = named(new, "ann"), named(new, "bob"), named(new, "eve")
    befriend(ann, bob, "ann", "bob"); post(eve, "/people/ann/follow", follow=True)
    seen = lambda c: [p.get("session") for p in get(c, "/friends").json()["people"] if p["username"] == "ann"][0]
    at = "/together/" + start(ann, open=True).json()["code"]
    assert seen(bob) == {"code": at[-10:], "title": "One", "artist": "Band"} and seen(eve) is None  # following alone shows nothing
    post(bob, at + "/here")
    assert post(bob, at + "/open", open=False).status_code == 404 and post(ann, at + "/open", open=False).json() == {"open": False}
    assert seen(bob) is None
    post(ann, at + "/open", open=True); post(ann, at + "/leave")
    assert seen(bob) is None  # it goes on, but ann isn't in it
    start(ann); assert seen(bob) is None  # hidden unless asked for


def test_reactions(new):
    ann, bob = named(new, "ann"), named(new, "bob")
    at = "/together/" + start(ann).json()["code"]
    react = lambda c, e="🔥": post(c, at + "/react", emoji=e)
    assert react(bob).status_code == 404 and react(ann, "<b>").status_code == 422 and react(ann, "💩").status_code == 422
    post(bob, at + "/here")
    first = react(ann).json()["id"]
    got = post(bob, at + "/here").json()["reactions"]
    assert got == [{"id": first, "emoji": "🔥", "from": "ann"}]
    assert post(bob, at + "/here", heard=first).json()["reactions"] == []
    assert [react(ann).status_code for _ in range(12)] == [200] * 11 + [429]
