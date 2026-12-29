"""Counts lookups sent to outside services so a runaway page can't spend money."""
from __future__ import annotations

import json
from datetime import date
from pathlib import Path


class DailyCap:
    def __init__(self, path: Path, limit: int):
        self.path, self.limit = path, limit
        self.memory: dict = {}  # used when the disk is read-only

    def take(self) -> bool:
        today = date.today().isoformat()
        try:
            saved = json.loads(self.path.read_text())
        except (OSError, ValueError):
            saved = self.memory
        used = saved.get("used", 0) if saved.get("day") == today else 0
        if used >= self.limit:
            return False
        self.memory = {"day": today, "used": used + 1}
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps(self.memory))
        except OSError:
            pass
        return True
