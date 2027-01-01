"""Listening together in real browsers, each with its own player. YouTube is a stand-in with a running clock."""
import json

import pytest

from .test_accounts import URL, inbox  # noqa: F401
from .test_accounts_browser import entry, profile, shot, world  # noqa: F401
from .test_browser import sync_api
from .test_playlists import song, sound

pytestmark = [pytest.mark.browser, pytest.mark.skipif(not URL, reason="no TEST_DATABASE_URL")]
expect = sync_api.expect
LATE = 0.5  # how long the stand-in takes to go on after a jump

VIDEO = """
self.YT = { Player: class {
  constructor(frame, { events }) { this.events = events; self.fake = this; this.id = new URL(frame.src).pathname.split("/").pop(); this.state = -1; this.base = 0; this.length = self.long ?? 120;
    setTimeout(() => { events.onReady(); this.go(0); }, 300);
    setInterval(() => { if (this.state === 1 && this.getCurrentTime() >= this.length) { this.base = this.length; this.set(0); } }, 50); }
  go(t) { this.set(3); clearTimeout(this.soon); this.soon = setTimeout(() => { this.base = t; this.from = performance.now(); this.set(1); }, 500); }
  set(s) { if (s !== 1 && this.state === 1) this.base = this.getCurrentTime(); this.state = s; if (s === 1) this.from = performance.now(); this.events.onStateChange({ data: s }); }
  loadVideoById(id) { this.id = id; this.go(0); }
  pauseVideo() { clearTimeout(this.soon); if (this.state === 1 || this.state === 3) this.set(2); } playVideo() { if (this.state !== 1) this.set(1); } getPlayerState() { return this.state; }
  getCurrentTime() { return this.state === 1 ? this.base + (performance.now() - this.from) / 1000 : this.base; } getDuration() { return this.length; } getVideoData() { return { video_id: this.id }; }
  seekTo(s) { self.jumps = (self.jumps ?? 0) + 1; if (this.state === 1) this.go(s); else this.base = s; }
} };
self.onYouTubeIframeAPIReady();
"""
ids = lambda url: {"One": "aaaaaaaaaaa", "Two": "bbbbbbbbbbb"}.get(url.split("title=")[1].split("&")[0], "ccccccccccc")


def part(route, body):
    """Like Apple's server, which lets a player start anywhere in the sound."""
    first = int((route.request.headers.get("range") or "bytes=0-")[6:].split("-")[0])
    route.fulfill(status=206, body=body[first:], content_type="audio/wav", headers={"Accept-Ranges": "bytes", "Content-Range": f"bytes {first}-{len(body) - 1}/{len(body)}"})


def ready(page, way, lookups, long=120):
    page.route("https://audio-ssl.itunes.apple.com/**", lambda r: part(r, sound(long if way == "preview" else 20)))
    page.route("https://www.youtube.com/iframe_api", lambda r: r.fulfill(body=VIDEO, content_type="text/javascript"))
    page.route("https://www.youtube-nocookie.com/**", lambda r: r.fulfill(body="<p>video", content_type="text/html"))
    page.route("**/api/config", lambda r: r.fulfill(json={**r.fetch().json(), "youtube": True}))
    page.route("**/api/youtube?*", lambda r: (lookups.append(r.request.url), r.fulfill(json={"ids": [ids(r.request.url)]})))
    page.add_init_script(f"self.long = {long}")
    page.evaluate("(w) => localStorage.setItem('settings', JSON.stringify({ playWith: w }))", way)
    page.reload()
    expect(page.locator("#profile, #account").first).to_be_visible()


SPOT = "import('/player.js').then(p => [p.current()?.title, p.isPlaying(), p.position().time, performance.timeOrigin + performance.now()])"


def spots(pages):
    """Title, playing and place, as if all were asked at the same moment."""
    got = [p.evaluate(SPOT) for p in pages]
    last = max(g[3] for g in got)
    return [(g[0], g[1], g[2] + (last - g[3]) / 1000 if g[1] else g[2]) for g in got]


def in_step(pages, title, playing=True, near=1, tries=40):
    for _ in range(tries):
        s = spots(pages)
        if all(x[0] == title and x[1] == playing for x in s) and max(x[2] for x in s) - min(x[2] for x in s) < near:
            return s[0][2]
        pages[0].wait_for_timeout(300)
    raise AssertionError(s)


@pytest.fixture
def three(world):  # noqa: F811
    def go(way, long=120):
        lookups, pages = [], []
        for who in ("ann", "bob", "eve"):
            page = world.device(who, playlists=[{"id": 1, "name": "Mix", "at": 1, "songs": [song("One"), song("Two"), song("Three")]}] if who == "ann" else [])
            ready(page, way, lookups, long)
            profile(page, who)
            pages.append(page)
        ann = pages[0]
        ann.evaluate("location.hash = '#playlist-1'")
        ann.locator("#view-playlist").get_by_role("button", name="Play", exact=True).click()
        in_step([ann], "One")
        ann.wait_for_timeout(1500)
        ann.get_by_role("button", name="Listen together").click()
        ann.get_by_role("button", name="Start with what's playing").click()
        expect(ann.locator("#view-together")).to_contain_text("Your session is on")
        code = ann.evaluate("sessionStorage.together")
        for p in pages[1:]:
            p.evaluate(f"location.hash = '#together-{code}'")
            expect(p.locator("#view-together")).to_contain_text("@ann's session")
            p.get_by_role("button", name="Join").click()
        return pages, lookups, code
    return go


def test_videos_in_step(three):
    (ann, bob, eve), lookups, _ = three("youtube")
    all3 = [ann, bob, eve]
    assert in_step(all3, "One") > 1.5
    expect(ann.locator(".faces li")).to_have_count(3)
    shot(ann, "together")
    eve.set_viewport_size({"width": 390, "height": 844}); shot(eve, "together-phone"); eve.set_viewport_size({"width": 1280, "height": 720})
    # Someone else pauses, goes on and skips.
    bob.locator("#now").get_by_role("button", name="Pause", exact=True).click()
    at = in_step(all3, "One", playing=False, near=0.3)
    ann.wait_for_timeout(1500)
    assert abs(in_step(all3, "One", playing=False, near=0.3) - at) < 0.3
    eve.locator("#now").get_by_role("button", name="Play", exact=True).click()
    in_step(all3, "One")
    eve.locator("#now").get_by_role("button", name="Next song").click()
    in_step(all3, "Two")
    assert len(lookups) == 2  # one search for everyone, not one each
    # In YouTube's own player too.
    ann.evaluate("fake.pauseVideo()")
    in_step(all3, "Two", playing=False, near=0.3)
    ann.evaluate("fake.playVideo()")
    in_step(all3, "Two")
    # Once in step, nobody keeps jumping.
    ann.wait_for_timeout(5000)
    before = [p.evaluate("self.jumps ?? 0") for p in all3]
    ann.wait_for_timeout(5000)
    assert [p.evaluate("self.jumps ?? 0") for p in all3] == before
    # Quiet on one device only, as for the microphone, and then back.
    bob.evaluate("import('/player.js').then(p => p.pause())")
    ann.wait_for_timeout(4000)
    in_step([ann, eve], "Two")
    assert spots([bob])[0][1] is False
    bob.locator("#now").get_by_role("button", name="Play", exact=True).click()
    in_step(all3, "Two")
    # Something else entirely, picked by someone who joined.
    bob.evaluate("s => dispatchEvent(new CustomEvent('playfrom', { detail: { song: s, list: [s] } }))", song("New"))
    in_step(all3, "New")
    # Ann leaves; the others go on.
    ann.get_by_role("button", name="Leave", exact=True).click()
    expect(eve.locator("#player")).to_contain_text("Together with @bob", timeout=10000)
    bob.locator("#now").get_by_role("button", name="Pause", exact=True).click()
    in_step([bob, eve], "New", playing=False, near=0.3)
    assert spots([ann])[0][1] is True
    assert [p.problems for p in all3] == [[], [], []]


def test_previews_move_on_together(three):
    pages, _, code = three("preview", long=14)
    in_step(pages, "One", near=0.35)
    in_step(pages, "Two", near=0.35, tries=80)  # each ends by itself, and the list moves on once
    ann, bob, eve = pages
    ann.evaluate("dispatchEvent(new CustomEvent('queuesong', { detail: %s }))" % json.dumps(song("Extra")))
    expect(bob.locator("#rest .queue li")).to_have_count(4, timeout=8000)
    expect(ann.locator("#rest .queue .playing")).to_contain_text("Two")
    in_step(pages, "Three", near=0.35, tries=80)
    # Back after a reload, with one press.
    bob.reload(); bob.evaluate("location.hash = '#together'")
    bob.get_by_role("button", name="Go back in").click()
    in_step(pages, "Extra", near=0.35, tries=80)
    for _ in range(60):
        if not any(s[1] for s in spots(pages)): break
        ann.wait_for_timeout(300)
    ann.wait_for_timeout(4000)
    assert [s[:2] for s in spots(pages)] == [("Extra", False)] * 3  # the list is over
    assert [p.problems for p in pages] == [[], [], []]


def test_invitations_and_links(world):  # noqa: F811
    ann, bob = world.device("ann"), world.device("bob", sign_in=False)
    ready(ann, "preview", []); profile(ann, "ann")
    ann.evaluate("location.hash = '#together'")
    expect(ann.locator("#view-together")).to_contain_text("Play a song, an album or a playlist first")
    ann.evaluate("s => dispatchEvent(new CustomEvent('playfrom', { detail: { song: s, list: [s] } }))", song("One"))
    ann.evaluate("location.hash = '#listen'"); ann.locator("#jointogether a").click()
    ann.get_by_role("button", name="Start with what's playing").click()
    expect(ann.locator("#view-together")).to_contain_text("Your session is on")
    code = ann.evaluate("sessionStorage.together")
    # Bob opens the link before having an account, and lands in the session's page after making one.
    from .test_accounts_browser import enter
    bob.evaluate(f"location.hash = '#together-{code}'")
    expect(bob.locator("#view-together")).to_contain_text("Sign in to listen together")
    bob.who("bob"); bob.evaluate("location.hash = '#settings'"); enter(bob)
    bob.get_by_label("Username", exact=True).fill("bob"); bob.get_by_role("button", name="Create my profile").click()
    expect(bob.locator("#view-together")).to_contain_text("@ann's session")
    bob.evaluate("location.hash = '#listen'")
    ann.get_by_label("Username of the person").fill("bob")
    ann.get_by_role("button", name="Invite bob").click()
    expect(ann.get_by_role("button", name="Invite bob")).to_have_text("Invited")
    bob.reload()
    expect(bob.locator("#toast")).to_contain_text("@ann asked you to listen together")
    bob.locator("#jointogether a").click()
    expect(bob.locator("#view-together")).to_contain_text("@ann is listening and asked you to join")
    shot(bob, "together-invited")
    assert ann.problems == [] and bob.problems == []
