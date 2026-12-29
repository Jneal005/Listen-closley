"""Sends the saved clips to whatever is set up in .env. Run: pytest -m live
Uses one lookup for each clip."""
import pytest
from fastapi.testclient import TestClient

from app.config import load_settings
from app.main import create_app

from .conftest import send

pytestmark = pytest.mark.live


@pytest.mark.parametrize("name", ["clean", "noisy"])
def test_playing(name, clip):
    with TestClient(create_app(load_settings())) as c:
        r = send(c, clip(name))
    print(r.json())
    assert r.status_code == 200  # reached the service; it may not know these recordings


def test_humming(clip):
    s = load_settings()
    if not s.acr_ready:
        pytest.skip("no ACRCloud keys in .env")
    with TestClient(create_app(s)) as c:
        r = send(c, clip("hummed"), "hum")
    print(r.json())
    assert r.status_code == 200
