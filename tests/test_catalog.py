ROW = {"wrapperType": "track", "kind": "song", "trackName": "Hey", "artistName": "Ann", "artistId": 7, "collectionName": "Alb",
       "releaseDate": "2001-02-03T00:00:00Z", "artworkUrl100": "https://i.example/a/100x100bb.jpg", "trackViewUrl": "https://music.apple.com/1",
       "previewUrl": "https://audio-ssl.itunes.apple.com/p.m4a", "primaryGenreName": "Pop", "trackTimeMillis": 201400}


def test_song_details(make, net):
    other = {**ROW, "trackName": "You"}
    net.replies["itunes.apple.com"] = {"results": [{"wrapperType": "artist"}, {**ROW, "artistName": "Zed"}, ROW, other, other]}
    r = make().get("/api/song", params={"title": "Hey", "artist": "Ann"})
    song = r.json()["song"]
    assert (song["album"], song["year"], song["genre"], song["seconds"]) == ("Alb", "2001", "Pop", 201)
    assert song["art_url"].endswith("600x600bb.jpg") and song["preview_url"].endswith("p.m4a")
    assert [m["title"] for m in r.json()["more"]] == ["You"]
    assert "s-maxage" in r.headers["cache-control"]


def test_search_is_remembered(make, net):
    net.replies["itunes.apple.com"] = {"results": [ROW]}
    c = make()
    assert [s["title"] for s in c.get("/api/search?q=hey").json()["songs"]] == ["Hey"]
    c.get("/api/search?q=hey")
    assert len(net.sent) == 1


def test_charts(make, net):
    net.replies["rss.marketingtools.apple.com"] = {"feed": {"results": [
        {"name": "Top", "artistName": "Bo", "releaseDate": "2026-01-01", "artworkUrl100": "https://i.example/a/100x100bb.jpg", "url": "https://music.apple.com/2"}]}}
    c = make()
    top = c.get("/api/charts?country=gb").json()["songs"][0]
    assert top["title"] == "Top" and top["links"]["apple_music"]["direct"]
    assert "/gb/" in str(net.sent[0].url)
    assert c.get("/api/charts?country=../x").status_code == 422


def test_catalogue_down(make):
    r = make().get("/api/search?q=x")
    assert r.status_code == 503 and r.headers["cache-control"] == "no-store"


def test_a_refused_request_is_tried_again(make, net, monkeypatch):
    import httpx
    codes = iter([403, 200])
    monkeypatch.setattr(net, "handle", lambda request: httpx.Response(next(codes), json={"results": [ROW]}))
    assert len(make().get("/api/search?q=hey").json()["songs"]) == 1
