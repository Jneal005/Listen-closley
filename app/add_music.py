"""Add your own songs to the offline matcher:  python -m app.add_music "C:\\path\\to\\music" """
from __future__ import annotations

import sys
from pathlib import Path

import mutagen
import soundfile as sf

from .config import load_settings
from .recognizers.base import year_of
from .recognizers.local import Library

TYPES = {".mp3", ".wav", ".flac", ".ogg"}


def tags(path: Path) -> dict:
    try:
        t = mutagen.File(path, easy=True) or {}
    except mutagen.MutagenError:
        t = {}

    def get(key):
        value = t.get(key)
        return str(value[0]) if value else None

    title, artist = get("title"), get("artist")
    if not title:  # fall back to "Artist - Title.mp3"
        left, dash, right = path.stem.partition(" - ")
        title = (right if dash else left).strip()
        artist = artist or (left.strip() if dash else None)
    return {"title": title, "artist": artist or "Unknown artist", "album": get("album"), "year": year_of(get("date"))}


def add_folder(folder: Path, library: Library) -> tuple[int, int, list[str]]:
    added, skipped, failed = 0, 0, []
    db = library.connect()
    try:
        for path in sorted(p for p in folder.rglob("*") if p.suffix.lower() in TYPES and p.is_file()):
            file, mtime = str(path.resolve()), path.stat().st_mtime
            if db.execute("SELECT 1 FROM songs WHERE file=? AND mtime=?", (file, mtime)).fetchone():
                skipped += 1
                continue
            try:
                data, rate = sf.read(path, dtype="float32", always_2d=True)
                library.add(db, file, mtime, data.mean(axis=1), rate, **tags(path))
                db.commit()
                added += 1
                print(f"  added  {path.name}")
            except Exception as exc:  # one bad file shouldn't stop the folder
                db.rollback()
                failed.append(path.name)
                print(f"  failed {path.name}: {exc}")
    finally:
        db.close()
    return added, skipped, failed


def main() -> int:
    if len(sys.argv) != 2 or not Path(sys.argv[1]).is_dir():
        print('Give one folder, for example:  python -m app.add_music "C:\\Users\\you\\Music"')
        return 1
    library = Library(load_settings().data_dir / "library.sqlite")
    added, skipped, failed = add_folder(Path(sys.argv[1]), library)
    print(f"Added {added}, already known {skipped}, failed {len(failed)}. The library has {library.count()} songs.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
