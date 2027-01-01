"""Playlists made together, against a real Postgres."""
from .test_accounts import OURS, google, needs_database, new, sync  # noqa: F401
from .test_people import get, named, post, song

pytestmark = needs_database
drop = lambda c, path: c.delete("/api/account" + path, headers=OURS)


def friends(a, b, an, bn):
    post(a, f"/people/{bn}/follow", follow=True); post(b, f"/people/{an}/follow", follow=True)


def test_making_one_together(new):
    ann, bob, eve = named(new, "ann"), named(new, "bob"), named(new, "eve")
    assert post(new("nameless"), "/groups", name="X").json()["error"]["code"] == "no_username"
    assert post(ann, "/groups", name=" ").status_code == 422
    g = "/groups/%d" % post(ann, "/groups", name="Party", songs=[song("One", art_url="https://evil.test/x"), song("Two"), song("one")]).json()["id"]
    put = lambda c, who, member=True: post(c, g + "/people", username=who, member=member)
    assert put(ann, "bob").json()["error"]["code"] == "not_friends"  # following one way isn't enough
    post(ann, "/people/bob/follow", follow=True)
    assert put(ann, "bob").status_code == 404 and get(bob, g).status_code == 404
    friends(ann, bob, "ann", "bob")
    assert put(ann, "bob").status_code == 200
    assert get(bob, "").json()["groups"] == sync(bob).json()["groups"] == 1
    (card,) = get(bob, "/groups").json()["list"]
    assert card["new"] and (card["name"], card["by"], card["count"], card["people"]) == ("Party", "ann", 2, 2) and card["songs"][0] == song("One")
    post(bob, "/groups/told")
    assert get(bob, "").json()["groups"] == 0
    assert post(bob, g + "/songs", songs=[song("Three"), song("TWO")]).json() == {"added": 1}
    page = get(ann, g).json()
    assert [(s["song"]["title"], s["by"], s["yours"]) for s in page["songs"]] == [("One", "ann", True), ("Two", "ann", True), ("Three", "bob", True)]
    assert [(p["username"], p["made"]) for p in page["people"]] == [("ann", True), ("bob", False)] and page["yours"]
    assert get(ann, g + f"?rev={page['rev']}").json() == {"same": True} and not get(ann, "/groups").json()["list"][0]["new"]
    theirs = get(bob, g).json()
    assert [s["yours"] for s in theirs["songs"]] == [False, False, True] and not theirs["yours"]
    one, _, three = [s["id"] for s in theirs["songs"]]
    assert drop(bob, f"{g}/songs/{one}").status_code == 403 and drop(bob, f"{g}/songs/{three}").status_code == 200 and drop(ann, f"{g}/songs/{one}").status_code == 200
    assert post(ann, g + "/songs", songs=[song(f"S{n}") for n in range(500)]).json()["error"]["code"] == "full"
    # Only the maker renames it or chooses who's in. Strangers can't tell it exists.
    assert post(bob, g + "/name", name="Mine").status_code == 404 and put(bob, "eve").status_code == 404 and post(ann, g + "/name", name="Later").status_code == 200
    for r in (get(eve, g), post(eve, g + "/songs", songs=[song("x")]), drop(eve, f"{g}/songs/{one}"), get(eve, "/groups/99999999999999999999")):
        assert r.status_code == 404
    drop(eve, g); assert get(bob, g).json()["name"] == "Later"
    assert "Later" not in get(bob, "/people/ann").text and "Later" not in get(eve, "/people/ann").text
    drop(bob, g)
    assert get(bob, "/groups").json()["list"] == [] and len(get(ann, g).json()["people"]) == 1
    drop(ann, g); assert get(ann, g).status_code == 404


def test_parting(new):
    ann, bob = named(new, "ann"), named(new, "bob")
    friends(ann, bob, "ann", "bob")
    g = "/groups/%d" % post(ann, "/groups", name="Party").json()["id"]
    post(ann, g + "/people", username="bob", member=True); post(bob, g + "/songs", songs=[song("One")])
    post(bob, "/people/ann/block", blocked=True)
    assert get(bob, g).status_code == 404 and len(get(ann, g).json()["songs"]) == 1
    post(bob, "/people/ann/block", blocked=False); friends(ann, bob, "ann", "bob")
    post(ann, g + "/people", username="bob", member=True)
    drop(bob, "")  # the whole account
    assert get(ann, g).json()["songs"][0]["by"] is None and len(get(ann, g).json()["people"]) == 1
    drop(ann, "/profile"); post(ann, "/profile", username="ann", private=False)
    assert get(ann, "/groups").json()["list"] == []
