import json
import re

from app import main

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


def collection(number, name, date, **more):
    return {"wrapperType": "collection", "collectionId": number, "collectionName": name, "artistName": "Ann", "artistId": 7,
            "releaseDate": date, "trackCount": 9, "collectionViewUrl": "https://music.apple.com/a", **more}


ARTIST = {"wrapperType": "artist", "artistId": 7, "artistName": "Ann", "primaryGenreName": "Pop"}


def test_artist_page(make, net):
    net.replies["itunes.apple.com"] = {"results": [
        ARTIST, collection(1, "Old", "1999"), collection(2, "New", "2020"), collection(3, "One - Single", "2010"), collection(4, "Few - EP", "2011"),
        collection(5, "New", "2020"), ROW, ROW]}
    c = make()
    for query in ("id=7", "name=ann", "name=Ann%20%26%20Bob"):
        r = c.get(f"/api/artist?{query}").json()
        assert r["name"] == "Ann" and [s["title"] for s in r["songs"]] == ["Hey"]
        assert [(a["title"], a["kind"]) for a in r["albums"]] == [("New", "album"), ("Few", "ep"), ("One", "single"), ("Old", "album")]
    assert c.get("/api/artist?name=Nobody").status_code == 404
    assert c.get("/api/artist").status_code == 404


def test_album_page(make, net):
    net.replies["itunes.apple.com"] = {"results": [collection(1, "Old", "1999"), {**ROW, "trackNumber": 1, "collectionId": 1}]}
    r = make().get("/api/album?id=1").json()
    assert r["title"] == "Old" and r["artist_id"] == 7
    assert (r["songs"][0]["title"], r["songs"][0]["album_id"], r["songs"][0]["track"]) == ("Hey", 1, 1)


def test_search_kinds(make, net):
    net.replies["itunes.apple.com"] = {"results": [ARTIST, collection(1, "Old", "1999"), ROW]}
    c = make()
    assert c.get("/api/search?q=a&kind=artists").json()["artists"][0]["name"] == "Ann"
    assert c.get("/api/search?q=a&kind=albums").json()["albums"][0]["title"] == "Old"
    assert c.get("/api/search?q=a&kind=nope").status_code == 422


def test_album_search_keeps_the_best_match_first(make, net):
    net.replies["itunes.apple.com"] = {"results": [collection(1, "Best", "1999"), collection(2, "Newer", "2020")]}
    assert [a["title"] for a in make().get("/api/search?q=best&kind=albums").json()["albums"]] == ["Best", "Newer"]


def entry(title, artist="Ann", genre="Country", number=7):
    return {"im:name": {"label": title}, "im:artist": {"label": artist, "attributes": {"href": f"https://music.apple.com/us/artist/a1/{number}?uo=2"}},
            "im:image": [{"label": "https://i.example/a/55x55bb.png"}, {"label": "https://i.example/a/170x170bb.png"}],
            "im:collection": {"im:name": {"label": "Alb"}, "link": {"attributes": {"href": "https://music.apple.com/us/album/2-many/12?uo=2"}}},
            "link": [{"attributes": {"rel": "alternate", "href": "https://music.apple.com/1"}}, {"attributes": {"rel": "enclosure", "href": "https://audio-ssl.itunes.apple.com/p.m4a"}}],
            "category": {"attributes": {"label": genre}}, "im:releaseDate": {"label": "2025-10-17"}}


def test_style_charts(make, net):
    net.replies["itunes.apple.com"] = {"feed": {"entry": [entry("One"), entry("Snow", genre="Holiday"), entry("One"), entry("Two")]}}
    c = make()
    songs = c.get("/api/charts?genre=6").json()["songs"]
    assert [s["title"] for s in songs] == ["One", "Two"]
    s = songs[0]
    assert (s["artist_id"], s["album_id"], s["year"], s["genre"]) == (7, 12, "2025", "Country")
    assert s["art_url"].endswith("600x600bb.png") and s["preview_url"].endswith("p.m4a")
    net.replies["itunes.apple.com"] = {"feed": {"entry": entry("Only")}}
    assert len(c.get("/api/charts?genre=14").json()["songs"]) == 1
    net.replies["itunes.apple.com"] = {"feed": {}}
    assert c.get("/api/charts?genre=2").json()["songs"] == []


def test_suggested_playlists(make, net):
    tracks = [{**ROW, "trackName": f"Song {i}", "artistId": a} for a in (27, 28) for i in range(9)]
    extra = [{**ROW, "trackName": t, "artistId": 27} for t in ("Song 1 (Remastered)", "Song 9 (Live)", "Carol of Christmas")] + [{**ROW, "trackName": "Guest", "artistId": 99}]
    main.MIXES["test"] = {"key": "test", "artists": [27, 28]}
    try:
        net.replies["itunes.apple.com"] = {"results": tracks + extra}
        c = make()
        songs = c.get("/api/mix?key=test").json()["songs"]
        assert len(songs) == 10 and {s["artist_id"] for s in songs} == {27, 28}
        assert not {"Song 1 (Remastered)", "Song 9 (Live)", "Carol of Christmas", "Guest"} & {s["title"] for s in songs}
        assert c.get("/api/mix?key=test").json()["songs"] == songs  # the same all day
    finally:
        del main.MIXES["test"]
    net.replies["itunes.apple.com"] = {"feed": {"entry": [entry(f"Hit {i}") for i in range(50)]}}
    assert len(c.get("/api/mix?key=jazz").json()["songs"]) == 40
    assert c.get("/api/mix?key=nope").status_code == 404


def test_the_playlist_list_is_sound():
    assert len(main.MIXES) == sum(len(g["mixes"]) for g in json.loads((main.ROOT / "static" / "mixes.json").read_text("utf-8"))["groups"])
    for key, mix in main.MIXES.items():
        assert re.fullmatch(r"[\w-]+", key) and mix["name"] and mix["note"]
        assert mix.get("genre") or len(set(mix["artists"])) == len(mix["artists"]) >= 5


def test_suggestions_while_typing(make, net):
    net.replies["itunes.apple.com"] = {"results": [
        {**ROW, "trackName": "Halo", "artistName": "Beyonc\u00e9 & Jay-Z", "artistId": 5}, {**ROW, "trackName": "Halo", "artistName": "Beyonc\u00e9", "artistId": 5},
        {**ROW, "trackName": "Halo", "artistName": "Beyonc\u00e9", "artistId": 5}, {**ROW, "trackName": "Beyond", "artistName": "Leon", "artistId": 6}]}
    c = make()
    body = c.get("/api/suggest?q=beyonce").json()
    assert body["artists"] == [{"id": 5, "name": "Beyonc\u00e9"}]
    assert len(body["songs"]) == 3 and body["songs"][0]["preview_url"]
    assert c.get("/api/suggest?q=").status_code == 422


def test_brief_details_take_one_request(make, net):
    net.replies["itunes.apple.com"] = {"results": [ROW]}
    r = make().get("/api/song?title=Hey&artist=Ann&brief=true").json()
    assert r["song"]["title"] == "Hey" and r["more"] == [] and len(net.sent) == 1
