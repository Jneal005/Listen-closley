"""Makes app/melodies.npz, the tunes Humming compares with.

    python -m app.build_melodies Hooktheory.json.gz

The input is hooktheory/Hooktheory.json.gz from github.com/chrisdonahue/sheetsage-data.
Each section becomes one pitch (a MIDI number) every eighth of a second, with rests held over.
"""
from __future__ import annotations

import gzip
import json
import sys
from pathlib import Path

import numpy as np

from .recognizers.melody import DATA, RATE


def steps(entry: dict) -> np.ndarray | None:
    notes = entry["annotations"]["melody"]
    if not notes or len(notes) < 6:
        return None
    timing = entry.get("alignment") or {}
    timing = timing.get("refined") or timing.get("user")
    beat = 60 / 110
    if timing:
        beats, times = timing["beats"], timing["times"]
        real = (times[-1] - times[0]) / max(1e-9, beats[-1] - beats[0])
        beat = real if 0.2 < real < 2 else beat
    notes = sorted(notes, key=lambda n: n["onset"])
    on = np.array([n["onset"] for n in notes]) * beat
    off = np.array([n["offset"] for n in notes]) * beat
    pitch = np.array([60 + 12 * n["octave"] + n["pitch_class"] for n in notes])
    t = np.arange(on[0], off[-1], 1 / RATE) + 0.5 / RATE
    at = np.clip(np.searchsorted(on, t, side="right") - 1, 0, None)
    line = pitch[at][t - off[at] < 0.5]  # long rests become half a second
    return line.astype(np.uint8) if len(line) >= 2 * RATE else None


def build(source: Path, target: Path = DATA) -> tuple[int, int]:
    with gzip.open(source) as f:
        entries = json.load(f)
    names: dict[tuple[str, str], int] = {}
    seen, lines, owner = set(), [], []
    for entry in entries.values():
        line = steps(entry) if "MELODY" in entry["tags"] else None
        if line is None:
            continue
        name = entry["hooktheory"]["artist"], entry["hooktheory"]["song"]
        same = name, (line.astype(int) - int(line[0])).tobytes()
        if same in seen:  # the same tune again, perhaps in another key
            continue
        seen.add(same)
        lines.append(line)
        owner.append(names.setdefault(name, len(names)))
    text = "\n".join(f"{artist}\t{song}" for artist, song in names)
    np.savez_compressed(target, pitch=np.concatenate(lines), lengths=np.array([len(x) for x in lines], np.uint16),
                        song=np.array(owner, np.uint16), names=np.frombuffer(text.encode(), np.uint8))
    return len(names), len(lines)


if __name__ == "__main__":
    print("%d songs, %d sections" % build(Path(sys.argv[1])))
