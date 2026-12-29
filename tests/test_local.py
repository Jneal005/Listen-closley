"""The offline matcher against real recordings."""
import io

import numpy as np
import soundfile as sf

from .conftest import send
from .make_clips import excerpt


def test_clean_clip(make, data_dir, clip):
    r = send(make(data_dir=data_dir, listen_services="local"), clip("clean")).json()
    assert r["status"] == "match" and r["source"] == "local"
    assert r["candidates"][0]["title"] == "Hungarian Dance No. 5"
    assert r["candidates"][0]["artist"] == "US Army Strings"


def test_noisy_clip(make, data_dir, clip):
    r = send(make(data_dir=data_dir, listen_services="local"), clip("noisy")).json()
    assert r["candidates"][0]["title"] == "Let's Go Fishin'"


def test_unknown_music_is_not_guessed(make, data_dir, clip):
    r = send(make(data_dir=data_dir, listen_services="local"), clip("hummed")).json()
    assert r["status"] == "no_match" and r["reason"] == "unknown"


def test_other_songs_match_too(make, data_dir):
    client = make(data_dir=data_dir, listen_services="local")
    for song, title in (("vibe-ace", "Vibe Ace"), ("sugar-plum", "Dance of the Sugar Plum Fairy")):
        buf = io.BytesIO()
        sf.write(buf, excerpt(song, 31.4) * 0.5, 16000, format="WAV", subtype="PCM_16")
        assert send(client, buf.getvalue()).json()["candidates"][0]["title"] == title


def test_silence(make, data_dir):
    buf = io.BytesIO()
    sf.write(buf, np.zeros(160000), 16000, format="WAV", subtype="PCM_16")
    r = send(make(data_dir=data_dir), buf.getvalue()).json()
    assert r == {"status": "no_match", "reason": "silent", "mode": "listen", "candidates": []}
