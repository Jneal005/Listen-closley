"""A person's own video and music files: kept in the browser, never sent anywhere."""
from pathlib import Path

import pytest

from .test_accounts_browser import shot
from .test_browser import open_page, site, sync_api  # noqa: F401
from .test_playlists import page, song, sound  # noqa: F401

pytestmark = pytest.mark.browser
expect = sync_api.expect
CLIP = {"name": "Ann - Secret trip.webm", "mimeType": "video/webm", "buffer": (Path(__file__).parent / "clip.webm").read_bytes()}
TUNE = {"name": "my_tune.wav", "mimeType": "audio/wav", "buffer": sound(20)}
BROKEN = {"name": "old.avi", "mimeType": "video/avi", "buffer": b"RIFF nothing"}


def until(page, what):
    for _ in range(50):
        if page.evaluate(what): return
        page.wait_for_timeout(100)
    raise AssertionError(what)


def add(page, *files):
    page.evaluate("location.hash = '#library'")
    page.locator("#view-library .parthead input[type=file]").set_input_files(list(files))


@pytest.mark.parametrize("phone", [True, False])
def test_own_files(page, phone):  # noqa: F811
    page = page(phone=phone)
    sent = []
    page.on("request", lambda r: sent.append(r.url + (r.post_data or "")) if not r.url.startswith(("blob:", "data:")) else None)
    add(page, CLIP, TUNE, BROKEN)
    view = page.locator("#view-library")
    expect(page.locator("#toast")).to_contain_text("Added 2 files. This browser can't play \"old.avi\"", timeout=15000)
    expect(view.locator(".rows b")).to_have_text(["my tune", "Secret trip"])
    expect(view.locator(".rows li").last).to_contain_text("Ann, video, 0:03")
    assert view.locator(".rows li").last.locator("img").get_attribute("src").startswith("data:image/jpeg")
    page.wait_for_timeout(600); shot(page, f"files-{phone}")
    add(page, TUNE); expect(page.locator("#toast")).to_contain_text("here already")
    # It's still there after the page loads again. The video plays in the player, then the next one starts.
    page.reload(); page.get_by_role("radio", name="Files").check()
    view.get_by_role("button", name="More for my tune").click(); page.get_by_role("button", name="Change the name").click()
    page.get_by_label("Title").fill("Zebra"); page.get_by_role("button", name="Save", exact=True).click()
    expect(view.locator(".rows b").first).to_have_text("Zebra")
    view.get_by_role("button", name="Play Secret trip by Ann").click()
    clip = page.locator("#stage video")
    until(page, "document.querySelector('#stage video')?.currentTime > 0.3")
    clip.evaluate("v => { v.playbackRate = 0.25; }")  # the clip is only 3 seconds long
    box = clip.bounding_box(); assert box["width"] >= 200 and box["height"] >= 200
    shot(page, f"file-playing-{phone}")
    page.locator("#now").get_by_role("button", name="Pause", exact=True).click(); assert clip.evaluate("v => v.paused")
    page.locator("#now").get_by_role("button", name="Play", exact=True).click(); until(page, "!document.querySelector('#stage video').paused"); clip.evaluate("v => { v.currentTime = 0; v.playbackRate = 1; }")
    view.get_by_role("button", name="Add Zebra to the queue").click()
    expect(clip).to_have_count(0, timeout=8000)
    expect(page.locator("#now")).to_contain_text("Zebra")
    expect(page.locator("body")).to_have_attribute("data-sound", "on")
    if phone: page.get_by_role("button", name="Up next").click()
    expect(page.locator("#seek")).to_be_visible(); shot(page, f"file-music-{phone}")
    # A normal song afterwards is played the normal way.
    page.evaluate("s => dispatchEvent(new CustomEvent('playfrom', { detail: { song: s, list: [s] } }))", song("One"))
    expect(page.locator("#now .keep")).to_have_count(1)
    if phone: page.get_by_role("button", name="Up next").click()
    view.get_by_role("button", name="More for Secret trip").click(); page.get_by_role("button", name="Remove from Listen").click(); page.get_by_role("button", name="Remove", exact=True).click()
    expect(view.locator(".rows b")).to_have_text(["Zebra"])
    # No name, in a request or in what an account would save.
    kept = page.evaluate("JSON.stringify(localStorage)").lower()
    for word in ("secret", "my tune", "my_tune", "zebra"):
        assert word not in kept and not any(word in s.lower() for s in sent), word
    assert page.problems == []


HIDE = """on => { Object.defineProperty(document, 'hidden', { value: on, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }"""


def test_leaving_the_app(page):  # noqa: F811
    """Another app is opened on a phone: a video goes on as sound, and as video again afterwards."""
    page = page(phone=True, touch=True)
    add(page, CLIP, TUNE)
    view = page.locator("#view-library")
    expect(view.locator(".rows b")).to_have_count(2, timeout=15000)
    view.get_by_role("button", name="Play Secret trip by Ann").click()
    clip, lit = page.locator("#stage video"), page.locator("body")
    until(page, "document.querySelector('#stage video')?.currentTime > 0.2")
    page.evaluate(HIDE, True)
    expect(clip).to_have_count(0); expect(lit).to_have_attribute("data-sound", "on")
    page.evaluate(HIDE, False)
    expect(clip).to_have_count(1); expect(lit).to_have_attribute("data-sound", "on")
    assert clip.evaluate("v => v.currentTime") > 0.1
    page.get_by_role("button", name="Up next").click()
    expect(page.get_by_role("button", name="Small window")).to_be_visible()
    page.get_by_role("button", name="Sound only").click(); expect(clip).to_have_count(0); expect(page.locator("#seek")).to_be_visible()
    # Chosen by the person, so it stays that way when they come back. The next one starts in the background.
    page.evaluate("s => dispatchEvent(new CustomEvent('queuesong', { detail: s }))", song("One"))
    page.evaluate(HIDE, True)
    expect(page.locator("#now")).to_contain_text("One", timeout=8000); expect(lit).to_have_attribute("data-sound", "on")
    page.evaluate(HIDE, False); expect(clip).to_have_count(0)
    page.locator("#rest .queue .open", has_text="Secret trip").click(); expect(page.get_by_role("button", name="Show the video")).to_be_visible()
    page.get_by_role("button", name="Show the video").click(); expect(clip).to_have_count(1)
    shot(page, "file-buttons")
    assert page.problems == []


def test_youtube_waits(page):  # noqa: F811
    page = page(phone=True, touch=True, finder=True, settings={"playWith": "youtube"})
    page.route("**/api/youtube?**", lambda r: r.fulfill(json={"ids": ["aaaaaaaaaaa"]}))
    page.evaluate("s => dispatchEvent(new CustomEvent('playfrom', { detail: { song: s, list: [s] } }))", song("One"))
    lit = page.locator("body"); expect(lit).to_have_attribute("data-sound", "on")
    page.evaluate("document.body.dataset.x = 1; fakeVideo.pauseVideo()"); page.evaluate(HIDE, True)  # the phone pauses it
    expect(lit).to_have_attribute("data-sound", "off")
    page.evaluate(HIDE, False); expect(lit).to_have_attribute("data-sound", "on")
    page.get_by_role("button", name="Up next").click(); link = page.get_by_role("link", name="Open in YouTube"); page.evaluate("self.clock = 42"); page.wait_for_timeout(300); shot(page, "in-youtube")
    page.context.route("https://www.youtube.com/watch**", lambda r: r.fulfill(body="yt"))
    with page.expect_popup() as other: link.click()
    assert other.value.url == "https://www.youtube.com/watch?v=aaaaaaaaaaa&t=42s"; other.value.close()
    expect(lit).to_have_attribute("data-sound", "off"); page.evaluate("fakeVideo.playVideo()")
    page.evaluate("fakeVideo.pauseVideo()"); page.wait_for_timeout(500)  # paused by the person a while before leaving
    page.evaluate(HIDE, True); page.evaluate(HIDE, False); page.wait_for_timeout(300)
    expect(lit).to_have_attribute("data-sound", "off")
    assert page.problems == []
