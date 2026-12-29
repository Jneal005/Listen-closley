"""The whole path in a real browser: a saved clip plays into a pretend
microphone, and the page records, sends and shows the result."""
import json
import os
import socket
import threading
import time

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
    yield f"http://localhost:{port}"
    server.should_exit = True
    thread.join(5)


@pytest.fixture
def open_page(site):
    with sync_api.sync_playwright() as p:
        browsers = []

        def go(clip=None, allow=True, phone=True, dark=False):
            args = ["--use-fake-device-for-media-stream"]
            if clip:
                args.append(f"--use-file-for-fake-audio-capture={HERE / 'clips' / clip}.wav")
            b = p.chromium.launch(args=args, executable_path=os.getenv("CHROME_PATH") or None)
            browsers.append(b)
            ctx = b.new_context(
                viewport={"width": 390, "height": 844} if phone else {"width": 1280, "height": 800},
                color_scheme="dark" if dark else "light", permissions=["microphone"] if allow else [])
            page = ctx.new_page()
            page.problems = []
            page.on("pageerror", lambda e: page.problems.append(str(e)))
            page.on("console", lambda m: page.problems.append(m.text) if m.type == "error" else None)
            page.goto(site)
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
    page.click("#listen")
    sync_api.expect(page.locator("#label")).to_have_text("5", timeout=15000)
    shot(page, "2-recording")
    sync_api.expect(page.locator("#result h2")).to_have_text("Let's Go Fishin'", timeout=20000)
    shot(page, "3-result")
    saved = page.evaluate("localStorage.getItem('found-songs')")
    assert json.loads(saved)[0]["song"]["artist"] == "Karissa Hobbs"

    page.reload()  # history is still there, then delete and undo
    row = page.locator("#history li")
    sync_api.expect(row).to_have_count(1)
    page.click("#history .open")
    sync_api.expect(page.locator("#result h2")).to_have_text("Let's Go Fishin'")
    page.get_by_role("button", name="Delete Let's Go Fishin'").click()
    sync_api.expect(row).to_have_count(0)
    page.get_by_role("button", name="Undo").click()
    sync_api.expect(row).to_have_count(1)
    page.click("#clear")
    sync_api.expect(row).to_have_count(0)
    assert page.problems == []


def test_humming(open_page):
    page = open_page("hummed", dark=True)
    page.get_by_role("radio", name="Humming").check()
    page.click("#listen")
    sync_api.expect(page.locator("#label")).to_have_text("6", timeout=15000)
    shot(page, "4-humming")
    sync_api.expect(page.locator(".guess li")).to_have_count(3, timeout=25000)
    assert page.locator(".score").all_text_contents() == ["88%", "71%", "64%"]
    sync_api.expect(page.locator("#history li")).to_have_count(0)  # a guess is saved only once picked
    page.locator(".guess button").nth(1).click()
    sync_api.expect(page.locator("#result h2")).to_have_text("Song 1")
    sync_api.expect(page.locator("#history li")).to_have_count(1)
    assert page.problems == []


def test_no_match(open_page):
    page = open_page("hummed", phone=False)
    page.click("#listen")
    sync_api.expect(page.locator("#result h2")).to_have_text("No match", timeout=25000)
    assert "Move closer" in page.locator("#result").inner_text()
    shot(page, "5-no-match-desktop")


def test_microphone_blocked(open_page):
    page = open_page(allow=False)
    page.click("#listen")
    sync_api.expect(page.locator("#result")).to_contain_text("microphone is blocked", timeout=5000)
    shot(page, "6-blocked")


def test_cancel_sends_nothing(open_page):
    page = open_page("clean")
    calls = []
    page.on("request", lambda r: calls.append(r.url) if "identify" in r.url else None)
    page.click("#listen")
    sync_api.expect(page.locator("#hint")).to_contain_text("Press again to cancel", timeout=5000)
    page.click("#listen")
    sync_api.expect(page.locator("#label")).to_have_text("Tap to listen")
    page.wait_for_timeout(500)
    assert calls == []


def test_passcode_is_asked_for_before_recording(open_page):
    page = open_page("noisy")
    page.route("**/api/config", lambda r: r.fulfill(json={"name": "Listen", "locked": True, "modes": {
        "listen": {"ready": True, "seconds": 10}, "hum": {"ready": False, "seconds": 13}}}))
    page.reload()
    page.wait_for_load_state("networkidle")
    page.click("#listen")
    page.get_by_label("Passcode").fill("abc 123")
    shot(page, "7-passcode")
    page.get_by_role("button", name="Save").click()
    sync_api.expect(page.locator("#result h2")).to_have_text("Passcode saved")
    with page.expect_request("**/api/identify*", timeout=20000) as sent:
        page.click("#listen")
    assert sent.value.headers["x-passcode"] == "abc%20123"
    assert page.problems == []
