import tempfile

from .conftest import send
from .test_services import AUDD_HIT


def test_humming_can_be_switched_off(make, clip):
    c = make(hum_services="none")
    assert c.get("/api/config").json()["modes"]["hum"]["ready"] is False
    r = send(c, clip("hummed"), "hum")
    assert r.status_code == 503 and r.json()["error"]["code"] == "not_set_up"


def test_bad_uploads(make, clip):
    c = make()
    assert send(c, b"not audio").status_code == 400
    assert send(c, clip("clean")[:40000]).status_code == 400  # about one second
    assert send(c, b"0" * 4_100_000).status_code == 413
    assert send(c, clip("clean"), ctype="text/plain").status_code == 415
    assert send(c, clip("clean"), mode="other").status_code == 422


def test_daily_cap_survives_a_restart(make, net, clip):
    net.replies["api.audd.io"] = AUDD_HIT
    assert send(make(daily_limit=1), clip("clean")).status_code == 200
    assert send(make(daily_limit=1), clip("clean")).json()["error"]["code"] == "quota"
    assert len(net.sent) == 1


def test_no_audio_is_kept(make, net, clip, tmp_path, monkeypatch):
    temp = tmp_path / "temp"
    temp.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(temp))
    net.replies["api.audd.io"] = AUDD_HIT
    send(make(data_dir=tmp_path / "d"), clip("clean"))
    assert list(temp.iterdir()) == []
    assert [p.name for p in (tmp_path / "d").iterdir()] == ["usage.json"]


def test_keys_never_reach_the_browser(make):
    c = make(audd_token="TOKEN123", acr_host="h", acr_key="KEY123", acr_secret="SECRET123")
    for path in ("/", "/app.js", "/recorder.js", "/api/config"):
        text = c.get(path).text
        assert not any(k in text for k in ("TOKEN123", "KEY123", "SECRET123"))
    assert c.get("/.env").status_code == 404
