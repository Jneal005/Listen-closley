"""Bringing in a library: the files Spotify, Apple Music and iTunes give, in a real browser."""
import io
import json
import zipfile

import pytest

from .test_browser import open_page, site, sync_api  # noqa: F401
from .test_playlists import page, saved  # noqa: F401

pytestmark = pytest.mark.browser
expect = sync_api.expect


def pack(**files):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for name, body in files.items():
            z.writestr(name, body if isinstance(body, bytes) else json.dumps(body))
    return out.getvalue()


def track(title, artist="Ann"):
    return {"track": {"trackName": title, "artistName": artist, "albumName": "Alb", "trackUri": "spotify:track:4uLU6hMCjMI75M1A2tKUQC"}, "episode": None, "localTrack": None, "addedDate": "2024-01-02"}


SPOTIFY = pack(**{
    "Spotify Account Data/YourLibrary.json": {"tracks": [{"artist": "Ann", "album": "Alb", "track": "One", "uri": "spotify:track:4uLU6hMCjMI75M1A2tKUQC"}, {"artist": "Bob", "album": "B", "track": "Zwei Köln", "uri": "x"}], "albums": [], "shows": []},
    "Spotify Account Data/Playlist1.json": {"playlists": [
        {"name": "Road <b>trip</b>", "description": "Windows down", "items": [track("One"), track("Two"), {"track": None, "episode": {"episodeName": "Talk 1"}, "localTrack": None}, {"track": None, "episode": None, "localTrack": {"uri": "spotify:local:Me::My+Demo:120"}}]},
        {"name": "Gym", "items": [track("Three")]}, {"name": "Empty", "items": []}]},
    "Spotify Account Data/Userdata.json": {"email": "private"}, "Spotify Account Data/StreamingHistory0.json": [{"trackName": "No"}]})
TRACKS = [{"Content Type": "Song", "Track Identifier": 11, "Title": "One", "Artist": "Ann", "Album": "Alb", "Track Duration": 185000, "Date Added To Library": "2021-05-06T07:08:09Z", "Track Like Rating": "liked"},
          {"Content Type": "Song", "Track Identifier": 12, "Title": "Two", "Artist": "Ann"}, {"Content Type": "Song", "Track Identifier": 13, "Title": "Nobody's"}]
LISTS = [{"Container Type": "Playlist", "Title": "Calm", "Playlist Item Identifiers": [12, 11, 99]}, {"Container Type": "Folder", "Title": "Folder"}]
APPLE = pack(**{"Apple Media Services information Part 1/Apple_Media_Services.zip": pack(**{
    "Apple Music Activity/Apple Music Library Playlists.json.zip": pack(**{"Apple Music Library Playlists.json": LISTS}),
    "Apple Music Activity/Apple Music Library Tracks.json.zip": pack(**{"Apple Music Library Tracks.json": TRACKS}),
    "Apple Music Activity/Apple Music Play Activity.csv": b"Song Name,Artist Name\nNo,No\n"})})
ITUNES = b"""<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple Computer//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Major Version</key><integer>1</integer><key>Tracks</key><dict>
<key>1</key><dict><key>Track ID</key><integer>1</integer><key>Name</key><string>One &amp; Only</string><key>Artist</key><string>Ann</string><key>Total Time</key><integer>200000</integer><key>Loved</key><true/></dict>
<key>2</key><dict><key>Track ID</key><integer>2</integer><key>Name</key><string>Two</string><key>Artist</key><string>Ann</string></dict>
<key>3</key><dict><key>Track ID</key><integer>3</integer><key>Name</key><string>Talk</string><key>Artist</key><string>Pod</string><key>Podcast</key><true/></dict></dict>
<key>Playlists</key><array><dict><key>Name</key><string>Library</string><key>Master</key><true/><key>Playlist Items</key><array/></dict>
<dict><key>Name</key><string>Mine</string><key>Playlist Items</key><array><dict><key>Track ID</key><integer>2</integer></dict><dict><key>Track ID</key><integer>1</integer></dict></array></dict></array></dict></plist>"""


@pytest.fixture
def bring(page):  # noqa: F811
    def go(*files, **kw):
        p = page(**kw)
        p.route("**/api/song?*", lambda r: r.fulfill(json={"song": None, "more": []}))
        p.evaluate("location.hash = '#library'")
        p.get_by_role("button", name="Import from Spotify or Apple Music").click()
        expect(p.locator("#view-import .steps li")).to_have_count(7)
        if files:
            p.locator("#library-file").set_input_files([{"name": n, "mimeType": "", "buffer": b} for n, b in files])
        return p
    return go


library = lambda p: p.evaluate("JSON.parse(localStorage['found-songs'] ?? '[]').map(e => [e.song.title, e.song.artist, !!e.fav])")
names = lambda p: {x["name"]: [s["title"] for s in x["songs"]] for x in saved(p)}


def test_spotify(bring):
    p = bring(("my_spotify_data.zip", SPOTIFY))
    offer = p.locator(".offer")
    expect(offer.locator(".check b")).to_have_text(["Library songs", "Road <b>trip</b>", "Gym"])
    offer.locator("summary").click()
    expect(offer.locator(".leftout b")).to_have_text(["Talk 1", "Me, My Demo"])
    assert library(p) == []  # nothing yet
    offer.get_by_role("checkbox", name="Gym").uncheck()
    offer.get_by_role("button", name="Add 2 songs and 1 playlist").click()
    expect(p.locator("#view-import")).to_contain_text("2 songs added to your library.")
    assert library(p) == [["One", "Ann", True], ["Zwei Köln", "Bob", True]]
    assert names(p) == {"Road <b>trip</b>": ["One", "Two"]}
    # The same file again adds nothing twice.
    p.locator("#library-file").set_input_files({"name": "a.zip", "mimeType": "", "buffer": SPOTIFY})
    p.get_by_role("button", name="Add 2 songs and 2 playlists").click()
    expect(p.locator("#view-import")).to_contain_text("2 songs were already there.")
    assert names(p) == {"Road <b>trip</b>": ["One", "Two"], "Gym": ["Three"]} and len(library(p)) == 2
    p.get_by_role("button", name="Undo").click()
    assert "Gym" not in names(p)
    # Songs without a cover or links still play, open and stay out of the latest finds.
    p.evaluate("location.hash = '#library'")
    p.get_by_role("button", name="One Ann").click()
    expect(p.get_by_role("link", name="Open in Spotify")).to_have_attribute("href", "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC")
    expect(p.get_by_role("link", name="Search YouTube")).to_be_visible()
    p.evaluate("location.hash = '#listen'")
    expect(p.locator("#latest .shelf")).to_have_count(0)
    assert p.problems == []


def test_apple_music(bring):
    p = bring(("Apple Media Services information Part 1 of 2.zip", APPLE))
    p.locator(".offer summary").click()
    expect(p.locator(".leftout b")).to_have_text(["Nobody's", '1 of the 3 songs in "Calm"'])
    p.get_by_role("button", name="Add 2 songs and 1 playlist").click()
    expect(p.locator("#view-import")).to_contain_text("Your music is in")
    assert library(p) == [["Two", "Ann", False], ["One", "Ann", True]]  # the old one goes under its own date
    p.get_by_role("button", name="Open playlist").click()
    expect(p.locator(".tracklist .song b")).to_have_text(["Two", "One"])
    assert p.problems == []


def test_itunes_and_song_lists(bring):
    p = bring(("Library.xml", ITUNES))
    p.get_by_role("button", name="Add 2 songs and 1 playlist").click()
    assert library(p) == [["One & Only", "Ann", True], ["Two", "Ann", False]] and names(p) == {"Mine": ["Two", "One & Only"]}
    csv = '\ufeff"Track URI","Track Name","Artist Name(s)","Album Name","Track Duration (ms)"\r\n"spotify:track:4uLU6hMCjMI75M1A2tKUQC","Say ""Hi"", now","Ann;Bob","A","90000"\r\n'.encode()
    itunes = "Name\tArtist\tAlbum\tTime\rFive\tEve\tE\t95\r".encode("utf-16")
    p.locator("#library-file").set_input_files([{"name": "Late_night.csv", "mimeType": "", "buffer": csv}, {"name": "Morning.txt", "mimeType": "", "buffer": itunes}])
    p.get_by_role("button", name="Add 2 playlists").click()
    lists = {x["name"]: x["songs"][0] for x in saved(p)}
    assert (lists["Late night"]["title"], lists["Late night"]["artist"], lists["Late night"]["seconds"]) == ('Say "Hi", now', "Ann, Bob", 90)
    assert (lists["Morning"]["title"], lists["Morning"]["seconds"]) == ("Five", 95)
    assert p.problems == []


@pytest.mark.parametrize("name, body, says", [
    ("photo.zip", pack(**{"a.jpg": b"x"}), "no songs or playlists"), ("bad.json", b'{"playlists": [', "damaged"),
    ("cut.zip", SPOTIFY[:200], "isn't complete"), ("notes.txt", b"hello there", "no songs or playlists")])
def test_wrong_files_are_explained(bring, name, body, says):
    p = bring((name, body))
    expect(p.locator("#view-import")).to_contain_text(says)
    assert library(p) == [] and p.problems == []


def test_big_library_and_full_browser(bring):
    many = {"tracks": [{"artist": f"Artist {i % 900}", "album": "Some album name", "track": f"Song number {i}", "uri": "spotify:track:4uLU6hMCjMI75M1A2tKUQC"} for i in range(10050)]}
    p = bring(("YourLibrary.json", json.dumps(many).encode()))
    p.get_by_role("button", name="Add 10050 songs").click()
    expect(p.locator("#view-import")).to_contain_text("50 songs didn't fit")
    p.evaluate("location.hash = '#library'")
    expect(p.locator("#view-library .rows li")).to_have_count(200)
    took = p.evaluate("""() => { const t = performance.now(), i = document.getElementById('library-words'); i.value = 'number 9'; i.dispatchEvent(new Event('input')); return performance.now() - t; }""")
    assert took < 1500
    # Far more than a browser can keep: said plainly, and nothing changes.
    before = library(p)
    lots = {"playlists": [{"name": f"P{n}", "items": [track("x" * 250 + str(i)) for i in range(5000)]} for n in range(3)]}
    p.evaluate("location.hash = '#import'")
    p.locator("#library-file").set_input_files({"name": "Playlist1.json", "mimeType": "", "buffer": json.dumps(lots).encode()})
    p.get_by_role("button", name="Add 3 playlists").click()
    expect(p.locator("#toast")).to_contain_text("more than this browser can keep")
    assert saved(p) == [] and library(p) == before
    assert p.problems == []


def test_covers_fill_in(bring):
    p = bring(("YourLibrary.json", json.dumps({"tracks": [{"artist": "Ann", "album": "Alb", "track": "One", "uri": "x"}]}).encode()))
    asked = []
    def give(route):
        asked.append(route.request.url)
        route.fulfill(json={"song": {"title": "One", "artist": "Ann", "art_url": "/icon-180.png", "album_id": 7}, "more": []})
    p.route("**/api/song?*", give)
    p.get_by_role("button", name="Add 1 song").click()
    p.evaluate("location.hash = '#library'")
    expect(p.locator("#view-library .rows .art img")).to_have_count(1)
    p.wait_for_function("() => JSON.parse(localStorage['found-songs'])[0].song.album_id === 7")
    assert len(asked) == 1 and "brief=true" in asked[0]
    assert p.problems == []
