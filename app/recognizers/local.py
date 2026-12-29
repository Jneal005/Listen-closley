"""Offline matcher for your own music folder.

Each song becomes a set of landmarks: pairs of loud points in its spectrogram,
hashed as (first pitch, second pitch, time between them). A clip matches a song
when many of its landmarks line up at one consistent time offset.
"""
from __future__ import annotations

import asyncio
import sqlite3
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

from ..audio import read_wav
from .base import Candidate, Mode

RATE = 11025
WINDOW, HOP = 1024, 256
FAN_OUT, MAX_GAP = 10, 63
MIN_VOTES = 12  # aligned landmarks needed before we call it a match
MIN_LEAD = 1.5  # and this many times more than the next best song


def landmarks(samples: np.ndarray, rate: int) -> list[tuple[int, int]]:
    """(hash, frame) pairs."""
    # Loaded only when used: the hosted version has no music folder and leaves scipy out.
    from scipy.ndimage import maximum_filter
    from scipy.signal import resample_poly, stft

    if rate != RATE:
        g = int(np.gcd(rate, RATE))
        samples = resample_poly(samples, RATE // g, rate // g)
    if len(samples) < WINDOW:
        return []
    _, _, z = stft(samples, RATE, nperseg=WINDOW, noverlap=WINDOW - HOP, boundary=None, padded=False)
    spec = np.log(np.abs(z[:512]) + 1e-7)
    spec[:4] = spec.min()  # rumble below about 40 Hz
    peaks = (spec == maximum_filter(spec, size=(25, 15))) & (spec > np.median(spec) + 1.0)
    freqs, times = np.nonzero(peaks)
    order = np.lexsort((freqs, times))
    freqs, times = freqs[order].tolist(), times[order].tolist()
    out = []
    for i, (f1, t1) in enumerate(zip(freqs, times)):
        paired = 0
        for j in range(i + 1, len(freqs)):
            gap = times[j] - t1
            if gap > MAX_GAP or paired == FAN_OUT:
                break
            if gap > 0:
                out.append((f1 << 15 | freqs[j] << 6 | gap, t1))
                paired += 1
    return out


class Library:
    def __init__(self, path: Path):
        self.path = path

    def connect(self) -> sqlite3.Connection:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path)
        db.executescript(
            """CREATE TABLE IF NOT EXISTS songs(
                 id INTEGER PRIMARY KEY, file TEXT UNIQUE, mtime REAL,
                 title TEXT, artist TEXT, album TEXT, year TEXT);
               CREATE TABLE IF NOT EXISTS marks(hash INTEGER, song INTEGER, t INTEGER);
               CREATE INDEX IF NOT EXISTS marks_hash ON marks(hash);"""
        )
        return db

    def count(self) -> int:
        if not self.path.exists():
            return 0
        db = self.connect()
        try:
            return db.execute("SELECT COUNT(*) FROM songs").fetchone()[0]
        finally:
            db.close()

    def add(self, db, file: str, mtime: float, samples, rate, title, artist, album=None, year=None) -> int:
        self.remove(db, file)
        cur = db.execute(
            "INSERT INTO songs(file, mtime, title, artist, album, year) VALUES(?,?,?,?,?,?)",
            (file, mtime, title, artist, album, year),
        )
        marks = landmarks(samples, rate)
        db.executemany("INSERT INTO marks VALUES(?,?,?)", [(h, cur.lastrowid, t) for h, t in marks])
        return len(marks)

    @staticmethod
    def remove(db, file: str) -> None:
        for (song,) in db.execute("SELECT id FROM songs WHERE file=?", (file,)).fetchall():
            db.execute("DELETE FROM marks WHERE song=?", (song,))
            db.execute("DELETE FROM songs WHERE id=?", (song,))

    def votes(self, samples, rate) -> list[tuple[int, int]]:
        """(song id, aligned landmarks), best first."""
        if not self.path.exists():
            return []
        clip = defaultdict(list)
        for h, t in landmarks(samples, rate):
            clip[h].append(t)
        db = self.connect()
        try:
            offsets: Counter = Counter()
            hashes = list(clip)
            for i in range(0, len(hashes), 900):
                part = hashes[i : i + 900]
                rows = db.execute(f"SELECT hash, song, t FROM marks WHERE hash IN ({','.join('?' * len(part))})", part)
                for h, song, t in rows:
                    for clip_t in clip[h]:
                        offsets[song, t - clip_t] += 1
        finally:
            db.close()
        best: dict[int, int] = {}
        for (song, off), n in offsets.items():
            total = n + offsets.get((song, off + 1), 0)
            best[song] = max(best.get(song, 0), total)
        return sorted(best.items(), key=lambda kv: -kv[1])

    def match(self, samples, rate) -> Candidate | None:
        ranked = self.votes(samples, rate)
        if not ranked or ranked[0][1] < MIN_VOTES:
            return None
        if len(ranked) > 1 and ranked[0][1] < MIN_LEAD * ranked[1][1]:
            return None
        db = self.connect()
        try:
            row = db.execute("SELECT title, artist, album, year FROM songs WHERE id=?", (ranked[0][0],)).fetchone()
        finally:
            db.close()
        return Candidate(title=row[0], artist=row[1], album=row[2], year=row[3])


class LocalLibrary:
    name = "local"
    modes = frozenset({"listen"})
    uses_quota = False

    def __init__(self, path: Path):
        self.library = Library(path)

    async def identify(self, wav: bytes, mode: Mode) -> list[Candidate]:
        def work():
            if not self.library.path.exists():
                return None
            samples, rate = read_wav(wav)
            return self.library.match(samples, rate)

        found = await asyncio.to_thread(work)
        return [found] if found else []
