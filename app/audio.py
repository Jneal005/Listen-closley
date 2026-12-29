"""Checks a clip held in memory. Nothing in this app writes a clip to disk."""
from __future__ import annotations

import io
import wave

import numpy as np

MIN_SECONDS = 3.0
MAX_SECONDS = 20.0
SILENCE_PEAK = 0.004  # about -48 dBFS


class BadClip(ValueError):
    pass


def read_wav(data: bytes) -> tuple[np.ndarray, int]:
    """Decode 16-bit PCM WAV bytes to mono floats between -1 and 1."""
    try:
        with wave.open(io.BytesIO(data)) as w:
            if w.getsampwidth() != 2:
                raise BadClip("The recording must be 16-bit WAV.")
            rate, channels = w.getframerate(), w.getnchannels()
            raw = w.readframes(w.getnframes())
    except (wave.Error, EOFError, RuntimeError) as exc:
        raise BadClip("The recording could not be read.") from exc
    if not 8000 <= rate <= 96000 or channels not in (1, 2):
        raise BadClip("The recording has an unsupported format.")
    raw = raw[: len(raw) - len(raw) % (2 * channels)]
    samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768
    if channels == 2:
        samples = samples.reshape(-1, 2).mean(axis=1)
    seconds = len(samples) / rate
    if seconds < MIN_SECONDS:
        raise BadClip("The recording is too short. Record for about 10 seconds.")
    if seconds > MAX_SECONDS:
        raise BadClip("The recording is too long. Record for about 10 seconds.")
    return samples, rate


def is_silent(samples: np.ndarray) -> bool:
    # The 99th percentile ignores the odd click in an otherwise silent clip.
    return float(np.percentile(np.abs(samples), 99)) < SILENCE_PEAK
