"""Names a hummed, sung or whistled tune without any outside service.

The clip becomes a pitch line, eight steps a second. That line is slid along every
tune in melodies.npz, in all twelve keys and at anything from about half to double speed.
A quick pass at half detail picks the closest sections; a careful pass ranks them.
Credits and licence for the tunes: app/melodies-LICENSE.md.
"""
from __future__ import annotations

import asyncio
import re
from functools import lru_cache
from pathlib import Path
from urllib.parse import unquote

import numpy as np

from ..audio import read_wav
from .base import Candidate, Mode

DATA = Path(__file__).resolve().parent.parent / "melodies.npz"
RATE = 8  # pitch steps per second
GAP = 3  # silent steps between sections, so no match runs across two
LOOP = 100  # sections usually repeat, so each is followed by its own start
SHORTLIST = 300
MIN_STEPS = 24  # three seconds of actual tune


# ---- the clip ----

def track(samples: np.ndarray, rate: int) -> tuple[np.ndarray, np.ndarray, float]:
    """Pitch in semitones per frame (YIN), whether the frame is sung, and seconds per frame."""
    q = max(1, rate // 11025)
    x = samples[: len(samples) // q * q].reshape(-1, q).mean(axis=1)
    rate = rate / q
    window, longest, hop = int(0.064 * rate), int(rate / 70) + 2, int(0.016 * rate)
    count = (len(x) - window - longest) // hop
    if count < 8:
        return np.zeros(0), np.zeros(0, bool), hop / rate
    frames = np.lib.stride_tricks.sliding_window_view(x, window + longest)[::hop][:count].astype(np.float64)
    size = 1 << int(np.ceil(np.log2(2 * window + longest)))
    match = np.fft.irfft(np.fft.rfft(frames, size) * np.fft.rfft(frames[:, :window], size).conj(), size)[:, :longest]
    total = np.cumsum(np.pad(frames**2, ((0, 0), (1, 0))), axis=1)
    energy = total[:, window : window + longest] - total[:, :longest]
    diff = np.maximum(energy[:, :1] + energy - 2 * match, 0)
    norm = np.ones_like(diff)
    norm[:, 1:] = diff[:, 1:] * np.arange(1, longest) / np.maximum(np.cumsum(diff[:, 1:], axis=1), 1e-12)
    norm[:, : int(rate / 1000)] = 1
    inner = norm[:, 1:-1]
    dips = (inner <= norm[:, :-2]) & (inner <= norm[:, 2:]) & (inner < 0.15)
    lag = np.where(dips.any(axis=1), dips.argmax(axis=1), inner.argmin(axis=1)) + 1
    i = np.arange(count)
    a, b, c = norm[i, lag - 1], norm[i, lag], norm[i, lag + 1]
    bend = a - 2 * b + c
    shift = np.clip(0.5 * (a - c) / np.where(np.abs(bend) < 1e-9, 1e-9, bend), -1, 1)
    loud = energy[:, 0] > np.percentile(energy[:, 0], 95) * 0.003
    return 69 + 12 * np.log2(rate / (lag + shift) / 440), (b < 0.3) & loud, hop / rate


def tune(samples: np.ndarray, rate: int) -> np.ndarray:
    """The pitch line, tuned to whole semitones. Short breaths are held over, long ones left out."""
    pitch, sung, hop = track(samples, rate)
    line: list[float] = []
    if len(pitch):
        around = np.lib.stride_tricks.sliding_window_view(np.pad(np.where(sung, pitch, np.nan), 3, constant_values=np.nan), 7)
        steady = sung & ((~np.isnan(around)).sum(axis=1) >= 4)
        smooth = np.full(len(pitch), np.nan)
        smooth[steady] = np.nanmedian(around[steady], axis=1)
        held, waiting = None, 0
        for step in range(int(len(pitch) * hop * RATE)):
            here = slice(int(step / RATE / hop), int((step + 1) / RATE / hop))
            values = smooth[here][steady[here]]
            if len(values) >= 2:
                held, waiting = float(np.median(values)), 0
                line.append(held)
            elif held is not None:
                waiting += 1
                if waiting <= RATE // 2:
                    line.append(held)
        if waiting:
            line = line[: len(line) - min(waiting, RATE // 2)]
    out = np.array(line)
    return out - np.angle(np.exp(2j * np.pi * out).sum()) / (2 * np.pi) if len(out) else out


# ---- the collection ----

SMALL = {"a", "an", "and", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"}
SHORT = {"im": "I'm", "ive": "I've", "id": "I'd", "dont": "Don't", "cant": "Can't", "wont": "Won't", "youre": "You're", "youve": "You've",
         "thats": "That's", "aint": "Ain't", "didnt": "Didn't", "isnt": "Isn't", "wasnt": "Wasn't", "doesnt": "Doesn't", "couldnt": "Couldn't",
         "wouldnt": "Wouldn't", "shouldnt": "Shouldn't", "theyre": "They're", "weve": "We've", "whats": "What's", "theres": "There's",
         "hes": "He's", "shes": "She's", "thatll": "That'll", "youll": "You'll"}


def readable(slug: str) -> str:
    """'im-not-in-love' becomes "I'm Not in Love"."""
    words = unquote(slug).replace("-", " ").split()
    return " ".join(SHORT.get(w) or (w if i and w in SMALL else re.sub(r"[a-z]", lambda m: m[0].upper(), w, count=1))
                    for i, w in enumerate(words))


class Tunes:
    def __init__(self, path: Path):
        with np.load(path) as z:
            pitch, lengths, self.song, names = z["pitch"], z["lengths"].astype(int), z["song"].astype(int), z["names"].tobytes().decode()
        self.names = [tuple(line.split("\t")) for line in names.split("\n")]
        ends = np.cumsum(lengths)
        looped = [np.concatenate([p, p[:LOOP]]) for p in (pitch[e - n : e] for e, n in zip(ends, lengths))]
        self.full, self.full_at = self._join(looped)
        self.half, self.half_at = self._join([p[1::2] for p in looped])
        self.half = np.where(self.half == 0, 12, self.half % 12).astype(np.uint8)  # 12 marks the gap between sections

    @staticmethod
    def _join(parts: list[np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
        gap = np.zeros(GAP, np.uint8)
        starts = np.cumsum([0] + [len(p) + GAP for p in parts[:-1]])
        return np.concatenate([x for p in parts for x in (gap, p)]), starts

    def quick(self, line: np.ndarray, block: int = 32768) -> tuple[np.ndarray, np.ndarray]:
        """Distance of every section, ignoring octaves, and the key it fits best in. Costs are eighths of a semitone, at most three semitones a step."""
        keys = np.round(line * 2).astype(int) % 24
        off = (np.arange(24)[:, None] / 2 - np.arange(12)) % 12
        cost = np.full((24, 13), 5000, np.int16)
        cost[:, :12] = np.minimum(np.round(np.minimum(off, 12 - off) * 8), 24)
        size = len(self.half)
        best, best_key = np.full(size, 32000, np.int16), np.zeros(size, np.uint8)
        carry = np.full((12, len(line), 2), 20000, np.int16)  # the last two columns of the block before
        carry[:, 0] = 0
        room, low, other = np.empty(block + 2, np.int16), np.empty(block, np.int16), np.empty(block, np.int16)
        for start in range(0, size, block):  # blocks fit in the processor's cache, which is several times quicker
            here = cost[:, self.half[start : start + block]]
            n = here.shape[1]
            row, m, o = room[: n + 2], low[:n], other[:n]
            for key in range(12):
                row[:] = 0
                for i, k in enumerate(keys):
                    row[:2] = carry[key, i]
                    carry[key, i] = row[n : n + 2]
                    np.add(row[:n], 4, out=o)  # sung faster than the record
                    np.minimum(o, row[1 : n + 1], out=m)  # same speed
                    np.add(row[2:], 8, out=o)  # slower
                    np.minimum(m, o, out=m)
                    np.add(m, here[(k - 2 * key) % 24], out=m)
                    np.minimum(m, 20000, out=row[2:])
                better = row[2:] < best[start : start + n]
                best[start : start + n][better] = row[2:][better]
                best_key[start : start + n][better] = key
        closest = np.minimum.reduceat(best, self.half_at)
        sizes = np.diff(np.append(self.half_at, size))
        at = np.flatnonzero(best == np.repeat(closest, sizes))
        first = np.unique(np.repeat(np.arange(len(sizes)), sizes)[at], return_index=True)[1]
        return closest, best_key[at[first]]

    def careful(self, line: np.ndarray, sections: np.ndarray, keys: np.ndarray) -> np.ndarray:
        """Average semitones off per step for a few sections, each in its own key.
        People often jump an octave partway, so that costs half a semitone a step, not a whole miss."""
        ends = np.append(self.full_at[1:], len(self.full))
        parts = [self.full[self.full_at[s] : ends[s]] for s in sections]
        sizes = [len(p) for p in parts]
        starts = np.cumsum([0] + sizes[:-1])
        pitch = np.concatenate(parts).astype(np.float32)
        gap = pitch == 0
        higher = np.array([np.median(p[GAP:]) for p in parts]) - np.median(line)  # how far the tune lies above the singer
        nearest = 12 * np.round((higher + keys) / 12) - keys
        other = nearest + np.where(higher > nearest, 12, -12)
        best = np.full(len(parts), 1e3)
        for shift in (nearest, other):
            want = pitch - np.repeat(shift, sizes).astype(np.float32)
            row = np.zeros(len(pitch) + 2, np.float32)
            for value in line.astype(np.float32):
                off = np.abs(value - want)
                cost = np.minimum(np.minimum(off, np.abs(off - 12) + 0.5), 3)
                cost[gap] = 600
                row[2:] = np.minimum(np.minimum(np.minimum(row[1:-1], row[:-2] + 0.5), row[2:] + 1) + cost, 2500)
            best = np.minimum(best, np.minimum.reduceat(row[2:], starts))
        return best / len(line)

    def search(self, line: np.ndarray, top: int = 5) -> list[tuple[str, str, int]]:
        """(title, artist, confidence), best first."""
        half = line[: len(line) // 2 * 2].reshape(-1, 2).mean(axis=1)
        rough, keys = self.quick(half)
        sections = np.argsort(rough, kind="stable")[:SHORTLIST]
        off = self.careful(line, sections, keys[sections].astype(int))
        found: dict[str, tuple[float, str, str]] = {}  # one per title, so covers of a song don't compete with it
        for i in np.argsort(off, kind="stable"):
            artist, title = self.names[self.song[sections[i]]]
            found.setdefault(re.sub(r"\W", "", title), (float(off[i]), title, artist))
            if len(found) > top:
                break
        ranked = list(found.values())
        if not ranked:
            return []
        sure = confidence(ranked[0][0], ranked[1][0] if len(ranked) > 1 else 9)
        first = ranked[0][0]
        scores = [sure] + [min(sure, 1 - sure) * 0.5 * float(np.exp((first - d) / 0.06)) for d, _, _ in ranked[1:]]
        return [(readable(t), readable(a), max(1, round(100 * s))) for s, (_, t, a) in zip(scores, ranked)][:top]


def confidence(best: float, second: float) -> float:
    """How often the first guess was right for a lead this big, in 118 sung clips; 214 hummed ones agreed."""
    lead = float(np.interp(second - best, [0, 0.035, 0.075, 0.12, 0.2], [0.08, 0.2, 0.42, 0.88, 0.97]))
    return min(lead, float(np.interp(best, [0.9, 1.05], [1, 0.2])))


@lru_cache(maxsize=1)
def tunes() -> Tunes:
    return Tunes(DATA)


class Melody:
    name = "melody"
    modes = frozenset({"hum"})
    uses_quota = False

    def __init__(self):
        self.turn = asyncio.Semaphore(1)  # each search uses a whole processor core

    async def identify(self, wav: bytes, mode: Mode) -> list[Candidate]:
        async with self.turn:
            found = await asyncio.to_thread(self._search, wav)
        return [Candidate(title=t, artist=a, score=s, rough_name=True) for t, a, s in found]

    @staticmethod
    def _search(wav: bytes) -> list[tuple[str, str, int]]:
        line = tune(*read_wav(wav))
        return tunes().search(line) if len(line) >= MIN_STEPS else []
