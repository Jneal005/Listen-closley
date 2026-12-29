import httpx
import pytest
from starlette.testclient import TestClient

from app.config import Settings
from app.main import create_app


def video(number, title, channel):
    return {"id": {"videoId": number}, "snippet": {"title": title, "channelTitle": channel}}


@pytest.fixture
def start(tmp_path):
    def go(status=200, body=None, key="secret-key"):
        asked = []

        def handle(request):
            asked.append(request)
            return httpx.Response(status, json=body or {})
        app = create_app(Settings(data_dir=tmp_path, youtube_key=key), httpx.AsyncClient(transport=httpx.MockTransport(handle)))
        return TestClient(app), asked
    return go


def test_picks_the_real_song_and_remembers_it(start):
    c, asked = start(body={"items": [
        video("live", "Ann - Hey (Live at Home)", "Ann"), video("cover", "Hey (Ann cover)", "Bob"),
        video("other", "Ann - Something", "Ann"), video("topic", "Hey", "Ann - Topic"), {"id": {"channelId": "x"}, "snippet": {}}]})
    for _ in range(2):
        r = c.get("/api/youtube?title=Hey (feat. Zed)&artist=Ann")
        assert r.json()["ids"][0] == "topic" and len(r.json()["ids"]) == 4
    assert len(asked) == 1
    assert "secret-key" not in str(asked[0].url) and "secret-key" not in r.text
    assert c.get("/api/config").json()["youtube"] is True
    assert "secret-key" not in c.get("/api/config").text


@pytest.mark.parametrize("status,reason,code", [(403, "quotaExceeded", "youtube_limit"), (429, "x", "youtube_limit"), (400, "badRequest", "youtube_key")])
def test_problems_are_explained(start, status, reason, code):
    c, _ = start(status, {"error": {"errors": [{"reason": reason}]}})
    r = c.get("/api/youtube?title=Hey&artist=Ann")
    assert r.status_code == 503 and r.json()["error"]["code"] == code


def test_other_websites_and_no_key(start):
    c, asked = start()
    assert c.get("/api/youtube?title=Hey", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    c, _ = start(key="")
    assert c.get("/api/youtube?title=Hey").status_code == 503
    assert c.get("/api/config").json()["youtube"] is False
    assert asked == []
