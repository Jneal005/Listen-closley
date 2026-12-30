"""Chooses which services handle each mode. Adding a service means one new
adapter file and one line in `available`."""
from __future__ import annotations

import httpx

from ..config import Settings
from .acrcloud import ACRCloud
from .audd import AudD
from .base import Candidate, Mode, Recognizer, RecognizerError
from .local import LocalLibrary
from .melody import Melody

__all__ = ["Candidate", "Mode", "Recognizer", "RecognizerError", "build_chains"]


def build_chains(s: Settings, client: httpx.AsyncClient) -> dict[str, list[Recognizer]]:
    available: dict[str, Recognizer] = {"local": LocalLibrary(s.data_dir / "library.sqlite"), "melody": Melody()}
    if s.audd_token:
        available["audd"] = AudD(s.audd_token, client)
    if s.acr_ready:
        available["acrcloud"] = ACRCloud(s.acr_host, s.acr_key, s.acr_secret, client)

    auto = {
        "listen": ["local", "acrcloud" if s.acr_ready else "audd"],
        "hum": ["acrcloud", "melody"],  # ACRCloud knows more songs, so it goes first once its keys are set
    }
    chains = {}
    for mode, setting in (("listen", s.listen_services), ("hum", s.hum_services)):
        names = auto[mode] if setting.lower() == "auto" else [n.strip().lower() for n in setting.split(",")]
        chains[mode] = [available[n] for n in names if n in available and mode in available[n].modes]
    return chains
