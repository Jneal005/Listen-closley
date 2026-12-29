"""Rebuilds the saved clips in tests/clips. Run: python -m tests.make_clips"""
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, resample_poly, sosfilt

HERE = Path(__file__).parent
RATE = 16000


def save(name, x):
    sf.write(HERE / "clips" / name, x / np.abs(x).max() * 0.6, RATE, subtype="PCM_16")


def excerpt(song, start, seconds=10):
    x, rate = sf.read(HERE / "library" / f"{song}.ogg")
    return resample_poly(x[int(start * rate): int((start + seconds) * rate)], RATE, rate)


def through_a_room(x, snr_db, rng):
    """Small speaker, some echo, and crowd-like noise."""
    x = sosfilt(butter(2, [250, 6000], "band", fs=RATE, output="sos"), x)
    n = int(0.25 * RATE)
    echo = np.exp(-np.arange(n) / (0.05 * RATE)) * rng.standard_normal(n) * 0.05
    echo[0] = 1
    x = np.convolve(x, echo)[: len(x)]
    noise = sosfilt(butter(1, 1500, fs=RATE, output="sos"), rng.standard_normal(len(x)))
    return x + noise * np.sqrt(np.mean(x**2) / np.mean(noise**2) / 10 ** (snr_db / 10))


def hum(rng):
    """A made-up hummer: opening of Ode to Joy with wobble, breath and drift."""
    tune = [64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 64, 62, 62]
    beats = [1] * 12 + [1.5, 0.5, 2]
    parts, phase = [], 0.0
    for note, beat in zip(tune, beats):
        n = int(beat * 0.75 * RATE)
        t = np.arange(n) / RATE
        f = 440 * 2 ** ((note - 12 - 69 + rng.normal(0, 0.15) + 0.2 * np.sin(2 * np.pi * 5 * t)) / 12)
        ph = phase + np.cumsum(2 * np.pi * f / RATE)
        phase = ph[-1]
        env = np.minimum(1, np.minimum(t / 0.06, (t[-1] - t) / 0.08))
        parts.append(env * (np.sin(ph) + 0.35 * np.sin(2 * ph) + 0.12 * np.sin(3 * ph)))
    x = np.concatenate(parts)
    return x + 0.01 * rng.standard_normal(len(x))


if __name__ == "__main__":
    rng = np.random.default_rng(7)
    (HERE / "clips").mkdir(exist_ok=True)
    save("clean.wav", excerpt("hungarian-dance", 12.3))
    save("noisy.wav", through_a_room(excerpt("lets-go-fishin", 20.7), 5, rng))
    save("hummed.wav", hum(rng))
