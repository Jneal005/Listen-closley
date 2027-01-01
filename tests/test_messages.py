"""One-to-one chats, against a real Postgres."""
from .test_accounts import OURS, google, needs_database, new, sync  # noqa: F401
from .test_groups import drop, friends
from .test_people import get, named, post, song

pytestmark = needs_database
text = lambda c, to, words="Hi", **kw: post(c, f"/chats/{to}", **{"kind": "text", "text": words, **kw})
said = lambda c, who: [(m.get("text") or m["kind"], m["mine"]) for m in get(c, f"/chats/{who}").json()["messages"]]
waiting = lambda c: get(c, "/news").json()["messages"]


def test_friends_chat(new):
    ann, bob, eve = named(new, "ann"), named(new, "bob", private=True), named(new, "eve")
    assert text(ann, "bob").json()["error"]["code"] == "closed" and get(ann, "/chats/bob").json()["state"] == "closed"
    friends(ann, bob, "ann", "bob")
    assert get(ann, "/chats/bob").json()["state"] == "new" and text(ann, "BOB", " Hello\nyou\x07 ").json()["state"] == "open"
    assert waiting(bob) == get(bob, "").json()["messages"] == sync(bob).json()["messages"] == 1 and waiting(ann) == 0
    (c,) = get(bob, "/chats").json()["list"]
    assert c["username"] == "ann" and c["unread"] == 1 and not c["request"] and c["last"]["text"] == "Hello\nyou"
    assert said(bob, "ann") == [("Hello\nyou", False)] and waiting(bob) == 0
    sent = post(bob, "/chats/ann", kind="song", song=song("One", art_url="https://evil.test/x", lyrics="z")).json()["id"]
    got = get(ann, f"/chats/bob?after={c['last']['id']}").json()
    assert got["messages"][0]["song"] == song("One") and got["kept"] == [sent, c["last"]["id"]] and got["live"] == []
    # A session can only be offered by someone in it.
    code = post(ann, "/together", device="a", spot=0, media=None, position=0, playing=True, songs=[song("One")]).json()["code"]
    assert post(bob, "/chats/ann", kind="session", code=code).status_code == 422 and post(ann, "/chats/bob", kind="session", code="x' or 1=1").status_code == 422
    assert post(ann, "/chats/bob", kind="session", code=code).status_code == 200
    last = get(bob, "/chats/ann").json()["messages"][-1]
    assert last["code"] == code and last["live"] is True
    assert get(bob, f"/chats/ann?after={sent}").json()["live"] == [last["id"]]
    post(ann, f"/together/{code}/leave"); assert get(bob, "/chats/ann").json()["messages"][-1]["live"] is False
    # Only one's own message can be taken back, and nobody else can read along.
    drop(bob, f"/chats/ann/{c['last']['id']}"); assert len(said(ann, "bob")) == 3
    drop(ann, f"/chats/bob/{c['last']['id']}"); assert len(said(bob, "ann")) == 2
    assert get(eve, "/chats").json()["list"] == [] and get(eve, "/chats/ann").json()["messages"] == [] and get(new(), "/chats").status_code == 401
    for wrong in (dict(text=""), dict(text=" \n"), dict(text="x" * 1001), dict(kind="html"), dict(kind="song", song={"title": "x"})):
        assert text(ann, "bob", **{"words": "a", **{k: v for k, v in wrong.items() if k != "text"}}).status_code == 422 if "text" not in wrong else post(ann, "/chats/bob", kind="text", **wrong).status_code == 422
    assert text(ann, "ann").status_code == 404 and text(ann, "nobody_x").status_code == 404
    # Still open after unfollowing, until someone blocks.
    post(ann, "/people/bob/follow", follow=False); assert text(bob, "ann").status_code == 200
    post(ann, "/people/bob/block", blocked=True)
    assert text(bob, "ann").status_code == 404 and get(ann, "/chats").json()["list"] == [] == get(bob, "/chats").json()["list"] and waiting(ann) == 0


def test_requests(new):
    ann, bob = named(new, "ann"), named(new, "bob")
    post(ann, "/people/bob/follow", follow=True)
    assert [text(ann, "bob", str(n)).status_code for n in range(4)] == [200, 200, 200, 409]
    assert get(bob, "/chats").json()["list"][0]["request"] and get(bob, "/chats/ann").json()["state"] == "request" and get(ann, "/chats/bob").json()["state"] == "waiting"
    assert post(ann, "/chats/bob/accept").status_code == 404 and post(ann, "/chats/bob/maybe").status_code == 422
    post(bob, "/chats/ann/ignore")
    assert get(bob, "/chats").json()["list"] == [] and waiting(bob) == 0 and get(ann, "/chats/bob").json()["state"] == "waiting"  # ann isn't told
    assert text(bob, "ann", "Oh, hi").json()["state"] == "open"  # answering accepts
    assert text(ann, "bob").status_code == 200 and len(get(bob, "/chats").json()["list"]) == 1
    drop(bob, "/profile"); assert get(ann, "/chats").json()["list"] == []


def test_accepting_and_limits(new, monkeypatch):
    ann, bob, eve = named(new, "ann"), named(new, "bob"), named(new, "eve")
    post(ann, "/people/bob/follow", follow=True); post(ann, "/people/eve/follow", follow=True)
    text(ann, "bob"); post(bob, "/chats/ann/accept")
    assert get(ann, "/chats/bob").json()["state"] == "open"
    monkeypatch.setattr("app.messages.PAGE", 3)
    for n in range(5): text(ann, "bob", str(n))
    page = get(bob, "/chats/ann").json()
    assert [m["text"] for m in page["messages"]] == ["2", "3", "4"] and page["more"]
    older = get(bob, f"/chats/ann?before={page['messages'][0]['id']}").json()
    assert [m["text"] for m in older["messages"]] == ["Hi", "0", "1"] and not older["more"]
    monkeypatch.setattr("app.messages.NEW_A_DAY", 0); assert text(ann, "eve").status_code == 429
    monkeypatch.setattr("app.messages.A_MINUTE", 6); assert text(ann, "bob").status_code == 429
    ann.delete("/api/account", headers=OURS)
    assert get(bob, "/chats").json()["list"] == []


def test_reactions(new, monkeypatch):
    import json
    from cryptography.hazmat.primitives.asymmetric import ec
    from app.push import b64, point
    from .test_push import AUTH, Service, opened
    ann, bob, eve = named(new, "ann"), named(new, "bob"), named(new, "eve")
    friends(ann, bob, "ann", "bob")
    i, j = text(ann, "bob", "One").json()["id"], text(ann, "bob", "Two").json()["id"]
    react = lambda c, to, n, emoji: post(c, f"/chats/{to}/{n}/react", emoji=emoji)
    on = lambda c, to: [[(r["emoji"], r["mine"]) for r in m["reactions"]] for m in get(c, f"/chats/{to}").json()["messages"]]
    service, phone = Service(monkeypatch), ec.generate_private_key(ec.SECP256R1())
    post(ann, "/push", endpoint="https://web.push.apple.com/a", p256dh=b64(point(phone)), auth=AUTH)
    assert react(bob, "ann", i, "❤️").json() == {"ok": True}
    assert json.loads(opened(service.got[0][1], phone)) == {"title": "@bob", "body": "❤️ to: One", "url": "/#message-bob", "tag": "react-bob", "count": 0}
    react(ann, "bob", i, "🔥"); assert on(bob, "ann") == [[("🔥", False), ("❤️", True)], []]
    assert get(ann, f"/chats/bob?after={j}").json()["reactions"] == {str(i): [{"emoji": "🔥", "mine": True}, {"emoji": "❤️", "mine": False}]}
    react(bob, "ann", i, "😂"); react(bob, "ann", i, None); react(bob, "ann", i, "👏"); assert on(ann, "bob")[0][1] == ("👏", False) and len(service.got) == 1  # the phone rings once
    for wrong in ("x", "<b>", "❤️❤️"): assert react(bob, "ann", i, wrong).status_code == 422
    assert react(eve, "ann", i, "❤️").status_code == 404 == react(bob, "ann", 999, "❤️").status_code == react(bob, "eve", i, "❤️").status_code and waiting(ann) == 0
    drop(ann, f"/chats/bob/{i}"); assert react(bob, "ann", i, "❤️").status_code == 404
    # Not on a request that isn't accepted yet.
    post(eve, "/people/bob/follow", follow=True); k = text(eve, "bob").json()["id"]; assert react(bob, "eve", k, "❤️").status_code == 404
