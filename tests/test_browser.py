"""The whole path in a real browser: a saved clip plays into a pretend
microphone, and the page records, sends and shows the result."""
import json
import os
import socket
import threading
import time
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
import uvicorn

from app.config import Settings
from app.main import create_app

from .conftest import HERE, Net
from .test_services import hums

sync_api = pytest.importorskip("playwright.sync_api")
pytestmark = pytest.mark.browser


@pytest.fixture(scope="module")
def site(data_dir):
    net = Net()
    net.replies["acr.example"] = hums(0.88, 0.71, 0.64)
    net.replies["itunes.apple.com"] = {"results": []}
    net.replies["rss.marketingtools.apple.com"] = {"feed": {"results": [
        {"name": "Hey", "artistName": "Ann", "url": "https://music.apple.com/1"}] * 50}}
    app = create_app(
        Settings(data_dir=data_dir, listen_services="local", acr_host="acr.example", acr_key="k", acr_secret="s"),
        httpx.AsyncClient(transport=httpx.MockTransport(net.handle)))
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, port=port, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.05)
    yield SimpleNamespace(url=f"http://localhost:{port}", net=net)
    server.should_exit = True
    thread.join(5)


@pytest.fixture
def open_page(site):
    with sync_api.sync_playwright() as p:
        browsers = []

        def go(clip=None, allow=True, phone=True, dark=False, touch=False):
            args = ["--use-fake-device-for-media-stream"]
            if clip:
                args.append(f"--use-file-for-fake-audio-capture={HERE / 'clips' / clip}.wav")
            b = p.chromium.launch(args=args, executable_path=os.getenv("CHROME_PATH") or None)
            browsers.append(b)
            ctx = b.new_context(
                viewport={"width": 390, "height": 844} if phone else {"width": 1280, "height": 800},
                has_touch=touch, is_mobile=touch, color_scheme="dark" if dark else "light", permissions=["microphone"] if allow else [])
            page = ctx.new_page()
            page.problems = []
            page.on("pageerror", lambda e: page.problems.append(str(e)))
            page.on("console", lambda m: page.problems.append(m.text) if m.type == "error" else None)
            page.goto(site.url)
            sync_api.expect(page.locator("#name")).to_have_attribute("aria-label", "Listen")
            return page
        yield go
        for b in browsers:
            b.close()


def shot(page, name):
    if folder := os.getenv("SHOTS"):
        page.screenshot(path=f"{folder}/{name}.png")


def test_playing_song(open_page):
    page = open_page("noisy")
    shot(page, "1-ready")
    page.click("#listen-button")
    sync_api.expect(page.locator("#label")).to_have_text("5", timeout=15000)
    shot(page, "2-recording")
    title = page.locator("#view-song .about h2")
    sync_api.expect(title).to_have_text("Let's Go Fishin'", timeout=20000)
    shot(page, "3-result")
    saved = page.evaluate("localStorage.getItem('found-songs')")
    assert json.loads(saved)[0]["song"]["artist"] == "Karissa Hobbs"

    page.reload()  # the song page survives a reload
    sync_api.expect(title).to_have_text("Let's Go Fishin'")
    page.get_by_role("button", name="Favorite").click()

    page.get_by_role("link", name="Library").click()
    row = page.locator("#view-library .rows li")
    sync_api.expect(row).to_have_count(1)
    page.get_by_role("radio", name="Favorites").check()
    sync_api.expect(row).to_have_count(1)
    page.get_by_label("Search your songs").fill("zzz")
    sync_api.expect(row).to_have_count(0)
    page.get_by_label("Search your songs").fill("karissa")
    row.locator(".open").click()
    page.get_by_role("button", name="Delete from library").click()
    page.get_by_role("button", name="Back").click()
    sync_api.expect(page.locator("#view-library")).to_contain_text("No songs yet")
    page.get_by_role("button", name="Undo").click()
    assert len(json.loads(page.evaluate("localStorage.getItem('found-songs')"))) == 1
    assert page.problems == []


def test_humming(open_page):
    page = open_page("hummed", dark=True)
    page.get_by_role("radio", name="Humming").check()
    page.click("#listen-button")
    sync_api.expect(page.locator("#label")).to_have_text("6", timeout=15000)
    shot(page, "4-humming")
    sync_api.expect(page.locator(".guess li")).to_have_count(3, timeout=25000)
    assert page.locator(".score").all_text_contents() == ["88%", "71%", "64%"]
    sync_api.expect(page.locator("#latest li")).to_have_count(0)  # a guess is saved only once picked
    page.locator(".guess button").nth(1).click()
    sync_api.expect(page.locator("#view-song .about h2")).to_have_text("Song 1")
    page.get_by_role("button", name="Back").click()
    sync_api.expect(page.locator("#latest li")).to_have_count(1)
    assert page.problems == []


def test_no_match(open_page):
    page = open_page("hummed", phone=False)
    page.click("#listen-button")
    sync_api.expect(page.locator("#result h2")).to_have_text("No match", timeout=25000)
    assert "Move closer" in page.locator("#result").inner_text()
    shot(page, "5-no-match-desktop")


def test_microphone_blocked(open_page):
    page = open_page(allow=False)
    page.click("#listen-button")
    sync_api.expect(page.locator("#result")).to_contain_text("microphone is blocked", timeout=5000)
    shot(page, "6-blocked")


IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1"


@pytest.mark.parametrize("home", [True, False])
def test_microphone_on_an_iphone(open_page, home):
    page = open_page("clean")
    # An iPhone refuses the microphone while its sound is set up for music, and for a moment after.
    page.add_init_script("""Object.defineProperty(navigator, "userAgent", { value: "%s" }); Object.defineProperty(navigator, "standalone", { value: %s });
        self.types = []; self.tries = 0; self.refuse = 1; let type = "auto";
        Object.defineProperty(navigator, "audioSession", { value: { get type() { return type; }, set type(v) { type = v; types.push(v); } } });
        const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (c) => { tries++; if (type !== "play-and-record" || tries <= refuse) throw new DOMException("No AVAudioSessionCaptureDevice", "NotAllowedError"); return real(c); };""" % (IPHONE, str(home).lower()))
    page.reload()
    page.click("#listen-button")
    sync_api.expect(page.locator("#hint")).to_contain_text("Press again to cancel", timeout=5000)
    page.click("#listen-button")
    sync_api.expect(page.locator("#label")).to_have_text("Tap to listen")
    page.wait_for_function("() => types.join() === 'play-and-record,auto'")  # handed back for the music
    # Really blocked: the steps fit where Listen is open.
    page.evaluate("() => { self.refuse = 99; }")
    page.click("#listen-button")
    result = page.locator("#result")
    sync_api.expect(result).to_contain_text("The microphone is blocked")
    sync_api.expect(result).to_contain_text("Apps, Safari, Microphone")
    if home: sync_api.expect(result).not_to_contain_text("address")
    else: sync_api.expect(result).to_contain_text("address")
    page.wait_for_timeout(500)
    shot(page, f"90-mic-{home}")
    assert page.problems == []


def test_cancel_sends_nothing(open_page):
    page = open_page("clean")
    calls = []
    page.on("request", lambda r: calls.append(r.url) if "identify" in r.url else None)
    page.click("#listen-button")
    sync_api.expect(page.locator("#hint")).to_contain_text("Press again to cancel", timeout=5000)
    page.click("#listen-button")
    sync_api.expect(page.locator("#label")).to_have_text("Tap to listen")
    page.wait_for_timeout(500)
    assert calls == []


def test_passcode_is_asked_for_before_recording(open_page):
    page = open_page("noisy")
    page.route("**/api/config", lambda r: r.fulfill(json={"name": "Listen", "locked": True, "modes": {
        "listen": {"ready": True, "seconds": 10}, "hum": {"ready": False, "seconds": 13}}}))
    page.reload()
    page.wait_for_load_state("networkidle")
    page.click("#listen-button")
    page.get_by_label("Passcode").fill("abc 123")
    shot(page, "7-passcode")
    page.get_by_role("button", name="Save").click()
    sync_api.expect(page.locator("#result h2")).to_have_text("Passcode saved")
    with page.expect_request("**/api/identify*", timeout=20000) as sent:
        page.click("#listen-button")
    assert sent.value.headers["x-passcode"] == "abc%20123"
    assert page.problems == []


ROW = {"wrapperType": "track", "kind": "song", "trackName": "Hey", "artistName": "Ann", "artistId": 7, "collectionName": "Alb",
       "releaseDate": "2001-02-03", "trackViewUrl": "https://music.apple.com/1", "previewUrl": "https://audio-ssl.itunes.apple.com/p.m4a",
       "primaryGenreName": "Pop", "trackTimeMillis": 201400}


def test_getting_around(open_page, site):
    from .test_catalog import ARTIST, collection
    site.net.replies["itunes.apple.com"] = {"results": [ARTIST, collection(1, "First", "1999"), collection(2, "Last - Single", "2020"),
                                                        {**ROW, "collectionId": 1, "collectionName": "First"}, {**ROW, "trackName": "You", "collectionId": 1, "collectionName": "First"}]}
    page = open_page(phone=False)
    expect = sync_api.expect
    expect(page.locator("#popular li")).to_have_count(8)
    page.get_by_role("link", name="Charts", exact=True).click()
    row = page.locator("#view-charts .open").nth(14)
    expect(page.locator("#view-charts .rows li")).to_have_count(50)
    row.scroll_into_view_if_needed()
    row.click()
    expect(page.locator("#view-song dl")).to_contain_text("3:21")
    expect(page.locator("#view-song .shelf li")).to_have_count(1)

    page.get_by_role("button", name="Ann, see artist").click()
    expect(page.locator("#view-artist h2")).to_have_text("Ann")
    assert page.url.endswith("#artist-7")
    page.reload()  # artist pages have their own address
    page.locator("#view-artist .covers .open", has_text="First").click()
    expect(page.locator("#view-album h2")).to_have_text("First")
    expect(page.locator("#view-album .tracks li")).to_have_count(2)
    page.locator("#view-album .tracks .open").last.click()
    expect(page.locator("#view-song .about h2")).to_have_text("You")
    page.get_by_role("button", name="First").click()  # the album name on the song page
    expect(page.locator("#view-album h2")).to_have_text("First")

    page.get_by_role("link", name="Search").click()
    page.get_by_label("Song, artist, album or YouTube link").fill("ann")
    page.get_by_role("button", name="Search").click()
    expect(page.locator("#view-search .rows li")).to_have_count(2)
    page.get_by_role("radio", name="Albums").check()
    expect(page.locator("#view-search .covers li")).to_have_count(2)
    page.get_by_role("radio", name="Artists").check()
    page.locator("#view-search .open").click()
    expect(page.locator("#view-artist h2")).to_have_text("Ann")
    assert page.problems == []


def test_discover(open_page):
    """Suggestions follow likes, then plays; with neither, popular picks."""
    page = open_page()
    asked = []

    def song(title, artist, genre):
        links = {k: {"url": "https://x.example", "direct": False} for k in ("spotify", "youtube", "apple_music")}
        return {"title": title, "artist": artist, "genre": genre, "links": links, "preview_url": "https://audio-ssl.itunes.apple.com/p.m4a"}

    def charts(route):
        genre = parse_qs(urlparse(route.request.url).query).get("genre", ["all"])[0]
        asked.append(genre)
        route.fulfill(json={"songs": [song(f"{genre}-{i}", f"Artist {i}", "x") for i in range(20)]})

    def artist(route):
        name = parse_qs(urlparse(route.request.url).query)["name"][0]
        route.fulfill(json={"id": 7, "name": name, "genre": "Country", "songs": [song(f"{name} {i}", name, "Country") for i in range(9)],
                            "albums": [{"id": 1, "title": "Newest", "artist": name, "year": "2020", "date": "2020"}]})

    page.route("**/api/charts?*", charts)
    page.route("**/api/artist?*", artist)
    page.route("**/api/song?*", lambda r: r.fulfill(json={"song": None, "more": []}))
    page.route("https://audio-ssl.itunes.apple.com/*", lambda r: r.abort())
    expect = sync_api.expect
    view = page.locator("#view-discover")
    page.get_by_role("link", name="Discover").click()
    expect(view.get_by_role("heading", name="Popular right now")).to_be_visible()
    expect(view).not_to_contain_text("Because you")

    # Playing a preview is enough to change it.
    page.evaluate("s => history.pushState({song: s, inside: true}, '', '#song')", song("Ride", "Rae", "K-Pop"))
    page.evaluate("dispatchEvent(new PopStateEvent('popstate'))")
    page.get_by_role("button", name="Play preview").click()
    page.go_back()
    expect(view.get_by_role("heading", name="Because you listened to Rae")).to_be_visible()
    expect(view.get_by_role("button", name="Play K-Pop for you")).to_be_visible()
    expect(view.get_by_role("button", name="Play Rae mix")).to_be_visible()

    # A like counts for more, and songs already in the library aren't suggested.
    page.evaluate("s => localStorage.setItem('found-songs', JSON.stringify([{id: '1', at: 1, mode: 'saved', fav: true, times: 1, song: s}]))", song("Bo 0", "Bo", "Country"))
    page.reload()
    expect(view.locator(".shelf:not(.mixes) h2").first).to_have_text("Because you liked Bo")
    expect(view.get_by_role("heading", name="Picked for you")).to_be_visible()
    expect(view.get_by_role("heading", name="Latest from your artists")).to_be_visible()
    assert view.get_by_text("Bo 0", exact=True).count() == 0
    titles = view.locator(".rows b, .shelf:not(.mixes) b").all_inner_texts()
    assert len(titles) == len(set(titles))
    assert "6" in asked and "51" in asked

    page.get_by_role("link", name="Settings").click()
    page.get_by_role("button", name="Forget plays and searches").click()
    expect(page.get_by_role("button", name="Forget plays and searches")).to_have_count(0)


def test_light_and_dark(open_page):
    page = open_page()
    ground = lambda: page.evaluate("getComputedStyle(document.documentElement).backgroundColor")
    assert ground() == "rgb(233, 240, 234)"
    page.get_by_role("button", name="Switch to dark mode").click()
    assert ground() == "rgb(12, 27, 23)"
    page.reload()
    assert ground() == "rgb(12, 27, 23)"
    page.get_by_role("link", name="Settings").click()
    page.get_by_role("button", name="Switch to light mode").click()
    sync_api.expect(page.get_by_label("Appearance")).to_have_value("light")
    page.get_by_label("Open songs in").select_option("apple_music")
    assert ground() == "rgb(233, 240, 234)"


def test_uses_the_whole_laptop_screen(open_page):
    page = open_page(phone=False)
    for width, height in ((1280, 620), (1440, 780), (1920, 960)):
        page.set_viewport_size({"width": width, "height": height})
        box = page.locator("main").bounding_box()
        assert box["width"] > width * 0.9
        button = page.locator("#listen-button").bounding_box()
        assert button["y"] + button["height"] < height
        assert page.evaluate("document.documentElement.scrollWidth") <= width


def test_lost_connection_keeps_the_clip(open_page):
    page = open_page("noisy")
    page.route("**/api/identify*", lambda r: r.abort())
    page.click("#listen-button")
    again = page.get_by_role("button", name="Send again")
    again.wait_for(timeout=20000)
    page.unroute("**/api/identify*")
    again.click()
    sync_api.expect(page.locator("#view-song .about h2")).to_have_text("Let's Go Fishin'", timeout=5000)


def test_keep_trying(open_page):
    page = open_page("hummed")
    page.get_by_role("link", name="Settings").click()
    page.get_by_label("Keep trying").check()
    page.get_by_role("link", name="Listen", exact=True).click()
    calls = []
    page.route("**/api/identify*", lambda r: (calls.append(1), r.fulfill(json={"status": "no_match", "reason": "unknown", "mode": "listen", "candidates": []})))
    page.route("**/api/config", lambda r: r.fulfill(json={"name": "Listen", "modes": {"listen": {"ready": True, "seconds": 3}, "hum": {"ready": False, "seconds": 3}}}))
    page.reload()
    page.wait_for_load_state("networkidle")
    page.click("#listen-button")
    sync_api.expect(page.locator("#result h2")).to_have_text("No match", timeout=25000)
    assert len(calls) == 3


def test_humming_says_when_it_is_unsure(open_page):
    page = open_page("hummed")
    songs = [{"title": f"Guess {n}", "artist": "Someone", "score": s, "links": {}} for n, s in enumerate((12, 5, 4))]
    page.route("**/api/identify**", lambda r: r.fulfill(json={"status": "match", "mode": "hum", "source": "melody", "candidates": songs}))
    page.get_by_role("radio", name="Humming").check()
    page.click("#listen-button")
    sync_api.expect(page.locator("#result h2")).to_have_text("Not sure about this one", timeout=25000)
    sync_api.expect(page.locator(".guess li")).to_have_count(3)
    sync_api.expect(page.locator("#result").get_by_role("button", name="Try again")).to_be_visible()
    shot(page, "4b-unsure")
    assert page.problems == []


def test_update_button(open_page):
    page = open_page()
    version = ["one"]
    page.route("**/api/config", lambda r: r.fulfill(json={**r.fetch().json(), "version": version[0]}))
    page.goto(page.url.split("#")[0] + "#settings")
    page.reload()
    box = page.locator("#updates")
    box.get_by_role("button", name="Check for updates").click()
    sync_api.expect(page.locator("#toast")).to_have_text("You have the latest version.")
    page.evaluate("window.old = true; localStorage.setItem('kept', 'yes')")
    version[0] = "two"
    # Coming back after a while offers the new version, and changes nothing by itself.
    page.evaluate("const now = Date.now; Date.now = () => now() + 6 * 60000; dispatchEvent(new Event('visibilitychange'))")
    sync_api.expect(page.locator("#toast")).to_contain_text("A new version of Listen is ready.")
    sync_api.expect(box.get_by_role("button", name="Update now")).to_be_visible()
    assert page.evaluate("window.old") is True
    shot(page, "20-update")
    box.get_by_role("button", name="Update now").click()
    sync_api.expect(page.locator("#toast")).to_have_text("Listen is updated.", timeout=15000)
    assert page.evaluate("[window.old ?? null, localStorage.getItem('kept'), location.hash]") == [None, "yes", "#settings"]
    sync_api.expect(box.get_by_role("button", name="Check for updates")).to_be_visible()
    assert page.problems == []


IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1"
ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36"


def as_phone(page, agent):
    page.add_init_script(f"Object.defineProperty(navigator, 'userAgent', {{ get: () => {agent!r} }})")
    page.reload()


def test_add_to_home_screen_on_iphone(open_page):
    page = open_page()
    sync_api.expect(page.locator("#addhome")).to_be_hidden()  # not a phone
    as_phone(page, IPHONE)
    page.get_by_role("button", name="Add to home screen").click()
    steps = page.locator("#sheet .homesteps li")
    sync_api.expect(steps).to_have_count(4)
    sync_api.expect(steps.nth(2)).to_contain_text("Add to Home Screen")
    page.wait_for_timeout(400)
    shot(page, "22-home-steps")
    page.locator("#sheet").get_by_role("button", name="Close").click()
    page.wait_for_timeout(200)
    shot(page, "23-home-button")
    page.get_by_role("button", name="Hide this button").click()
    page.reload()
    sync_api.expect(page.locator("#listen-button")).to_be_visible()
    sync_api.expect(page.locator("#addhome")).to_be_hidden()
    page.evaluate("location.hash = '#settings'")
    page.locator("#view-settings").get_by_role("button", name="Add to home screen").click()
    sync_api.expect(steps).to_have_count(4)
    assert page.problems == []


def test_add_to_home_screen_on_android(open_page):
    page = open_page()
    as_phone(page, ANDROID)
    page.evaluate("""() => { const e = new Event("beforeinstallprompt", { cancelable: true });
      e.prompt = async () => { self.asked = true; }; e.userChoice = Promise.resolve({ outcome: "accepted" }); dispatchEvent(e); }""")
    page.get_by_role("button", name="Add to home screen").click()
    assert page.evaluate("self.asked") is True  # the browser's own question, no steps
    sync_api.expect(page.locator("#sheet")).to_be_hidden()
    page.evaluate("dispatchEvent(new Event('appinstalled'))")
    sync_api.expect(page.locator("#addhome")).to_be_hidden()
    assert page.problems == []


def test_sphere_stays_when_the_window_changes(open_page):
    # Phones resize the window whenever the address bar or keyboard comes and goes, or on turning.
    page = open_page()
    ball = """() => { const c = document.querySelector("#level"), { data } = c.getContext("2d").getImageData(0, 0, c.width, c.height);
        let n = 0; for (let i = 3; i < data.length; i += 4) n += data[i] > 8; return n / (data.length / 4); }"""
    for width, height in ((390, 750), (844, 390), (390, 844)):
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_timeout(400)
        assert page.evaluate(ball) > 0.2
    assert page.problems == []
