"""Friend requests, against a real Postgres."""
import json

from cryptography.hazmat.primitives.asymmetric import ec

from app.push import b64, point

from .test_accounts import google, needs_database, new  # noqa: F401
from .test_groups import drop
from .test_people import get, named, post
from .test_push import AUTH, Service, opened

pytestmark = needs_database
step = lambda c, who, do: post(c, f"/people/{who}/friend", do=do)
tie = lambda c, who: (lambda p: (p["follows"], p["follows_you"], p["friend"]))(get(c, f"/people/{who}").json())
asks = lambda c: get(c, "/news").json()["asks"]


def test_asking_and_accepting(new, monkeypatch):
    ann, bob = named(new, "ann"), named(new, "bob", private=True)
    service, phone = Service(monkeypatch), ec.generate_private_key(ec.SECP256R1())
    for c in (ann, bob): assert post(c, "/push", endpoint=f"https://web.push.apple.com/{id(c)}", p256dh=b64(point(phone)), auth=AUTH).status_code == 200
    told = lambda: json.loads(opened(service.got[-1][1], phone))
    assert step(ann, "BOB", "ask").json() == {"follows": False, "follows_you": False, "friend": "asked"}
    assert told() == {"title": "Friend request", "body": "@ann wants to be friends.", "url": "/#person-ann", "tag": "friend-ann", "count": 1}
    assert tie(bob, "ann") == (False, False, "asks") and asks(bob) == get(bob, "").json()["asks"] == 1 and asks(ann) == 0
    assert [(p["username"], p["friend"]) for p in get(bob, "/friends").json()["people"]] == [("ann", "asks")]
    assert [(p["username"], p["friend"]) for p in get(ann, "/friends").json()["people"]] == [("bob", "asked")] and get(ann, "/people?q=bo").json()["people"][0]["friend"] == "asked"
    # Asking again, or taking it back and asking again, doesn't make the phone ring again.
    step(ann, "bob", "ask"); step(ann, "bob", "cancel"); assert asks(bob) == 0 and tie(ann, "bob")[2] is None and step(bob, "ann", "accept").status_code == 404
    step(ann, "bob", "ask"); assert asks(bob) == 1 and len(service.got) == 1
    assert step(ann, "bob", "accept").status_code == 404  # only the other one can
    assert step(bob, "ann", "accept").json() == {"follows": True, "follows_you": True, "friend": None}
    assert told()["body"] == "Accepted your friend request." and told()["url"] == "/#person-bob" and told()["told"] and len(service.got) == 2
    assert tie(ann, "bob") == (True, True, None) and asks(bob) == 0 and post(ann, "/chats/bob", kind="text", text="Hi").json()["state"] == "open"
    step(bob, "ann", "accept"); step(ann, "bob", "ask"); assert tie(ann, "bob") == (True, True, None) and len(service.got) == 3
    step(ann, "bob", "end"); assert tie(ann, "bob") == tie(bob, "ann") == (False, False, None)


def test_ignoring(new):
    ann, bob = named(new, "ann"), named(new, "bob")
    step(ann, "bob", "ask"); step(bob, "ann", "ignore")
    assert asks(bob) == 0 and tie(bob, "ann")[2] is None and get(bob, "/friends").json()["people"] == [] and tie(ann, "bob")[2] == "asked"  # ann isn't told
    step(ann, "bob", "cancel"); step(ann, "bob", "ask"); assert asks(bob) == 0
    assert step(bob, "ann", "ask").json()["follows_you"] is True  # he changed his mind


def test_other_ways_to_become_friends(new):
    ann, bob = named(new, "ann"), named(new, "bob")
    step(ann, "bob", "ask"); assert step(bob, "ann", "ask").json() == {"follows": True, "follows_you": True, "friend": None}  # both asked
    step(ann, "bob", "end"); post(bob, "/people/ann/follow", follow=True)
    assert step(ann, "bob", "ask").json()["follows"] is True  # bob followed already
    step(ann, "bob", "end"); step(ann, "bob", "ask"); post(ann, "/people/bob/follow", follow=True); assert tie(ann, "bob") == (True, False, "asked")
    post(bob, "/people/ann/follow", follow=True); assert tie(ann, "bob") == (True, True, None) and asks(bob) == 0


def test_limits_and_blocking(new, monkeypatch):
    ann, bob, eve = named(new, "ann"), named(new, "bob"), named(new, "eve")
    assert step(new("x"), "bob", "ask").json()["error"]["code"] == "no_username" and step(new(), "bob", "ask").status_code == 401
    assert step(ann, "ann", "ask").status_code == 422 == step(ann, "bob", "marry").status_code and step(ann, "nobody_x", "ask").status_code == 404
    step(ann, "bob", "ask"); post(bob, "/people/ann/block", blocked=True)
    assert asks(bob) == 0 and step(ann, "bob", "ask").status_code == 404
    post(bob, "/people/ann/block", blocked=False); assert asks(bob) == 0
    step(ann, "eve", "ask"); monkeypatch.setattr("app.friends.A_DAY", 1); assert step(ann, "bob", "ask").status_code == 429
    drop(ann, "/profile"); assert asks(eve) == 0 and get(eve, "/friends").json()["people"] == []
    assert step(eve, "bob", "ask").status_code == 200
