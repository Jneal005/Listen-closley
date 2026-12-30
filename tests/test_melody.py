import io
import wave

import numpy as np
import pytest

from app.recognizers.melody import confidence, readable, tune, tunes

from .conftest import send

RATE = 44100


def sing(artist, song, shift=0.0, speed=1.0, seconds=13, start=0):
    """A made-up singer following one tune in the collection, in another key and at another speed."""
    t = tunes()
    owner = t.names.index((artist, song))
    at = t.full_at[list(t.song).index(owner)] + 3
    notes = t.full[at + start : at + start + int(seconds * speed * 8) + 1].astype(float)
    assert notes.all()
    now = np.arange(int(seconds * RATE)) / RATE
    pitch = notes[(now * speed * 8).astype(int)] - 12 + shift + 0.3 * np.sin(2 * np.pi * 5 * now)
    phase = np.cumsum(2 * np.pi * 440 * 2 ** ((pitch - 69) / 12) / RATE)
    x = 0.3 * (np.sin(phase) + 0.4 * np.sin(2 * phase)) + 0.005 * np.random.default_rng(1).standard_normal(len(now))
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setparams((1, 2, RATE, 0, "NONE", ""))
        w.writeframes((x * 20000).astype("<i2").tobytes())
    return out.getvalue()


@pytest.mark.parametrize("shift,speed", [(0, 1), (3.4, 0.8), (-5, 1.25)])
def test_names_a_tune_in_any_key_and_speed(make, net, shift, speed):
    r = send(make(artwork_lookup=False), sing("the-beatles", "yesterday", shift, speed), "hum").json()
    assert r["source"] == "melody" and 3 <= len(r["candidates"]) <= 5
    scores = [c["score"] for c in r["candidates"]]
    assert (r["candidates"][0]["title"], r["candidates"][0]["artist"]) == ("Yesterday", "The Beatles")
    assert scores[0] >= 80 and scores == sorted(scores, reverse=True)
    assert net.sent == []  # nothing leaves the server


def test_apples_spelling_replaces_the_rough_name(make, net):
    net.replies["itunes.apple.com"] = {"results": [{"trackName": "When I'm Sixty-Four (Remastered 2009)", "artistName": "The Beatles",
                                                    "artworkUrl100": "https://i.example/x/100x100bb.jpg"}]}
    top = send(make(), sing("the-beatles", "when-im-sixty-four"), "hum").json()["candidates"][0]
    assert top["title"] == "When I'm Sixty-Four" and top["art_url"]


def test_noise_is_not_a_confident_match(make):
    noise = np.random.default_rng(3).standard_normal(13 * RATE) * 3000
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setparams((1, 2, RATE, 0, "NONE", ""))
        w.writeframes(noise.astype("<i2").tobytes())
    r = send(make(artwork_lookup=False), out.getvalue(), "hum").json()
    assert all(c["score"] < 40 for c in r["candidates"])


def test_acrcloud_goes_first_and_the_matcher_covers_for_it(make, net):
    acr = {"acr_host": "acr.example", "acr_key": "KEY", "acr_secret": "SECRET"}
    r = send(make(artwork_lookup=False, **acr), sing("the-beatles", "yesterday"), "hum").json()  # ACRCloud is offline here
    assert net.sent[0].url.host == "acr.example" and r["source"] == "melody"


def test_pitch_is_right():
    x = np.sin(2 * np.pi * 220 * np.arange(4 * RATE) / RATE)
    line = tune(x.astype(np.float32), RATE)
    assert len(line) >= 28 and np.allclose(line, 57, atol=0.05)


def test_names_and_scores():
    assert readable("im-not-in-love") == "I'm Not in Love"
    assert readable("svekets-prins-%28dignity%29") == "Svekets Prins (Dignity)"
    assert confidence(0.5, 0.9) > 0.9 > 0.2 > confidence(0.7, 0.71) and confidence(1.2, 1.6) <= 0.2
