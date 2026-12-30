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


ROW = {"wrapperType": "track", "kind": "song", "trackName": "Hey", "artistName": "Ann Lee", "artistId": 7, "trackViewUrl": "https://music.apple.com/1"}


@pytest.fixture
def paste(tmp_path):
    def go(name, channel, status=200, rows=(ROW,)):
        def handle(request):
            if request.url.host == "www.youtube.com":
                assert request.url.params["url"].endswith("v=abcdefghijk")
                return httpx.Response(status, json={"title": name, "author_name": channel})
            return httpx.Response(200, json={"results": list(rows)})
        c = TestClient(create_app(Settings(data_dir=tmp_path), httpx.AsyncClient(transport=httpx.MockTransport(handle))))
        return c.get("/api/youtube/song?id=abcdefghijk")
    return go


@pytest.mark.parametrize("name,channel,known,title,artist", [
    ("Ann Lee - Hey (Official Video)", "AnnLeeVEVO", True, "Hey", "Ann Lee"),
    ("Hey", "Ann Lee - Topic", True, "Hey", "Ann Lee"),
    ("Ann Lee – Hey [Official Lyric Video]", "Some Label", True, "Hey", "Ann Lee"),
    ("Ann Lee - Hey (Live at Home)", "Ann Lee", False, "Hey (Live at Home)", "Ann Lee"),
    ("Hey - Ann Lee cover", "Bob", False, "Ann Lee cover", "Hey"),
    ("My cat sings &amp; dances", "Bob", False, "My cat sings & dances", "Bob"),
    ("Bob - Hey Hey My Song", "Bob", False, "Hey Hey My Song", "Bob"),
])
def test_a_pasted_link_becomes_a_song(paste, name, channel, known, title, artist):
    song = paste(name, channel).json()["song"]
    assert (song["title"], song["artist"], song["artist_id"] == 7) == (title, artist, known)
    assert song["links"]["youtube"] == {"url": "https://www.youtube.com/watch?v=abcdefghijk", "direct": True}
    assert known or song["art_url"] == "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"


@pytest.mark.parametrize("status,code,answer", [(401, "youtube_blocked", 404), (404, "youtube_missing", 404), (500, "youtube_down", 503)])
def test_links_that_do_not_work(paste, status, code, answer):
    r = paste("", "", status)
    assert (r.status_code, r.json()["error"]["code"]) == (answer, code)


def test_only_video_ids_are_accepted(start):
    c, asked = start()
    assert c.get("/api/youtube/song?id=../../../etc").status_code == 422
    assert asked == []


def test_an_instrumental_is_only_one_that_says_so(start):
    c, asked = start(body={"items": [
        video("plain", "Ann Lee - Hey (Official Video)", "Ann Lee"), video("karaoke", "Hey - Ann Lee (Karaoke Version)", "Sing King"),
        video("other", "Ann Lee - Something (Instrumental)", "Ann Lee"), video("fan", "Ann Lee - Hey (Instrumental)", "Beats"),
        video("stranger", "Bob - Hey (Instrumental)", "Bob"), video("piano", "Hey - Ann Lee (Piano Instrumental Cover)", "Keys"), video("official", "Hey (Instrumental)", "Ann Lee - Topic")]})
    r = c.get("/api/instrumental?title=Hey (feat. Zed)&artist=Ann Lee")
    assert [v["id"] for v in r.json()["videos"]] == ["official", "fan", "karaoke", "piano"]
    assert asked[0].url.params["q"] == "Ann Lee Hey instrumental"
    c, _ = start(body={"items": [video("plain", "Ann Lee - Hey", "Ann Lee")]})
    assert c.get("/api/instrumental?title=Hey&artist=Ann Lee").json() == {"videos": []}
    assert c.get("/api/instrumental?title=Hey", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403


def test_lyric_videos_are_of_the_song(start):
    c, asked = start(body={"items": [
        video("plain", "Ann Lee - Hey (Official Video)", "Ann Lee"), video("fan", "Ann Lee - Hey (Lyrics)", "7clouds"), video("cover", "Hey - Ann Lee (Cover) lyrics", "Bob"),
        video("other", "Bob - Hey (Lyrics)", "Bob"), video("meaning", "Ann Lee Hey lyrics meaning", "Talk"), video("official", "Hey (Official Lyric Video)", "AnnLeeVEVO")]})
    assert c.get("/api/lyric-video?title=Hey&artist=Ann Lee").json() == {"ids": ["official", "fan", "cover"]}
    assert asked[0].url.params["q"] == "Ann Lee Hey official lyric video"
