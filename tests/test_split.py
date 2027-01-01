"""Splitting a song into vocals, drums, bass and instruments, with the real networks, in a browser."""
import io
import math
import random
import wave

import numpy as np
import pytest

from .test_accounts_browser import shot
from .test_browser import open_page, site, sync_api  # noqa: F401
from .test_files import add, until
from .test_playlists import page  # noqa: F401

pytestmark = pytest.mark.browser
expect = sync_api.expect


def band(seconds=14, rate=44100):
    """A low tone, a chord and a snare-like noise on every beat."""
    t = np.arange(seconds * rate) / rate
    bass = 0.25 * np.sign(np.sin(2 * math.pi * 55 * t)) * (t % 1 < 0.9)
    chord = sum(0.07 * np.sin(2 * math.pi * f * t) for f in (440, 554, 659))
    random.seed(1); noise = np.random.default_rng(1).normal(0, 0.35, len(t)) * np.exp(-(t % 0.5) * 30)
    left, right = bass + chord + noise, bass + 0.6 * chord + noise
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes((np.clip(np.stack([left, right], 1), -1, 1) * 32767).astype("<i2").tobytes())
    return out.getvalue()


def samples(path_or_bytes):
    with wave.open(path_or_bytes if isinstance(path_or_bytes, str) else io.BytesIO(path_or_bytes)) as w:
        return np.frombuffer(w.readframes(w.getnframes()), "<i2").reshape(-1, 2).astype(float) / 32768


def saved(page, name):
    with page.expect_download() as got:
        page.get_by_role("button", name=name, exact=True).click()
    return got.value.suggested_filename, samples(str(got.value.path()))


@pytest.mark.parametrize("phone", [False, True])
def test_splitting(page, phone):  # noqa: F811
    page = page(phone=phone)
    song, sent = band(), []
    page.on("request", lambda r: sent.append((r.method, r.url)) if not r.url.startswith(("blob:", "data:")) else None)
    page.evaluate("location.hash = '#library'"); page.get_by_role("radio", name="Files").check(); page.wait_for_timeout(500); shot(page, f"split-drop-{phone}")
    page.locator("#split-file").set_input_files({"name": "Ann - My song.wav", "mimeType": "audio/wav", "buffer": song})
    view = page.locator("#view-split")
    expect(view.get_by_role("progressbar")).to_be_visible(); page.wait_for_timeout(300); shot(page, f"splitting-{phone}")
    page.evaluate("location.hash = '#charts'")  # it goes on meanwhile
    page.locator("#toast a", has_text="Open").click(timeout=90000)
    expect(view.locator(".stems li")).to_have_count(4); page.wait_for_timeout(600); shot(page, f"split-{phone}")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    whole, parts = samples(song), {}
    for part in ("vocals", "drums", "bass", "instruments"):
        name, parts[part] = saved(page, f"Save {part}"); assert name == f"Ann - My song ({part}).wav"
    assert all(p.shape == whole.shape for p in parts.values())
    level = lambda x: 10 * math.log10((x ** 2).mean() + 1e-12)
    assert level(sum(parts.values()) - whole) < -70  # together they're the song again
    low = lambda x: (np.abs(np.fft.rfft(x[:, 0]))[: 100 * 14] ** 2).sum()
    assert low(parts["bass"]) > 4 * max(low(parts[p]) for p in ("vocals", "drums", "instruments")), {p: low(x) for p, x in parts.items()}
    # Playing, switching tracks off and saving that.
    view.get_by_role("button", name="Play", exact=True).click(); until(page, "document.querySelector('#view-split [aria-label=\"Place in the song\"]').value > 1")
    view.get_by_role("button", name="Without vocals").click(); expect(view.get_by_role("switch", name="Vocals")).to_have_attribute("aria-checked", "false")
    name, mix = saved(page, "Save what you hear"); assert name == "Ann - My song (without vocals).wav"
    assert level(mix - (whole - parts["vocals"])) < -70
    view.get_by_role("button", name="Pause", exact=True).click()
    view.get_by_role("button", name="Add it to my files").click(); expect(page.locator("#toast")).to_contain_text('Added "My song (without vocals)"', timeout=15000)
    # It's kept, and nothing but Listen's own parts was asked for.
    page.reload(); expect(view.locator(".stems li")).to_have_count(4)
    assert not [s for s in sent if s[0] != "GET" or "my" in s[1].lower()], sent
    view.get_by_role("button", name="Delete the four tracks").click(); expect(view.get_by_role("button", name="Split it")).to_be_visible()
    view.get_by_role("button", name="Split it").click(); view.get_by_role("button", name="Stop").click(); expect(view.get_by_role("button", name="Split it")).to_be_visible()
    assert page.problems == []


def test_when_it_cant(page):  # noqa: F811
    page = page(); page.route("**/split/1/*", lambda r: r.abort())
    add(page, {"name": "My song.wav", "mimeType": "audio/wav", "buffer": band(3)})
    page.get_by_role("button", name="More for My song").click(); page.get_by_role("button", name="Split into tracks").click()
    view = page.locator("#view-split"); view.get_by_role("button", name="Split it").click()
    expect(view.get_by_role("alert")).to_contain_text("couldn't be downloaded", timeout=15000)
    page.unroute("**/split/1/*"); view.get_by_role("button", name="Split it").click(); expect(view.locator(".stems li")).to_have_count(4, timeout=60000)
    view.get_by_role("button", name="Back").click(); expect(page.locator("#view-library .rows b")).to_have_text(["My song"])
