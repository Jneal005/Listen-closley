"""AudD and ACRCloud adapters against canned replies shaped like their docs."""
import base64
import hashlib
import hmac
import re

from .conftest import send

ACR = dict(acr_host="acr.example", acr_key="KEY", acr_secret="SECRET")
AUDD_HIT = {"status": "success", "result": {
    "title": "Warriors", "artist": "Imagine Dragons", "album": "Warriors", "release_date": "2014-09-18",
    "apple_music": {"url": "https://music.apple.com/us/album/1", "artwork": {"url": "https://img.example/{w}x{h}.jpg"}},
    "spotify": {"external_urls": {"spotify": "https://open.spotify.com/track/1"}}}}


def hums(*scores):
    return {"status": {"code": 0}, "metadata": {
        "humming": [{"title": f"Song {i}", "artists": [{"name": "A"}, {"name": "B"}], "score": s,
                     "album": {"name": "Alb"}, "release_date": "1999-01-01",
                     "external_metadata": {"spotify": {"track": {"id": f"sp{i}"}}, "youtube": {"vid": f"yt{i}"}}}
                    for i, s in enumerate(scores)],
        "music": [{"title": "Exact", "artists": [{"name": "A"}], "score": 100}]}}


def test_audd_match(make, net, clip):
    net.replies["api.audd.io"] = AUDD_HIT
    r = send(make(), clip("clean")).json()
    song = r["candidates"][0]
    assert (song["title"], song["artist"], song["year"]) == ("Warriors", "Imagine Dragons", "2014")
    assert song["art_url"] == "https://img.example/600x600.jpg"
    assert song["links"]["spotify"] == {"url": "https://open.spotify.com/track/1", "direct": True}
    assert song["links"]["youtube"]["direct"] is False
    assert clip("clean") in net.sent[0].content


def test_audd_no_match_and_errors(make, net, clip):
    net.replies["api.audd.io"] = {"status": "success", "result": None}
    assert send(make(), clip("clean")).json()["status"] == "no_match"
    for code, name in ((901, "quota"), (900, "bad_key"), (500, "service_error")):
        net.replies["api.audd.io"] = {"status": "error", "error": {"error_code": code}}
        r = send(make(), clip("clean"))
        assert r.status_code == 503 and r.json()["error"]["code"] == name


def test_service_unreachable(make, clip):
    assert send(make(), clip("clean")).json()["error"]["code"] == "service_down"


def test_hummed_clip_gives_ranked_guesses(make, net, clip):
    net.replies["acr.example"] = hums(0.62, 0.88, 0.7, 0.81, 0.65, 0.3, 0.2)
    r = send(make(artwork_lookup=False, **ACR), clip("hummed"), "hum").json()
    assert [c["score"] for c in r["candidates"]] == [88, 81, 70, 65, 62]
    top = r["candidates"][0]
    assert top["title"] == "Song 1" and top["artist"] == "A, B" and top["year"] == "1999"
    assert top["links"]["youtube"] == {"url": "https://www.youtube.com/watch?v=yt1", "direct": True}


def test_acrcloud_listen_uses_the_exact_match(make, net, clip):
    net.replies["acr.example"] = hums(0.9)
    r = send(make(artwork_lookup=False, **ACR), clip("clean")).json()
    assert [(c["title"], c["score"]) for c in r["candidates"]] == [("Exact", 100)]


def test_acrcloud_signature(make, net, clip):
    net.replies["acr.example"] = {"status": {"code": 1001}}
    assert send(make(hum_services="acrcloud", **ACR), clip("hummed"), "hum").json()["status"] == "no_match"
    text = net.sent[0].content.decode("latin-1")
    stamp = re.search(r'name="timestamp"\r\n\r\n(\d+)', text)[1]
    want = hmac.new(b"SECRET", f"POST\n/v1/identify\nKEY\naudio\n1\n{stamp}".encode(), hashlib.sha1).digest()
    assert base64.b64encode(want).decode() in text
    assert "SECRET" not in text


def test_artwork_only_from_the_same_song(make, net, clip):
    net.replies["acr.example"] = hums(0.9)
    wrong = {"trackName": "Song 0", "artistName": "Someone Else", "artworkUrl100": "https://i.example/x/100x100bb.jpg"}
    right = {**wrong, "artistName": "A", "artworkUrl100": "https://i.example/y/100x100bb.jpg"}
    net.replies["itunes.apple.com"] = {"results": [wrong, right]}
    r = send(make(**ACR), clip("hummed"), "hum").json()
    assert r["candidates"][0]["art_url"] == "https://i.example/y/600x600bb.jpg"
    lookup = [q for q in net.sent if q.url.host == "itunes.apple.com"]
    assert lookup and all(q.content == b"" for q in lookup)  # never any audio
