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
            db.execute("drop table if exists items, sessions, users")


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
