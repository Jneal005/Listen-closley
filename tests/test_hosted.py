import subprocess
import sys

from app.config import ROOT, load_settings

from .conftest import send
from .test_services import AUDD_HIT


def test_passcode(make, net, clip):
    net.replies["api.audd.io"] = AUDD_HIT
    c = make(passcode="säfe words")
    assert c.get("/api/config").json()["locked"] is True
    for headers in ({}, {"X-Passcode": "wrong"}):
        r = c.post("/api/identify?mode=listen", content=clip("clean"), headers={"Content-Type": "audio/wav", **headers})
        assert r.status_code == 401
    assert net.sent == []
    r = c.post("/api/identify?mode=listen", content=clip("clean"),
               headers={"Content-Type": "audio/wav", "X-Passcode": "s%C3%A4fe%20words"})
    assert r.json()["status"] == "match"


def test_no_passcode_needed_by_default(make, net, clip):
    net.replies["api.audd.io"] = AUDD_HIT
    c = make()
    assert c.get("/api/config").json()["locked"] is False
    assert send(c, clip("clean")).json()["status"] == "match"


def test_cap_works_when_the_disk_is_read_only(make, net, clip, tmp_path):
    (tmp_path / "file").write_text("")
    net.replies["api.audd.io"] = AUDD_HIT
    c = make(daily_limit=1, data_dir=tmp_path / "file" / "nope")
    assert send(c, clip("clean")).status_code == 200
    assert send(c, clip("clean")).json()["error"]["code"] == "quota"


def test_vercel_settings(monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    s = load_settings()
    assert str(s.data_dir).startswith(("/tmp", "\\tmp"))


def test_starts_without_the_offline_matcher_parts():
    code = ("import sys; sys.modules.update(scipy=None, soundfile=None, mutagen=None); import server; print(server.app.title)")
    out = subprocess.run([sys.executable, "-c", code], cwd=ROOT, capture_output=True, text=True)
    assert out.stdout.strip() == "Refrain", out.stderr
