"""Accounts, against a real Postgres. Set TEST_DATABASE_URL to an empty one to run these."""
import base64
import json
import os
import time
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

URL = os.getenv("TEST_DATABASE_URL", "")
needs_database = pytest.mark.skipif(not URL, reason="no TEST_DATABASE_URL")
OURS = {"X-Listen": "1"}


class Google:
    """Stands in for Google's sign-in."""
    def __init__(self):
        self.who, self.change, self.nonce, self.asked = "ann", {}, None, None

    def __call__(self, request):
        assert str(request.url) == "https://oauth2.googleapis.com/token"
        self.asked = parse_qs(request.content.decode())
        claims = {"aud": "id", "iss": "https://accounts.google.com", "sub": self.who, "given_name": self.who.title(), "exp": time.time() + 600, "nonce": self.nonce, **self.change}
        part = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
        return httpx.Response(200, json={"id_token": f"x.{part}.x"})


@pytest.fixture
def google():
    return Google()


@pytest.fixture
def inbox(monkeypatch):
    got = []

    async def send(_, to, subject, text):
        got.append((to, subject, text))
    monkeypatch.setattr("app.mail.send", send)
    return got


@pytest.fixture
def new(google, tmp_path):
    def browser(who=None, **kw):
        http = httpx.AsyncClient(transport=httpx.MockTransport(google))
        c = TestClient(create_app(Settings(data_dir=tmp_path, **{"database_url": URL, "google_id": "id", "google_secret": "hush", "site": "https://listen.test", **kw}), http), base_url="https://listen.test", follow_redirects=False)
        if who:
            sign_in(c, google, who)
        return c
    yield browser
    if URL:
        import psycopg
        with psycopg.connect(URL, autocommit=True) as db:
            db.execute("drop table if exists message_reactions, friend_asks, pushes, server_keys, items, sessions, users, codes, suggestions, profiles, shares, blocks, follows, chats, messages, groups, group_people, group_songs, rooms, room_people, room_invites, room_reactions")


def sign_in(c, google, who):
    google.who = who
    asked = parse_qs(urlparse(c.get("/api/account/google").headers["location"]).query)
    google.nonce = asked["nonce"][0]
    return c.get("/api/account/back", params={"code": "c", "state": asked["state"][0]})


def sync(c, cursor=0, *changes, **kw):
    return c.post("/api/account/sync", json={"cursor": cursor, "changes": [{"kind": k, "key": key, "value": v} for k, key, v in changes]}, headers=OURS, **kw)


def test_off_without_keys(new):
    c = new(database_url="")
    assert c.get("/api/config").json()["accounts"] is False and c.get("/api/account", headers=OURS).status_code == 404


@needs_database
def test_signing_in(new, google):
    c = new()
    assert c.get("/api/config").json()["accounts"] is True
    r = c.get("/api/account/google")
    ask = parse_qs(urlparse(r.headers["location"]).query)
    assert ask["redirect_uri"] == ["https://listen.test/api/account/back"] and ask["scope"] == ["openid profile"] and "hush" not in r.headers["location"]
    assert c.get("/api/account", headers=OURS).status_code == 401
    r = sign_in(c, google, "ann")
    assert r.headers["location"] == "https://listen.test/#settings-signedin"
    cookie = next(v for v in r.headers.get_list("set-cookie") if v.startswith("__Host-listen="))
    assert all(x in cookie for x in ("HttpOnly", "Secure", "SameSite=lax", "Path=/"))
    assert google.asked["client_secret"] == ["hush"] and google.asked["code_verifier"]
    assert c.get("/api/account", headers=OURS).json()["name"] == "Ann"
    import psycopg
    with psycopg.connect(URL) as db:  # the cookie itself isn't kept
        assert db.execute("select token from sessions").fetchone()[0] not in cookie


@needs_database
@pytest.mark.parametrize("change", [{"aud": "other"}, {"iss": "https://evil.test"}, {"exp": 1}, {"nonce": "old"}])
def test_wrong_reply_is_refused(new, google, change):
    c = new()
    google.change = change
    assert sign_in(c, google, "ann").headers["location"].endswith("-notsignedin")
    assert c.get("/api/account", headers=OURS).status_code == 401


@needs_database
def test_someone_elses_link_is_refused(new, google):
    c = new()
    c.get("/api/account/google")
    assert c.get("/api/account/back?code=c&state=made-up").headers["location"].endswith("-notsignedin")
    assert new().get("/api/account/back?code=c&state=").headers["location"].endswith("-notsignedin")
    assert google.asked is None


@needs_database
def test_devices_share_and_people_dont(new):
    phone, laptop, bob = new("ann"), new("ann"), new("bob")
    song = {"song": {"title": "Köln \u0000 '); drop table items;--"}}
    r = sync(phone, 0, ("song", "a1", song), ("playlist", "p1", {"id": 5})).json()
    assert r == {"news": [], "cursor": 2, "more": False, "saved": True}
    # The laptop hasn't seen those, so its own change waits until it has.
    r = sync(laptop, 0, ("playlist", "p1", {"id": 5, "name": "mine"})).json()
    assert r["saved"] is False and [n["key"] for n in r["news"]] == ["a1", "p1"] and r["news"][1]["value"] == {"id": 5}
    assert sync(laptop, r["cursor"], ("playlist", "p1", None)).json()["saved"]
    assert sync(phone, 2).json()["news"] == [{"kind": "playlist", "key": "p1", "value": None}]
    # Bob sees nothing, may use the same keys, and changes nothing of Ann's.
    assert sync(bob).json()["news"] == []
    assert sync(bob, 0, ("song", "a1", {"bob": 1})).json()["saved"]
    assert "Köln" in sync(phone).json()["news"][0]["value"]["song"]["title"]
    assert sync(bob).json()["news"] == [{"kind": "song", "key": "a1", "value": {"bob": 1}}]
    # Bob deletes his account: his things go, Ann's stay.
    assert bob.delete("/api/account", headers=OURS).status_code == 200
    assert sync(bob).status_code == 401 and len(sync(phone).json()["news"]) == 2
    import psycopg
    with psycopg.connect(URL) as db:
        assert [db.execute(f"select count(*) from {t}").fetchone()[0] for t in ("users", "sessions", "items")] == [1, 2, 2]


@needs_database
def test_signing_out_and_strangers(new):
    c = new("ann")
    token = c.cookies["__Host-listen"]
    assert c.get("/api/account").status_code == 403  # no header: could be another website
    assert c.get("/api/account", headers={**OURS, "Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert c.post("/api/account/signout", headers=OURS).status_code == 200
    c.cookies.set("__Host-listen", token)
    assert c.get("/api/account", headers=OURS).status_code == 401  # the old cookie is worthless
    c.cookies.set("__Host-listen", "guess")
    assert sync(c).status_code == 401


@needs_database
def test_limits_and_many_at_once(new):
    c = new("ann")
    many = [("play", f"k{i}", {"at": i, "x": "y" * 900}) for i in range(1000)]
    for n in range(4):
        assert sync(c, n * 1000, *[(k, f"{key}n{n}", v) for k, key, v in many]).json()["saved"]
    cursor, got = 0, 0
    while True:
        r = sync(c, cursor).json()
        got, cursor = got + len(r["news"]), r["cursor"]
        if not r["more"]:
            break
    assert got == 4000 and cursor == 4000
    assert sync(c, 4000, *many, ("play", "one", {})).status_code == 422
    assert sync(c, 4000, ("passwords", "a", {})).status_code == 422 and sync(c, 4000, ("song", "A B", {})).status_code == 422
    assert sync(c, 4000, ("playlist", "a", {"x": "y" * 3_600_000})).status_code == 413


@needs_database
def test_database_away(new, google):
    c = new(database_url="postgresql://localhost:1/none")
    c.cookies.set("__Host-listen", "x")
    r = c.get("/api/account", headers=OURS)
    assert r.status_code == 503 and "still in this browser" in r.json()["error"]["message"]
    assert sign_in(c, google, "ann").headers["location"].endswith("-notsignedin")


MAIL = {"mail_address": "listen@mail.test", "mail_password": "p"}


def ask(c, email, **headers):
    return c.post("/api/account/code", json={"email": email}, headers={**OURS, **headers})


def check(c, code):
    return c.post("/api/account/code/check", json={"code": code}, headers=OURS)


def later(minutes):
    import psycopg
    with psycopg.connect(URL, autocommit=True) as db:
        db.execute("update codes set created = created - make_interval(mins => %s)", (minutes,))


@needs_database
def test_signing_in_by_email(new, inbox):
    c = new(google_id="", google_secret="", **MAIL)
    assert c.get("/api/config").json()["signin"] == ["email"] and c.get("/api/account/google").status_code == 404
    r = ask(c, " Ann@Mail.test ")
    to, subject, text = inbox[0]
    code = subject[:6]
    assert r.status_code == 200 and to == "ann@mail.test" and code.isdigit() and code in text and code not in r.text
    assert check(new(**MAIL), code).status_code == 410  # another browser can't use it
    assert check(c, "000000" if code != "000000" else "111111").json()["error"]["code"] == "wrong_code"
    r = check(c, code)
    assert r.status_code == 200 and "HttpOnly" in r.headers["set-cookie"]
    me = c.get("/api/account", headers=OURS).json()
    assert me["email"] == "ann@mail.test"
    assert check(c, code).status_code == 410  # once only
    assert sync(c, 0, ("song", "a1", {"x": 1})).json()["saved"]
    later(2)
    phone = new(**MAIL)  # the same person on another device
    ask(phone, "ann@mail.test")
    assert check(phone, inbox[1][1][:6]).status_code == 200
    assert phone.get("/api/account", headers=OURS).json()["id"] == me["id"] and len(sync(phone).json()["news"]) == 1
    import psycopg
    with psycopg.connect(URL) as db:
        assert all(code not in str(row) for row in db.execute("select * from codes").fetchall())
    assert phone.delete("/api/account", headers=OURS).status_code == 200
    with psycopg.connect(URL) as db:
        assert [db.execute(f"select count(*) from {t}").fetchone()[0] for t in ("users", "sessions", "codes")] == [0, 0, 0]


@needs_database
def test_codes_run_out(new, inbox):
    c = new(**MAIL)
    ask(c, "ann@mail.test")
    code = inbox[0][1][:6]
    wrong = f"{(int(code) + 1) % 10**6:06d}"
    assert [check(c, wrong).status_code for _ in range(5)] == [401, 401, 401, 401, 410]
    assert check(c, code).status_code == 410  # too many tries
    later(2)
    ask(c, "ann@mail.test")
    later(11)
    assert check(c, inbox[1][1][:6]).status_code == 410  # too old
    assert c.get("/api/account", headers=OURS).status_code == 401


@needs_database
def test_inboxes_cant_be_flooded(new, inbox, monkeypatch):
    c = new(**MAIL)
    assert ask(c, "ann@mail.test").status_code == 200
    assert ask(c, "ANN@mail.test").status_code == 429  # straight away
    for _ in range(4):
        later(1)
        assert ask(c, "ann@mail.test").status_code == 200
    later(1)
    assert ask(c, "ann@mail.test").status_code == 429 and len(inbox) == 5
    assert ask(c, "bob@mail.test").status_code == 200
    monkeypatch.setattr("app.accounts.PER_PLACE", 6)
    assert ask(c, "cat@mail.test").status_code == 429
    assert ask(c, "cat@mail.test", **{"X-Real-IP": "9.9.9.9"}).status_code == 200
    monkeypatch.setattr("app.accounts.PER_DAY", 7)
    assert ask(c, "dan@mail.test", **{"X-Real-IP": "8.8.8.8"}).status_code == 429


@needs_database
def test_odd_email_requests(new, inbox, monkeypatch):
    c = new(**MAIL)
    for bad in ("", "ann", "a b@c.d", "ann@mail.test\nBcc: x@y.z", "ann@mail", "a@b.c,d@e.f", "x" * 70 + "@y.zz"):
        assert ask(c, bad).status_code == 422
    assert c.post("/api/account/code", json={"email": "a@b.cd"}).status_code == 403  # not from our page
    assert ask(new(), "a@b.cd").status_code == 404  # not set up
    assert not inbox

    async def broken(*_):
        raise OSError
    monkeypatch.setattr("app.mail.send", broken)
    assert ask(c, "a@b.cd").json()["error"]["code"] == "mail_down"


@needs_database
def test_older_databases_are_brought_up_to_date(new, google, inbox):
    import psycopg
    with psycopg.connect(URL, autocommit=True) as db:
        db.execute("create table users (id bigint generated always as identity primary key, google_id text not null unique, name text not null default '', rev bigint not null default 0, created timestamptz not null default now())")
        db.execute("insert into users (google_id, name) values ('ann', 'Ann')")
    assert new("ann").get("/api/account", headers=OURS).json() == {"id": "1", "name": "Ann", "email": None, "owner": False, "profile": None, "unseen": 0, "invites": [], "groups": 0, "messages": 0, "asks": 0}
    c = new(**MAIL)
    ask(c, "ann@mail.test")
    assert check(c, inbox[0][1][:6]).status_code == 200


def test_the_email_itself(monkeypatch):
    from app import mail
    sent = []

    class Server:
        def __init__(self, host, port, timeout, context): sent.append((host, port))
        def __enter__(self): return self
        def __exit__(self, *_): pass
        def login(self, *who): sent.append(who)
        def send_message(self, m): sent.append(m)
    monkeypatch.setattr("smtplib.SMTP_SSL", Server)
    mail.deliver(Settings(**MAIL), "ann@mail.test", "123456 is your Listen code", "Hello")
    assert sent[0] == ("smtp.gmail.com", 465) and sent[1] == ("listen@mail.test", "p")
    assert sent[2]["To"] == "ann@mail.test" and sent[2]["From"] == "Listen <listen@mail.test>"


@needs_database
def test_suggestions(new, monkeypatch):
    import psycopg
    guest, ann, bob = new(), new("ann"), new("bob")
    assert guest.get("/api/config").json()["suggestions"] is True
    send = lambda c, text, ip="1", **kw: c.post("/api/account/suggestions", json={"text": text, **kw}, headers={**OURS, "X-Real-IP": ip}).status_code
    assert send(guest, "<b>More jazz</b>") == 200 and send(guest, "Buy pills", website="x") == 200
    assert send(guest, "  a ") == 422 and send(guest, "x" * 1001) == 422 and send(guest, "é" * 1000) == 200
    assert guest.post("/api/account/suggestions", json={"text": "No header"}).status_code == 403
    # Only the owner reads them, and nothing in the app makes someone the owner.
    read = lambda c: c.get("/api/account/suggestions", headers=OURS)
    away = lambda c, n, done=True: c.post(f"/api/account/suggestions/{n}", json={"done": done}, headers=OURS)
    assert read(guest).status_code == 401 and read(ann).status_code == 403 and away(ann, 1).status_code == 403 and away(guest, 1).status_code == 401
    with psycopg.connect(URL, autocommit=True) as db:
        db.execute("update users set owner = true where google_id = 'ann'")
        assert ann.get("/api/account", headers=OURS).json()["owner"] is True and bob.get("/api/account", headers=OURS).json()["owner"] is False
        got = read(ann).json()["list"]
        assert [s["text"] for s in got] == ["é" * 1000, "<b>More jazz</b>"] and read(bob).status_code == 403
        assert away(ann, got[1]["id"]).status_code == 200 and len(read(ann).json()["list"]) == 1
        away(ann, got[1]["id"], False)
        assert len(read(ann).json()["list"]) == 2
        # Limits for one place, then for everyone; the network address isn't kept past a day.
        assert [send(guest, "again") for _ in range(4)] == [200, 200, 200, 429] and send(guest, "elsewhere", "2") == 200
        db.execute("update suggestions set created = created - interval '25 hours'")
        monkeypatch.setattr("app.accounts.FROM_ALL", 1)
        assert send(guest, "new day") == 200 and send(guest, "too many", "3") == 429
        assert db.execute("select count(*) from suggestions where place is not null").fetchone()[0] == 1
