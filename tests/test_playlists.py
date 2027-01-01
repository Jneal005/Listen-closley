import os
"""Playlists and the player, in a real browser. Apple and YouTube are stand-ins."""
import io
import json
import wave

import pytest

from .test_browser import open_page, site, sync_api  # noqa: F401

pytestmark = pytest.mark.browser
expect = sync_api.expect


def song(title, artist="Ann", preview=True):
    links = {k: {"url": f"https://music.apple.com/us/album/a/1?i={len(title)}", "direct": k == "apple_music"} for k in ("spotify", "youtube", "apple_music")}
    return {"title": title, "artist": artist, "album": "Alb", "album_id": 1, "seconds": 185, "genre": "Pop", "links": links,
            "preview_url": f"https://audio-ssl.itunes.apple.com/{title}.wav" if preview else None}


def sound(seconds):
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000); w.writeframes(b"\0\0" * int(8000 * seconds))
    return out.getvalue()


FAKE_YOUTUBE = """
self.YT = { Player: class {
  constructor(frame, { events }) { this.events = events; self.fakeVideo = this; this.id = new URL(frame.src).pathname.split("/").pop(); this.state = -1;
    setTimeout(() => { events.onReady(); this.go(); }, 0); }
  go() { (self.videos ??= []).push(this.id); if (this.id.startsWith("blocked")) this.events.onError({ data: 150 }); else this.set(1); }
  set(s) { this.state = s; this.events.onStateChange({ data: s }); }
  loadVideoById(id) { this.id = id; this.go(); }
  pauseVideo() { if (this.state === 1) this.set(2); } playVideo() { this.set(1); } getPlayerState() { return this.state; }
  getCurrentTime() { return self.clock ?? 0; } getDuration() { return 60; } seekTo(s) { self.clock = s; }
} };
self.onYouTubeIframeAPIReady();
"""


@pytest.fixture
def page(open_page):  # noqa: F811
    def go(phone=False, seconds=20, finder=False, touch=False, **stored):
        page = open_page(phone=phone, touch=touch)
        page.route("https://audio-ssl.itunes.apple.com/**", lambda r: r.fulfill(body=sound(seconds), content_type="audio/wav"))
        page.route("**/api/song?*", lambda r: r.fulfill(json={"song": None, "more": []}))
        page.route("https://www.youtube.com/iframe_api", lambda r: r.fulfill(body=FAKE_YOUTUBE, content_type="text/javascript"))
        page.route("https://www.youtube-nocookie.com/**", lambda r: r.fulfill(body="<p>video", content_type="text/html"))
        page.route("https://embed.music.apple.com/**", lambda r: r.fulfill(body="<p>apple", content_type="text/html"))
        if finder:
            page.route("**/api/config", lambda r: r.fulfill(json={**r.fetch().json(), "youtube": True}))
        for key, value in stored.items():
            page.evaluate("([k, v]) => localStorage.setItem(k, v)", [key.replace("_", "-"), json.dumps(value)])
        page.reload()
        expect(page.locator("#name")).to_have_attribute("aria-label", "Listen")
        return page
    return go


def saved(page):
    return page.evaluate("JSON.parse(localStorage.getItem('playlists') ?? '[]')")


def playlist(*titles):
    return [{"id": 5, "name": "Road trip", "at": 1, "songs": [song(t) for t in titles]}]


def test_make_and_edit_a_playlist(page):
    page = page(playlists=[])
    page.route("**/api/search?*", lambda r: r.fulfill(json={"songs": [song("One"), song("Two"), song("Three")]}))
    page.get_by_role("link", name="Library").click()
    page.get_by_role("radio", name="Playlists").check()
    page.get_by_role("button", name="New playlist").click()
    page.get_by_label("Playlist name").fill("Road trip")
    page.get_by_role("button", name="Create").click()
    view = page.locator("#view-playlist")
    expect(view.locator("h2")).to_have_text("Road trip")
    view.get_by_label("Search for songs to add").fill("x")
    view.get_by_role("button", name="Search").click()
    for t in ("One", "Two", "Three"):
        view.get_by_role("button", name=f"Add {t}").click()
    expect(view.locator(".tracklist li")).to_have_count(3)
    expect(view).to_contain_text("3 songs, 9 minutes")

    view.get_by_role("button", name="Edit").click()
    view.get_by_role("button", name="Move Three up").click()
    view.get_by_role("button", name="Remove One").click()
    view.get_by_label("Playlist name").fill("Long drive")
    view.get_by_role("button", name="Done").click()
    expect(view.locator("h2")).to_have_text("Long drive")
    page.reload()
    assert [s["title"] for s in saved(page)[0]["songs"]] == ["Three", "Two"]
    page.get_by_role("button", name="More for Two").click()
    page.get_by_role("button", name="Remove from this playlist").click()
    page.get_by_role("button", name="Undo").click()
    expect(view.locator(".tracklist li")).to_have_count(2)

    view.get_by_role("button", name="Edit").click()
    view.get_by_role("button", name="Delete playlist").click()
    assert saved(page) == []
    page.get_by_role("button", name="Undo").click()
    assert saved(page)[0]["name"] == "Long drive"
    assert page.problems == []


def test_add_from_a_song_menu(page):
    page = page(playlists=playlist("One"), found_songs=[{"id": "1", "at": 1, "mode": "listen", "times": 1, "song": song("Two")}])
    page.get_by_role("link", name="Library").click()
    for note in ('Added to "Road trip"', 'Already in "Road trip"'):
        page.get_by_role("button", name="More for Two").click()
        page.get_by_role("button", name="Add to a playlist").click()
        page.locator("#sheet .item", has_text="Road trip").click()
        expect(page.locator("#toast")).to_contain_text(note)
    assert [s["title"] for s in saved(page)[0]["songs"]] == ["One", "Two"]
    page.get_by_role("radio", name="Artists").check()
    expect(page.locator(".librarybody li")).to_contain_text(["2 songs"])
    page.get_by_role("radio", name="Albums").check()
    expect(page.locator(".librarybody li")).to_have_count(1)
    assert page.problems == []


def test_previews_play_one_after_another(page):
    page = page(phone=True, seconds=0.6, playlists=playlist("One", "Two", "Three"))
    page.evaluate("location.hash = '#playlist-5'")
    page.get_by_role("button", name="Play", exact=True).first.click()
    now = page.locator("#now b")
    expect(now).to_have_text("Two")
    page.get_by_role("link", name="Charts").click()  # the music goes on
    expect(now).to_have_text("Three")
    page.get_by_role("button", name="Previous song").click()
    expect(now).to_have_text("Two")
    page.get_by_role("button", name="Up next").click()
    page.get_by_role("button", name="Close the player").click()
    expect(page.locator("#player")).to_be_hidden()
    assert page.problems == []


def test_full_songs_on_youtube(page):
    page = page(finder=True, playlists=playlist("One", "Two", "Lost"))
    asked = []

    def find(route):
        asked.append(route.request.url)
        name = route.request.url.split("title=")[1].split("&")[0]
        route.fulfill(json={"ids": {"One": ["blocked-one", "video-one"], "Two": ["video-two"]}.get(name, [])})
    page.route("**/api/youtube?*", find)
    page.evaluate("location.hash = '#playlist-5'")
    play = page.locator("#view-playlist").get_by_role("button", name="Play", exact=True)
    play.click()
    now = page.locator("#now b")
    page.wait_for_function("() => self.videos?.at(-1) === 'video-one'")  # a blocked video is passed over
    box = page.locator("#stage iframe").bounding_box()
    assert box["width"] >= 200 and box["height"] >= 200
    page.get_by_role("button", name="Pause", exact=True).click()
    page.locator("#now").get_by_role("button", name="Play", exact=True).click()
    page.evaluate("fakeVideo.set(0)")
    expect(now).to_have_text("Two")
    page.wait_for_function("() => self.videos.at(-1) === 'video-two'")
    page.evaluate("fakeVideo.set(0)")
    expect(page.locator("#toast")).to_contain_text("No YouTube video was found")  # the preview plays instead, no link needed
    expect(page.locator("#stage form")).to_have_count(0)
    expect(page.locator("#now").get_by_role("button", name="Pause", exact=True)).to_be_visible()
    count = len(asked)
    play.click()  # found videos are remembered
    page.wait_for_function("() => self.videos.length >= 5")
    assert len(asked) == count
    page.evaluate("location.hash = '#listen'")
    page.locator("#listen-button").click()  # the microphone shouldn't hear the app
    page.wait_for_function("() => fakeVideo.state === 2")
    assert page.problems == []


def test_covers_play_and_text_opens(page):
    page = page(playlists=playlist("One", "Two", "Three"))
    page.route("**/api/album?*", lambda r: r.fulfill(json={"id": 1, "title": "Alb", "artist": "Ann", "songs": [song("Track A"), song("Track B")]}))
    page.route("**/api/charts?*", lambda r: r.fulfill(json={"songs": [song("Top"), song("Second")]}))
    now, rest = page.locator("#now b"), page.locator("#rest .rows li")
    page.evaluate("location.hash = '#playlist-5'")
    page.get_by_role("button", name="Play Two by Ann").click()
    expect(now).to_have_text("Two")
    expect(rest).to_have_count(3)  # the whole list, with this song marked
    expect(page.locator("#rest .playing b")).to_have_text("Two")
    expect(page.locator(".tracklist .playing b")).to_have_text("Two")
    page.locator(".tracklist").get_by_role("button", name="Pause Two by Ann").click()
    expect(page.locator("body")).to_have_attribute("data-sound", "off")
    page.locator(".tracklist .open").first.click()
    expect(page.locator("#view-song .about h2")).to_have_text("One")
    expect(now).to_have_text("Two")
    page.locator("#view-song .cover .play").click()
    expect(now).to_have_text("One")

    page.get_by_role("link", name="Charts").click()
    page.get_by_role("button", name="Play Top by Ann").click()
    expect(now).to_have_text("Top")
    assert page.url.endswith("#charts")
    page.locator("#view-charts .open").first.click()
    expect(page.locator("#view-song .about h2")).to_have_text("Top")

    page.get_by_role("link", name="Library").click()
    page.get_by_role("radio", name="Albums").check()
    page.get_by_role("button", name="Play Alb by Ann").click()
    expect(now).to_have_text("Track A")
    page.get_by_role("radio", name="Playlists").check()
    page.get_by_role("button", name="Play Road trip").click()
    expect(now).to_have_text("One")
    page.locator(".covers .open", has_text="Road trip").click()
    expect(page.locator("#view-playlist h2")).to_have_text("Road trip")
    assert page.problems == []


def test_suggested_playlists(page):
    page = page(playlists=[], searches=["quiet songs"], found_songs=[{"id": str(i), "at": 1, "mode": "listen", "fav": True, "times": 1, "song": song(f"Fav {i}")} for i in range(4)])
    page.route("**/api/search?*", lambda r: r.fulfill(json={"songs": [song(f"Quiet {i}", "Cy") for i in range(8)]}))
    page.route("**/api/artist?*", lambda r: r.fulfill(json={"id": 7, "name": "Ann", "genre": "Pop", "songs": [song(f"Ann {i}") for i in range(9)], "albums": []}))
    page.route("**/api/charts?*", lambda r: r.fulfill(json={"songs": [song(f"Hit {i}", f"Star {i}") for i in range(20)]}))
    page.route("**/api/mix?*", lambda r: r.fulfill(json={"songs": [song(f"Blue {i}", "Miles") for i in range(12)]} if "key=jazz-classics" in r.request.url else {"songs": []}))
    lookups = []
    page.on("request", lambda r: lookups.append(r.url) if "/api/youtube" in r.url else None)
    view, mix, now = page.locator("#view-discover"), page.locator("#view-mix"), page.locator("#now b")
    page.get_by_role("link", name="Discover").click()
    for name in ("Your mix", "Ann mix", "Pop for you", "From your searches", "Your favorites", "Jazz classics", "Instrumentals", "Lo-fi beats"):
        expect(view.get_by_role("button", name=f"Play {name}", exact=True)).to_be_visible()

    # One made for you: open it, and add it all.
    view.locator(".mixes .open", has_text="From your searches").click()
    expect(mix.locator(".tracklist li")).to_have_count(8)
    page.reload()
    expect(mix.locator("h2")).to_have_text("From your searches")
    mix.get_by_role("button", name="Add to my playlists").click()
    assert len(saved(page)[0]["songs"]) == 8
    mix.get_by_role("button", name="Open my copy").click()
    expect(page.locator("#view-playlist h2")).to_have_text("From your searches")

    # One of the set ones has its own address, and its cover plays it.
    page.get_by_role("link", name="Discover").click()
    view.get_by_role("button", name="Play Jazz classics").click()
    expect(now).to_have_text("Blue 0")
    view.locator(".mixes .open", has_text="Jazz classics").click()
    assert page.url.endswith("#mix-jazz-classics")
    page.reload()
    expect(mix.locator(".tracklist li")).to_have_count(12)
    mix.get_by_role("button", name="Add to my playlists").click()
    assert [p["name"] for p in saved(page)] == ["Jazz classics", "From your searches"]
    assert lookups == []
    assert page.problems == []


def test_paste_a_link_without_a_key(page):
    page = page(playlists=playlist("One"), settings={"playWith": "youtube"})
    page.evaluate("location.hash = '#playlist-5'")
    page.locator("#view-playlist").get_by_role("button", name="Play", exact=True).click()
    page.get_by_label("Paste the song's YouTube link").fill("https://youtu.be/abcdefghijk?si=1")
    page.get_by_role("button", name="Play it").click()
    page.wait_for_function("() => self.videos?.at(-1) === 'abcdefghijk'")
    assert page.problems == []


def test_add_songs_by_link(page):
    page = page(phone=True, playlists=playlist("One"), settings={"playWith": "preview"})
    pasted = {**song("Homemade", "Bob", preview=False), "links": {**song("x")["links"], "apple_music": {"url": "https://music.apple.com/us/search", "direct": False}}}
    page.route("**/api/youtube/song?*", lambda r: r.fulfill(json={"song": pasted}) if "id=abcdefghijk" in r.request.url
               else r.fulfill(status=404, json={"error": {"code": "youtube_missing", "message": "YouTube has no video at that link."}}))
    page.get_by_role("link", name="Library").click()
    box, add = page.get_by_label("YouTube link of a song to add"), page.get_by_role("button", name="Add song")
    for text, answer in (("hello", "isn't a link"), ("https://www.youtube.com/playlist?list=PL12345678901", "whole YouTube playlist"), ("https://youtu.be/zzzzzzzzzzz", "no video at that link")):
        box.fill(text)
        add.click()
        expect(page.locator(".linknote")).to_contain_text(answer)
    page.problems.clear()  # the 404 above
    box.fill("https://m.youtube.com/watch?feature=share&v=abcdefghijk&t=3")
    add.click()
    expect(page.locator("#toast")).to_contain_text('Added "Homemade" by Bob.')
    expect(page.locator(".librarybody .rows li")).to_have_count(1)
    expect(page.locator(".linknote")).to_be_hidden()
    assert page.evaluate("document.documentElement.scrollWidth") <= 390

    # It plays that video even when previews are chosen.
    page.get_by_role("button", name="More for Homemade").click()
    page.get_by_role("button", name="Play", exact=True).click()
    page.wait_for_function("() => self.videos?.at(-1) === 'abcdefghijk'")

    page.evaluate("location.hash = '#playlist-5'")
    page.get_by_label("Search for songs to add").fill("https://www.youtube.com/watch?v=abcdefghijk")
    page.locator("#view-playlist").get_by_role("button", name="Search").click()
    expect(page.locator(".tracklist li")).to_have_count(2)
    assert saved(page)[0]["songs"][1]["title"] == "Homemade"
    assert page.problems == []


def test_paste_a_link_in_search(page):
    page = page(phone=True, playlists=playlist("One"), settings={"playWith": "preview"})
    asked, pasted = [], {**song("Homemade", "Bob", preview=False)}
    def answer(r):
        asked.append(r.request.url)
        if "id=abcdefghijk" in r.request.url: return r.fulfill(json={"song": pasted})
        r.fulfill(status=404, json={"error": {"code": "youtube_missing", "message": "YouTube has no video at that link."}})
    page.route("**/api/youtube/song?*", answer)
    page.route("**/api/search?*", lambda r: r.fulfill(json={"songs": [song("Three")], "artists": [], "albums": []}))
    page.evaluate("location.hash = '#search'")
    view = page.locator("#view-search")
    box, go = view.get_by_label("Song, artist, album or YouTube link"), view.get_by_role("button", name="Search")
    for text, said in (("https://www.youtube.com/playlist?list=PL12345678901", "whole YouTube playlist"), ("https://youtu.be/zzzzzzzzzzz", "no video at that link")):
        box.fill(text); go.click()
        expect(view).to_contain_text(said)
    page.problems.clear()  # the 404 above
    # Pasting is enough, and the link isn't kept as a search.
    box.fill("https://m.youtube.com/watch?v=abcdefghijk&t=3")
    box.dispatch_event("paste")
    card = view.locator(".fromlink")
    expect(card.locator(".rows b")).to_have_text("Homemade")
    expect(view.get_by_role("radio", name="Artists")).to_be_hidden()
    page.wait_for_timeout(700)
    if os.getenv("SHOTS"): page.screenshot(path=os.getenv("SHOTS") + "/60-link.png")
    card.get_by_role("button", name="Add to library").click()
    expect(page.locator("#toast")).to_contain_text('Added "Homemade" by Bob.')
    expect(card.get_by_role("link", name="In your library")).to_be_visible()
    page.get_by_role("button", name="Undo").click()
    expect(card.get_by_role("button", name="Add to library")).to_be_visible()
    card.get_by_role("button", name="Add to playlist").click()
    page.locator("#sheet .item", has_text="Road trip").click()
    assert saved(page)[0]["songs"][1]["title"] == "Homemade"
    card.get_by_role("button", name="Play", exact=True).click()
    page.wait_for_function("() => self.videos?.at(-1) === 'abcdefghijk'")
    count = len(asked)
    page.get_by_role("link", name="Charts").click()
    page.get_by_role("link", name="Search").click()
    expect(card).to_be_visible()
    assert len(asked) == count and not page.evaluate("localStorage.searches")
    # Names still work as before.
    box.fill("three"); go.click()
    expect(view.locator(".rows b")).to_have_text("Three")
    expect(view.get_by_role("radio", name="Artists")).to_be_attached()
    assert page.evaluate("document.documentElement.scrollWidth") <= 390 and page.problems == []


def test_make_a_playlist_from_links(page):
    page = page(phone=True, playlists=[])
    def answer(r):
        for id, title in (("aaaaaaaaaaa", "First"), ("bbbbbbbbbbb", "Second")):
            if f"id={id}" in r.request.url: return r.fulfill(json={"song": song(title, preview=False)})
        r.fulfill(status=404, json={"error": {"code": "youtube_missing", "message": "YouTube has no video at that link."}})
    page.route("**/api/youtube/song?*", answer)
    page.get_by_role("link", name="Library").click()
    page.get_by_role("radio", name="Playlists").check()
    page.get_by_role("button", name="New playlist").click()
    sheet = page.locator("#sheet")
    box = sheet.get_by_label("YouTube link of a song to add")
    sheet.get_by_label("Playlist name").fill("Road trip")
    box.fill("https://youtu.be/aaaaaaaaaaa"); box.dispatch_event("paste")  # pasting is enough
    expect(sheet.locator(".linkadder li b")).to_have_text(["First"])
    box.fill("https://youtu.be/zzzzzzzzzzz"); sheet.get_by_role("button", name="Create").click()
    expect(sheet.locator(".linknote")).to_contain_text("no video at that link")
    assert saved(page) == []
    page.problems.clear()  # the 404 above
    box.fill("https://youtu.be/bbbbbbbbbbb"); box.press("Enter")
    expect(sheet.locator(".linkadder li b")).to_have_text(["First", "Second"])
    if os.getenv("SHOTS"): page.screenshot(path=os.getenv("SHOTS") + "/61-new.png")
    sheet.get_by_role("button", name="Remove First").click()
    box.fill("https://youtu.be/aaaaaaaaaaa")  # still in the box when Create is pressed
    sheet.get_by_role("button", name="Create").click()
    expect(page.locator("#view-playlist h2")).to_have_text("Road trip")
    assert [s["title"] for s in saved(page)[0]["songs"]] == ["Second", "First"]
    page.locator("#view-playlist").get_by_role("button", name="Play", exact=True).click()
    page.wait_for_function("() => self.videos?.at(-1) === 'bbbbbbbbbbb'")
    assert page.evaluate("document.documentElement.scrollWidth") <= 390 and page.problems == []


def test_apple_music_player(page):
    page = page(playlists=playlist("One", "Three"))
    page.evaluate("location.hash = '#playlist-5'")
    page.locator("#view-playlist").get_by_role("button", name="Play", exact=True).click()
    page.get_by_role("radio", name="Apple Music").check()
    frame = page.locator("#stage iframe")
    expect(frame).to_have_attribute("src", "https://embed.music.apple.com/us/album/a/1?i=3")
    page.get_by_role("button", name="Next song").click()
    expect(frame).to_have_attribute("src", "https://embed.music.apple.com/us/album/a/1?i=5")
    assert page.problems == []


@pytest.mark.parametrize("width,height", [(1280, 640), (1440, 800), (1920, 960), (390, 844)])
def test_the_player_leaves_room_for_the_page(page, width, height):
    page = page(finder=True, playlists=playlist(*[f"Song {i}" for i in range(12)]))
    page.route("**/api/youtube?*", lambda r: r.fulfill(json={"ids": ["video-one"]}))
    page.set_viewport_size({"width": width, "height": height})
    page.evaluate("location.hash = '#playlist-5'")
    page.locator("#view-playlist").get_by_role("button", name="Play", exact=True).click()
    page.wait_for_function("() => self.videos?.length")
    assert page.evaluate("document.documentElement.scrollWidth") <= width
    player, theme = page.locator("#player").bounding_box(), page.locator("#theme").bounding_box()
    if width > 900:
        assert theme["x"] + theme["width"] <= player["x"]
        assert page.locator("main").bounding_box()["width"] + player["width"] > width * 0.9
    else:
        nav = page.locator("#nav").bounding_box()
        assert player["y"] + player["height"] <= nav["y"] + 1
        assert player["height"] < height / 2
    page.get_by_role("link", name="Search").click()
    assert page.evaluate("document.documentElement.scrollWidth") <= width


def test_suggestions_while_typing(page):
    page = page(playlists=[{"id": "p", "name": "Mine", "at": 1, "songs": [{**song("Tango", "Tay"), "artist_id": 9}]}], searches=["tame songs", "jazz"])
    page.route("**/api/charts?*", lambda r: r.fulfill(json={"songs": [song("Table", "Cy")]}))
    page.route("**/api/search?*", lambda r: r.fulfill(json={"songs": [song("Result")]}))
    page.route("**/api/song?*", lambda r: r.fulfill(json={"song": None, "more": []}))
    page.route("**/names.json", lambda r: r.fulfill(json=[["Al Taylor", 1], ["Taylor Swift", 2], ["Bo", 4]][1:]))
    asked = []
    def suggest(route):
        asked.append(route.request.url)
        route.fulfill(json={"artists": [{"id": 3, "name": "Taylor"}], "songs": [song("Take Off", "Bo")]})
    page.route("**/api/suggest?*", suggest)
    page.get_by_role("link", name="Search").click()
    box, options = page.get_by_role("combobox"), page.locator("#view-search [role=option]")

    # An empty box offers past searches. Typing narrows them and adds songs and artists.
    box.click()
    expect(options).to_have_text(["tame songs", "jazz"])
    box.press_sequentially("ta", delay=40)
    expect(options.locator("b")).to_have_text(["tame songs", "Taylor Swift", "Taylor", "Tango", "Table", "Take Off"])
    assert len(asked) == 1  # one request per pause, not per letter
    assert options.first.locator(".typed").text_content() == "ta"

    # Keys: down, enter, escape.
    box.press("ArrowDown")
    expect(options.first).to_have_attribute("aria-selected", "true")
    box.press("Enter")
    expect(box).to_have_value("tame songs")
    expect(page.locator("#view-search .rows b")).to_have_text("Result")
    expect(options).to_have_count(0)
    box.fill("ta")
    expect(options).to_have_count(6)
    box.press("Escape")
    expect(page.locator("#view-search .suggest")).to_be_hidden()

    # A cover plays its song, the words open its page, an artist opens theirs.
    box.fill("tan")
    options.filter(has_text="Tango").locator(".art").click()
    expect(page.locator("#now b")).to_have_text("Tango")
    assert page.url.endswith("#search")
    box.fill("tan")
    options.filter(has_text="Tango").locator("b").click()
    expect(page.locator("#view-song h2").first).to_have_text("Tango")

    # Adding to a playlist has the same suggestions.
    page.goto(page.url.split("#")[0] + "#playlist-p")
    page.locator("#add-words").fill("take")
    page.locator("#view-playlist [role=option]", has_text="Take Off").click()
    expect(page.get_by_role("button", name="Add Result")).to_be_visible()
    assert page.problems == []


def test_autoplay_can_be_switched_off(page):
    page = page(phone=False, seconds=0.6, playlists=playlist("One", "Two", "Three"))
    page.evaluate("location.hash = '#playlist-5'")
    page.get_by_role("button", name="Play", exact=True).first.click()
    now, auto = page.locator("#now b"), page.get_by_role("switch", name="Autoplay")
    expect(auto).to_have_attribute("aria-checked", "true")
    auto.click()
    expect(auto).to_have_attribute("aria-checked", "false")
    playing = now.text_content()
    page.wait_for_timeout(1800)  # three songs' worth
    expect(now).to_have_text(playing)
    expect(page.locator("#now").get_by_role("button", name="Play", exact=True)).to_be_visible()

    # It stays off after a reload, Next still works, and switching it on lets the list run again.
    page.reload()
    page.locator("#view-playlist").get_by_role("button", name="Play", exact=True).click()
    page.wait_for_timeout(1200)
    expect(now).to_have_text("One")
    page.get_by_role("switch", name="Autoplay").click()
    page.get_by_role("button", name="Next song").click()
    expect(now).to_have_text("Three")
    assert page.problems == []


def test_history(page):
    day = 864e5
    now = page(phone=True).evaluate("Date.now()")
    old = [{"at": now - 40 * day, "times": 3, "song": {"title": "Old one", "artist": "Zed"}}]  # from before there was a history
    page = page(phone=True, finder=True, playlists=playlist("One", "Two"), played_songs=old)
    page.route("**/api/youtube?*", lambda r: r.fulfill(json={"ids": ["aaaaaaaaaaa"]}))
    page.evaluate("location.hash = '#playlist-5'")
    page.get_by_role("button", name="Play", exact=True).first.click()
    page.wait_for_function("() => self.fakeVideo?.state === 1")
    page.evaluate("fakeVideo.set(2); fakeVideo.set(1); fakeVideo.set(3); fakeVideo.set(1)")  # pausing doesn't count again
    page.get_by_role("link", name="Library").click()
    page.get_by_role("radio", name="History").check()
    body = page.locator(".librarybody")
    expect(body.locator("li .open b")).to_have_text(["One", "Old one"])
    expect(body.locator("h3").first).to_contain_text("Today, ")
    assert __import__("re").search(r"\d{1,2}:\d\d.*, Ann", body.locator("li").first.inner_text())
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    # It grows while you watch, and the same song played twice is there twice.
    page.get_by_role("button", name="Next song").click()
    expect(body.locator("li .open b")).to_have_text(["Two", "One", "Old one"])
    page.get_by_role("button", name="Previous song").click()
    expect(body.locator("li .open b")).to_have_text(["One", "Two", "One", "Old one"])
    expect(body).to_contain_text("4 plays of 3 songs")

    # Search, remove one, undo, clear, and it's all still so after a reload.
    page.get_by_label("Search your history").fill("zed")
    expect(body.locator("li")).to_have_count(1)
    page.get_by_label("Search your history").fill("")
    body.get_by_role("button", name="Remove Two").click()
    expect(body.locator("li .open b")).to_have_text(["One", "One", "Old one"])
    page.get_by_role("button", name="Undo").click()
    expect(body.locator("li")).to_have_count(4)
    page.reload()
    page.get_by_role("radio", name="History").check()
    expect(body.locator("li")).to_have_count(4)
    page.get_by_role("button", name="Clear history").click()
    expect(body).to_contain_text("Nothing played yet")
    assert page.evaluate("localStorage.getItem('played-songs')") == "[]"
    assert page.problems == []


@pytest.mark.parametrize("phone", [False, True])
def test_like_and_add_from_the_player(page, phone):
    page = page(phone=phone, playlists=[*playlist("One", "Two"), {"id": 6, "name": "Gym", "at": 1, "songs": []}])
    library = lambda: page.evaluate("JSON.parse(localStorage.getItem('found-songs') ?? '[]').map((e) => [e.song.title, e.fav])")
    page.evaluate("location.hash = '#playlist-5'")
    page.get_by_role("button", name="Play", exact=True).first.click()
    if phone:
        page.get_by_role("button", name="Up next").click()
    heart = page.locator("#player").get_by_role("button", name="Like this song")
    heart.click()
    expect(heart).to_have_attribute("aria-pressed", "true")
    expect(heart).to_be_focused()
    assert library() == [["One", True]]
    heart.click()
    expect(heart).to_have_attribute("aria-pressed", "false")
    heart.click()

    # Each song has its own heart, and the song's page agrees with it.
    page.get_by_role("button", name="Next song").click()
    expect(heart).to_have_attribute("aria-pressed", "false")
    page.get_by_role("button", name="Previous song").click()
    expect(heart).to_have_attribute("aria-pressed", "true")
    page.locator("#now .open").click()
    favorite = page.get_by_role("button", name="Favorite")
    expect(favorite).to_have_attribute("aria-pressed", "true")
    favorite.click()
    if phone:
        page.get_by_role("button", name="Up next").click()
    expect(heart).to_have_attribute("aria-pressed", "false")
    heart.click()
    expect(favorite).to_have_attribute("aria-pressed", "true")

    page.locator("#player").get_by_role("button", name="Add to playlist").click()
    page.locator("#sheet .item", has_text="Gym").click()
    assert [s["title"] for s in next(p for p in saved(page) if p["name"] == "Gym")["songs"]] == ["One"]
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert page.problems == []


def test_collapse_the_player(page):
    page = page(finder=True, playlists=playlist("One", "Two"))
    page.route("**/api/youtube?*", lambda r: r.fulfill(json={"ids": ["aaaaaaaaaaa"]}))
    page.evaluate("location.hash = '#playlist-5'")
    page.locator("#view-playlist").get_by_role("button", name="Play", exact=True).click()
    page.wait_for_function("() => self.fakeVideo?.state === 1")
    full, width = page.locator("#player").bounding_box(), page.locator("#view-playlist").bounding_box()["width"]
    page.get_by_role("button", name="Collapse").click()
    page.wait_for_timeout(500)
    small, video = page.locator("#player").bounding_box(), page.locator("#stage iframe").bounding_box()
    assert small["height"] < full["height"] * .6 and page.locator("#view-playlist").bounding_box()["width"] > width + 200
    assert video["width"] >= 200 and video["height"] >= 200 and video["y"] >= small["y"]  # YouTube's rule: always in view
    assert page.evaluate("[self.videos.length, fakeVideo.state]") == [1, 1]  # it played on
    expect(page.get_by_role("button", name="Expand player")).to_be_focused()
    page.locator("#now").get_by_role("button", name="Next song").click()
    expect(page.locator("#now b")).to_have_text("Two")

    page.reload()  # remembered
    page.locator("#view-playlist").get_by_role("button", name="Play", exact=True).click()
    expect(page.get_by_role("button", name="Collapse")).to_be_hidden()
    page.wait_for_function("() => self.fakeVideo?.state === 1")
    shut = page.get_by_role("button", name="Close the player").bounding_box()
    video = page.locator("#stage iframe").bounding_box()
    assert shut["y"] + shut["height"] <= video["y"] + 1 and video["width"] >= 200 and video["height"] >= 200  # the X never covers the video
    assert page.locator("#stage").evaluate("(s) => getComputedStyle(s).borderTopWidth") == "2px"
    if os.getenv("SHOTS"): page.screenshot(path=os.getenv("SHOTS") + "/21-small-player.png")
    page.get_by_role("button", name="Expand player").click()
    expect(page.locator("#rest")).to_be_visible()
    page.get_by_role("button", name="Collapse").click()
    if os.getenv("SHOTS"):
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(500)
        page.screenshot(path=os.getenv("SHOTS") + "/24-phone-player.png")
    page.get_by_role("button", name="Close the player").click()
    expect(page.locator("#player")).to_be_hidden()
    expect(page.locator("#stage iframe")).to_have_count(0)
    assert page.problems == []


@pytest.mark.parametrize("width,height", [(390, 844), (360, 640), (430, 932), (320, 568)])
def test_the_phone_player_is_small(page, width, height):
    page = page(finder=True, phone=True, playlists=playlist("One", "A song with quite a long name in it", "Three"))
    page.set_viewport_size({"width": width, "height": height})
    page.route("**/api/youtube?*", lambda r: r.fulfill(json={"ids": ["aaaaaaaaaaa"]}))
    page.evaluate("location.hash = '#playlist-5'")
    page.locator("#view-playlist").get_by_role("button", name="Play", exact=True).click()
    page.wait_for_function("() => self.fakeVideo?.state === 1")
    page.locator("#now").get_by_role("button", name="Next song").click()
    page.wait_for_timeout(700)
    if os.getenv("SHOTS"): page.screenshot(path=os.getenv("SHOTS") + f"/70-{width}.png")
    bar, video = page.locator("#player").bounding_box(), page.locator("#stage iframe").bounding_box()
    assert bar["height"] <= 222 and video["width"] >= 200 and video["height"] >= 200
    seen = lambda name: page.locator("#player").get_by_role("button", name=name, exact=True).bounding_box()
    for name in (*(["Previous song"] if width > 383 else []), "Pause", "Next song", "Up next", "Close the player"):  # beside the video, and all on the screen
        b = seen(name)
        assert b["x"] >= video["x"] + video["width"] and b["x"] + b["width"] <= width and b["y"] + b["height"] <= bar["y"] + bar["height"] + 1, name
    assert page.evaluate("([x, y]) => document.elementFromPoint(x, y).tagName", [video["x"] + 100, video["y"] + 100]) == "IFRAME"
    page.get_by_role("button", name="Up next", exact=True).click()
    page.wait_for_timeout(300)
    if os.getenv("SHOTS"): page.screenshot(path=os.getenv("SHOTS") + f"/71-{width}.png")
    page.locator("#rest input[value=preview]").evaluate("(b) => b.click()")
    page.get_by_role("button", name="Up next", exact=True).click()
    page.wait_for_timeout(300)
    if os.getenv("SHOTS"): page.screenshot(path=os.getenv("SHOTS") + f"/72-{width}.png")
    assert page.locator("#player").bounding_box()["height"] <= 70 and seen("Close the player")["x"] + 44 <= width
    page.get_by_role("button", name="Up next", exact=True).click()
    page.locator("#rest input[value=apple]").evaluate("(b) => b.click()")
    page.get_by_role("button", name="Up next", exact=True).click()
    page.wait_for_timeout(300)
    if os.getenv("SHOTS"): page.screenshot(path=os.getenv("SHOTS") + f"/73-{width}.png")
    assert page.locator("#player").bounding_box()["height"] <= 270
    assert page.evaluate("document.documentElement.scrollWidth") <= width and page.problems == []


def test_previews_carry_on_with_the_screen_off(page):
    page = page(phone=True, seconds=1.2, playlists=[{"id": 5, "name": "Road trip", "at": 1, "songs": [song("One"), song("Two", preview=False), song("Three")]}], settings={"playWith": "preview"})
    asked = []
    def details(r):
        asked.append(r.request.url)
        r.fulfill(json={"song": song("Two"), "more": []})
    page.route("**/api/song?*", details)
    page.evaluate("""() => { self.acts = {}; const set = navigator.mediaSession.setActionHandler; navigator.mediaSession.setActionHandler = (n, f) => { acts[n] = f; set.call(navigator.mediaSession, n, f); };
        import('/player.js').then((m) => m.mountPlayer()); }""")
    page.wait_for_function("() => self.acts?.seekto")
    page.evaluate("location.hash = '#playlist-5'")
    page.locator("#view-playlist").get_by_role("button", name="Play", exact=True).click()
    playing = "(t) => navigator.mediaSession.metadata?.title === t && navigator.mediaSession.playbackState === 'playing'"
    page.wait_for_function(playing, arg="One")
    page.wait_for_function("() => true"); assert len(asked) == 1  # the next one is looked up while this one plays
    # The phone is locked: the page is hidden and draws no more frames.
    page.evaluate("() => { Object.defineProperty(document, 'hidden', { value: true }); Object.defineProperty(document, 'visibilityState', { value: 'hidden' }); self.requestAnimationFrame = () => 0; document.dispatchEvent(new Event('visibilitychange')); }")
    page.wait_for_function(playing, arg="Two", polling=100); page.wait_for_function(playing, arg="Three", polling=100)
    page.evaluate("acts.pause()"); page.wait_for_function("() => navigator.mediaSession.playbackState === 'paused'", polling=100)
    page.evaluate("acts.play()"); page.wait_for_function("() => navigator.mediaSession.playbackState === 'playing'", polling=100)
    page.evaluate("acts.previoustrack()"); page.wait_for_function(playing, arg="Two", polling=100)
    assert page.problems == []


def test_queue_button_and_one_tap_on_phones(page):
    page = page(phone=True, touch=True, finder=True, playlists=playlist("One", "Two", "Three"), found_songs=[{"id": "1", "at": 1, "mode": "listen", "times": 1, "song": song("Saved")}])
    page.route("**/api/youtube?*", lambda r: r.fulfill(json={"ids": ["video-" + r.request.url.split("title=")[1].split("&")[0]]}))
    page.evaluate("location.hash = '#playlist-5'")
    if os.getenv("SHOTS"): page.wait_for_timeout(600); page.screenshot(path=os.getenv("SHOTS") + "/80-rows.png")
    page.locator("#view-playlist .tracklist .open").nth(1).tap()  # the name, not the cover
    page.wait_for_function("() => self.videos?.at(-1) === 'video-Two' && fakeVideo.state === 1")
    assert page.evaluate("location.hash") == "#playlist-5"
    page.get_by_role("link", name="Library").click()
    page.get_by_role("button", name="Add Saved to the queue").tap()
    expect(page.locator("#toast")).to_contain_text('Added "Saved" to the queue.')
    expect(page.locator(".queue li b")).to_have_text(["One", "Two", "Three", "Saved"])
    page.wait_for_timeout(300); assert page.evaluate("self.videos.length") == 1  # what's playing isn't disturbed
    page.get_by_role("button", name="More for Saved").tap()  # its page is still there
    page.locator("#sheet").get_by_role("button", name="See song page").tap()
    expect(page.locator("#view-song h2").first).to_have_text("Saved")
    # The phone blocks the start: it says so, and the player's own button starts it.
    page.evaluate("() => { fakeVideo.set(-1); fakeVideo.events.onAutoplayBlocked(); }")
    expect(page.locator("#toast")).to_contain_text("one more press")
    page.locator("#now").get_by_role("button", name="Play", exact=True).tap()
    page.wait_for_function("() => fakeVideo.state === 1")
    assert page.evaluate("self.videos.length") == 1 and page.evaluate("document.documentElement.scrollWidth") <= 390
    assert page.problems == []


def test_a_name_opens_the_page_with_a_mouse(page):
    page = page(playlists=playlist("One"))
    page.evaluate("location.hash = '#playlist-5'")
    page.locator("#view-playlist .tracklist .open").click()
    expect(page.locator("#view-song h2").first).to_have_text("One")
    page.get_by_role("button", name="Add One to the queue").first.click()  # nothing is on yet, so it starts
    expect(page.locator("#now b")).to_have_text("One")
    assert page.problems == []


def test_thumbs_steer_discover(page):
    page = page(playlists=[], found_songs=[{"id": "1", "at": 1, "mode": "listen", "fav": True, "times": 1, "song": song("Fav", "Ann")}])
    page.route("**/api/artist?*", lambda r: r.fulfill(json={"id": 44984 if "Miles" in r.request.url else 7, "name": "Miles" if "Miles" in r.request.url else "Ann", "genre": "Pop",
        "songs": [song(f"{'Miles' if 'Miles' in r.request.url else 'Ann'} {i}", "Miles" if "Miles" in r.request.url else "Ann") for i in range(9)], "albums": []}))
    page.route("**/api/charts?*", lambda r: r.fulfill(json={"songs": [song(f"Hit {i}", f"Star {i % 5}") for i in range(20)]}))
    page.route("**/mixes.json", lambda r: r.fulfill(json={"groups": [{"name": "Jazz", "mixes": [{"key": "cool", "name": "Cool", "note": "n", "artists": [44984, 2]}]}]}))
    page.route("**/api/mix?*", lambda r: r.fulfill(json={"songs": [song(f"Cool {i}", "Bill") for i in range(8)]}))
    view = page.locator("#view-discover")
    page.get_by_role("link", name="Discover").click()
    picks = view.locator(".part").first.locator("li")
    expect(picks.first).to_be_visible()
    expect(view.get_by_role("button", name="Play More like this", exact=True)).to_have_count(0)

    # Down: the row goes, can come back, and its song isn't suggested again.
    title, count = picks.first.locator("b").text_content(), picks.count()
    view.get_by_role("button", name=f"Less like this: {title}").click()
    expect(picks).to_have_count(count - 1)
    page.get_by_role("button", name="Undo").click()
    expect(picks).to_have_count(count)
    assert page.evaluate("localStorage.getItem('ratings')") == "[]"
    view.get_by_role("button", name=f"Less like this: {title}").click()

    # Two down for an artist: none of theirs.
    page.evaluate("""() => { const r = JSON.parse(localStorage.ratings); for (const t of ['x', 'y']) r.push({ at: 1, value: -1, song: { title: t, artist: 'Star 1' } });
        r.push({ at: 2, value: 1, song: { title: 'So What', artist: 'Miles' } }); localStorage.ratings = JSON.stringify(r); }""")
    page.reload()
    expect(view.get_by_role("button", name="Play More like this", exact=True)).to_be_visible()  # from the thumb up
    expect(view.get_by_role("heading", name="Because you liked Miles")).to_be_visible()
    text = view.inner_text()
    assert title not in view.locator("b").all_text_contents() and "Star 1" not in text
    expect(picks.locator("b", has_text="Cool").first).to_be_visible()  # from the niche that artist belongs to

    # The player and the menu show and change the same thumbs.
    picks.first.locator(".play").click()
    up, first = page.locator("#player").get_by_role("button", name="More like this"), picks.first.locator(".rate").first
    up.click()
    expect(up).to_have_attribute("aria-pressed", "true")
    expect(first).to_have_attribute("aria-pressed", "true")
    picks.first.get_by_role("button", name="More for").click()
    page.get_by_role("button", name="Take back thumbs up").click()
    expect(up).to_have_attribute("aria-pressed", "false")
    page.get_by_role("link", name="Settings").click()
    page.get_by_role("button", name="Forget thumbs up and down").click()
    assert page.evaluate("localStorage.getItem('ratings')") == "[]"
    assert page.problems == []


def test_instrumentals(page):
    page = page(finder=True, playlists=playlist("One", "Two"))
    asked = []
    def find(route):
        asked.append(route.request.url)
        route.fulfill(json={"videos": [{"id": "blocked-one", "name": "One (Karaoke)", "channel": "K"}, {"id": "instr-video", "name": "One (Instrumental)", "channel": "Ann"}] if "title=One" in route.request.url else []})
    page.route("**/api/instrumental?*", find)
    page.route("**/api/youtube?*", lambda r: r.fulfill(json={"ids": ["aaaaaaaaaaa"]}))
    page.evaluate("location.hash = '#playlist-5'")
    page.locator("#view-playlist").get_by_role("button", name="Play", exact=True).click()
    now, press = page.locator("#now b"), page.locator("#player").get_by_role("button", name="Instrumental", exact=True)
    press.click()
    expect(now).to_have_text("One (Instrumental)")
    page.wait_for_function("() => self.videos.at(-1) === 'instr-video'")  # the first one was blocked
    expect(press).to_have_count(0)  # it already is one
    page.locator("#now .open").click()
    expect(page.locator("#view-song h2").first).to_have_text("One (Instrumental)")
    expect(page.get_by_text("Play preview")).to_have_count(0)  # that would have vocals
    page.evaluate("fakeVideo.set(0)")
    expect(now).to_have_text("Two")  # the list goes on

    # None found: say so, and keep playing.
    page.wait_for_function("() => self.videos.at(-1) === 'aaaaaaaaaaa' && fakeVideo.state === 1")
    count = page.evaluate("self.videos.length")
    press.click()
    expect(page.locator("#toast")).to_have_text('No instrumental of "Two" was found.')
    expect(now).to_have_text("Two")
    assert page.evaluate("self.videos.length") == count and len(asked) == 2
    assert page.problems == []


def test_chat(page):
    page = page(playlists=[{"id": 5, "name": "Road trip", "at": 1, "songs": [song("One"), song("Two")]}],
                found_songs=[{"id": "1", "at": 1, "mode": "listen", "fav": True, "times": 1, "song": song("Fav", "Cy")}])
    page.route("**/names.json", lambda r: r.fulfill(json=[["House of Pain", 9], ["Miles Davis", 44984]]))
    page.route("**/api/artist?*", lambda r: r.fulfill(json={"id": 44984, "name": "Miles Davis", "genre": "Jazz", "songs": [song("Guest", "Bob"), song("So What", "Miles Davis")], "albums": []}))
    page.route("**/api/mix?*", lambda r: r.fulfill(json={"songs": [song(f"{r.request.url.split('key=')[1].split('&')[0]} {i}", "Bill") for i in range(12)]}))
    page.route("**/api/search?*", lambda r: r.fulfill(json={"songs": [song("Found", "Dee")], "artists": []}))
    page.get_by_role("link", name="Chat").click()
    box, reply, now = page.get_by_label("Your message"), page.locator(".said:not(.mine)").last, page.locator("#now b")

    def say(text):
        box.fill(text)
        box.press("Enter")
        expect(page.locator(".said.mine").last).to_have_text(text)
        expect(page.locator(".thinking")).to_have_count(0)
        return reply.locator("p").first.text_content()

    page.get_by_role("button", name="What's in my library?").click()
    expect(reply).to_contain_text("Your library has 1 song by 1 artist")
    assert "Road trip (2)" in say("what are my playlists?")
    assert "has 2 songs" in say("what's in road trip")
    assert "didn't play anything yesterday" in say("What did I listen to yesterday?")
    say("Something calm for studying")
    expect(reply.locator(".rows li")).to_have_count(5)
    assert "lo-fi" in reply.locator(".rows b").first.text_content()
    reply.get_by_role("button", name="Save as a playlist").click()
    assert saved(page)[0]["name"] == "Lo-fi beats" and len(saved(page)[0]["songs"]) == 12
    say("house of pain")  # an artist, not the style
    assert reply.locator(".rows b").first.text_content() == "So What"  # their own songs before guest spots
    say("songs like Miles Davis")
    assert "jazz-classics" in " ".join(reply.locator(".rows b").all_text_contents())
    assert "can't search by lyrics" in say("the song that goes la la la")
    assert '"Found" by Dee' in say("play found by dee")
    expect(now).to_have_text("Found")
    assert 'Added "Found" to "Road trip"' in say("add this to road trip")
    assert 'Liked "Found"' in say("I like this song")
    page.get_by_role("link", name="Library").click()
    page.get_by_role("link", name="Chat").click()
    expect(page.locator(".said.mine").first).to_be_visible()  # still there
    page.get_by_role("button", name="Clear chat").click()
    expect(page.locator(".said")).to_have_count(1)
    assert page.problems == []


def lyrics_of(page, **stored):
    page = page(finder=True, playlists=playlist("One", "Two"), **stored)
    page.route("**/api/youtube?*", lambda r: r.fulfill(json={"ids": ["usual-video"]}))
    page.evaluate("location.hash = '#playlist-5'")
    page.locator("#view-playlist").get_by_role("button", name="Play", exact=True).click()
    page.wait_for_function("() => self.videos?.at(-1) === 'usual-video'")
    page.locator("#player").get_by_role("button", name="Lyrics").click()
    return page


def at(page, seconds, line):
    page.evaluate("s => { self.clock = s; }", seconds)
    expect(page.locator(".words [aria-current=true]")).to_have_text(line)


def test_words_move_with_the_song(page):
    page = lyrics_of(page)
    box = page.get_by_label("Words of One")
    box.fill("[ar:Ann]\n[00:05.00]First line\n[00:10.50]<00:10.50>Second <00:11.00>line\n[00:20.00]Third line")
    page.get_by_role("button", name="Show the words").click()
    expect(page.locator(".words li")).to_have_count(3)
    at(page, 6, "First line"); at(page, 12, "Second line")
    # Pressing the line you hear lines the words up from there, and that is remembered.
    page.locator(".words").get_by_role("button", name="Third line").click()
    at(page, 12, "Third line"); at(page, 3, "Second line")
    for style in ("Karaoke", "Rise", "Wave", "Tilt"):
        page.get_by_role("radio", name=style).check()
        expect(page.locator(".words [aria-current=true]")).to_be_in_viewport()
    page.reload()
    page.evaluate("location.hash = '#lyrics'")
    expect(page.locator("#view-lyrics")).to_contain_text("Nothing is playing")
    assert page.evaluate("JSON.parse(localStorage.settings).lyricStyle") == "tilt"
    assert page.evaluate("JSON.parse(localStorage.words)['one\\nann'].shift.youtube") == pytest.approx(8.05, abs=.1)
    assert page.problems == []


def test_youtube_transcript(page):
    page = lyrics_of(page, words={"one\nann": {"text": "Old\nWords", "shift": {"youtube": 9}}})
    page.get_by_role("button", name="Change words").click()
    link = page.get_by_role("link", name="Open this video on YouTube")
    assert link.get_attribute("href") == "https://www.youtube.com/watch?v=usual-video"
    if os.getenv("SHOTS"): page.screenshot(path=os.getenv("SHOTS") + "/40-transcript.png", full_page=True)
    box = page.get_by_label("Words of One")
    box.fill("Transcript\nSearch in video\n0:00\n[Music]\n0:12\n12 seconds\n♪ First line ♪\n0:15\nsecond line\n1:02:03\nthe end\nEnglish (auto-generated)")
    page.get_by_role("button", name="Show the words").click()
    expect(page.locator(".words li")).to_have_text(["♪", "First line", "second line", "the end"])
    at(page, 3, "♪"); at(page, 13, "First line"); at(page, 16, "second line"); at(page, 3724, "the end")  # the old lining up is gone
    read = "t => import('/words.js').then((m) => { const r = m.readWords(t); return [r.lines.map((l) => l.text), r.times]; })"
    assert page.evaluate(read, "0:05 One two\n0:1010 secondsThree\n1:00 99 red balloons") == [["One two", "Three", "99 red balloons"], [5, 10, 60]]
    assert page.evaluate(read, "Wake at\n4:20 in the morning\nagain\nand again") == [["Wake at", "4:20 in the morning", "again", "and again"], None]
    assert page.problems == []


def test_words_follow_the_next_song_and_tapping_sets_the_time(page):
    page = lyrics_of(page, words={"one\nann": {"text": "[Verse]\nAlpha\n\nBeta\nGamma"}})
    expect(page.locator(".words li")).to_have_text(["Alpha", "Beta", "Gamma"])
    at(page, 180, "Gamma")
    page.get_by_role("button", name="Tap along").click()
    assert page.evaluate("self.clock") == 0
    for second in (4, 9, 15):
        page.evaluate("s => { self.clock = s; }", second)
        page.keyboard.press("Space")
    expect(page.get_by_role("button", name="Tap along")).to_be_visible()
    at(page, 8, "Alpha"); at(page, 9.5, "Beta"); at(page, 16, "Gamma")
    page.evaluate("fakeVideo.set(0)")  # the song ends
    expect(page.get_by_label("Words of Two")).to_be_visible()
    # Words being typed aren't lost when the song changes.
    page.get_by_label("Words of Two").fill("<img src=x onerror=alert(1)>")
    page.get_by_role("button", name="Previous song").click()
    expect(page.locator("#now b")).to_have_text("One")
    page.get_by_role("button", name="Show the words").click()
    expect(page.locator(".words li")).to_have_count(3)
    assert "two\nann" in page.evaluate("Object.keys(JSON.parse(localStorage.words))")
    page.get_by_role("button", name="Change words").click()
    page.get_by_role("button", name="Remove words").click()
    expect(page.get_by_label("Words of One")).to_have_value("")
    page.get_by_role("button", name="Undo").click()
    expect(page.locator(".words li")).to_have_count(3)
    assert page.problems == []


def test_lyric_video(page):
    page = lyrics_of(page)
    page.route("**/api/lyric-video?*", lambda r: r.fulfill(json={"ids": ["lyric-video"] if "title=One" in r.request.url else []}))
    page.get_by_role("button", name="Play a lyric video instead").click()
    page.wait_for_function("() => self.videos.at(-1) === 'lyric-video'")
    page.get_by_role("button", name="Back to the usual video").click()
    page.wait_for_function("() => self.videos.at(-1) === 'usual-video'")
    page.get_by_role("button", name="Next song").click()
    expect(page.get_by_label("Words of Two")).to_be_visible()
    page.get_by_role("button", name="Play a lyric video instead").click()
    expect(page.locator("#toast")).to_have_text('No lyric video of "Two" was found.')
    assert page.evaluate("self.videos.at(-1)") == "usual-video"
    assert page.problems == []


@pytest.mark.parametrize("phone", [False, True])
def test_tabs_stay_in_reach(page, phone):
    page = page(phone=phone, playlists=playlist(*[f"Song {i}" for i in range(40)]))
    page.evaluate("location.hash = '#playlist-5'")
    expect(page.locator(".tracklist li")).to_have_count(40)
    page.evaluate("scrollTo(0, 1500)")
    page.wait_for_function("() => scrollY > 1000")
    tab = page.get_by_role("link", name="Charts")
    box = tab.bounding_box()
    assert box["y"] >= 0 and box["y"] + box["height"] <= page.viewport_size["height"]
    tab.click(timeout=2000)  # nothing lies over it
    expect(page.locator("#view-charts")).to_be_visible()
    assert page.evaluate("scrollY") == 0
    assert page.problems == []


@pytest.mark.parametrize("how", ["Play", "Shuffle"])
def test_up_next_keeps_its_order(page, how):
    page = page(playlists=playlist(*[f"Song {i}" for i in range(30)]))
    page.evaluate("location.hash = '#playlist-5'")
    page.locator("#view-playlist").get_by_role("button", name=how, exact=True).click()
    queue, now, marked = page.locator("#rest .queue"), page.locator("#now b"), page.locator("#rest .playing b")
    order = queue.locator("b").all_text_contents()
    assert len(order) == 30 and (how == "Shuffle") == (order != [f"Song {i}" for i in range(30)])
    for i in (6, 2, 20):
        queue.locator(".open").nth(i).scroll_into_view_if_needed()
        y = queue.evaluate("(q) => q.scrollTop")
        queue.locator(".open").nth(i).evaluate("(b) => b.click()")  # like Safari, which gives a pressed button no focus
        expect(now).to_have_text(order[i])
        expect(marked).to_have_text(order[i])
        assert queue.locator("b").all_text_contents() == order
        assert abs(queue.evaluate("(q) => q.scrollTop") - y) < 2  # and it doesn't jump
    page.get_by_role("button", name="Next song").click()
    expect(now).to_have_text(order[21])
    page.wait_for_function("() => { const q = document.querySelector('.queue').getBoundingClientRect(), r = document.querySelector('.queue .playing').getBoundingClientRect(); return r.top >= q.top && r.bottom <= q.bottom; }")
    page.get_by_role("button", name=f"Remove {order[0]} from the queue", exact=True).click()
    expect(queue.locator("li")).to_have_count(29)
    expect(marked).to_have_text(order[21])
    page.get_by_role("button", name="Previous song").click()
    expect(now).to_have_text(order[20])
    assert page.problems == []


@pytest.mark.parametrize("phone", [True, False])
def test_the_logo_leads_home(page, phone):
    page = page(phone=phone, finder=True, playlists=playlist("One", "Two"))
    page.route("**/api/youtube?*", lambda r: r.fulfill(json={"ids": ["video-One"]}))
    page.evaluate("location.hash = '#playlist-5'")
    page.get_by_role("button", name="Play", exact=True).first.click()
    going = "self.fakeVideo?.state === 1 && self.videos.length === 1"
    expect(page.locator("#player")).to_contain_text("One"); page.wait_for_timeout(700)
    was = page.evaluate(going)
    hops = "document.querySelector('#name b').getAnimations().filter(a => a.playState === 'running').length"
    page.wait_for_timeout(1500); assert page.evaluate(hops) == 0
    for _ in range(2):  # again while it's still moving starts it over, and doesn't pile up
        page.locator("#name").click(); page.wait_for_timeout(150)
        assert page.evaluate(hops) == 1
    expect(page.locator("#view-listen")).to_be_visible(); assert page.evaluate("location.hash") == "#listen"
    expect(page.locator("#player")).to_contain_text("One"); assert was and page.evaluate(going)
    page.go_back(); expect(page.locator("#view-playlist")).to_be_visible()
