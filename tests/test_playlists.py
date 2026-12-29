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
} };
self.onYouTubeIframeAPIReady();
"""


@pytest.fixture
def page(open_page):  # noqa: F811
    def go(phone=False, seconds=20, finder=False, **stored):
        page = open_page(phone=phone)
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
    page.get_by_role("button", name="Pause").click()
    page.locator("#now").get_by_role("button", name="Play", exact=True).click()
    page.evaluate("fakeVideo.set(0)")
    expect(now).to_have_text("Two")
    page.wait_for_function("() => self.videos.at(-1) === 'video-two'")
    page.evaluate("fakeVideo.set(0)")
    expect(page.locator("#toast")).to_contain_text("No YouTube video was found")  # the preview plays instead, no link needed
    expect(page.locator("#stage form")).to_have_count(0)
    expect(page.locator("#now").get_by_role("button", name="Pause")).to_be_visible()
    count = len(asked)
    play.click()  # found videos are remembered
    page.wait_for_function("() => self.videos.length >= 5")
    assert len(asked) == count
    page.evaluate("location.hash = '#listen'")
    page.locator("#listen-button").click()  # the microphone shouldn't hear the app
    page.wait_for_function("() => fakeVideo.state === 2")
    assert page.problems == []


def test_paste_a_link_without_a_key(page):
    page = page(playlists=playlist("One"), settings={"playWith": "youtube"})
    page.evaluate("location.hash = '#playlist-5'")
    page.locator("#view-playlist").get_by_role("button", name="Play", exact=True).click()
    page.get_by_label("Paste the song's YouTube link").fill("https://youtu.be/abcdefghijk?si=1")
    page.get_by_role("button", name="Play it").click()
    page.wait_for_function("() => self.videos?.at(-1) === 'abcdefghijk'")
    assert page.problems == []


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
