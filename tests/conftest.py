import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.add_music import add_folder
from app.config import Settings
from app.main import create_app
from app.recognizers.local import Library

HERE = Path(__file__).parent


@pytest.fixture(scope="session")
def data_dir(tmp_path_factory):
    d = tmp_path_factory.mktemp("data")
    added, _, failed = add_folder(HERE / "library", Library(d / "library.sqlite"))
    assert added == 4 and not failed
    return d


@pytest.fixture
def clip():
    return lambda name: (HERE / "clips" / f"{name}.wav").read_bytes()


class Net:
    """Stands in for the internet: canned replies, and a record of what was sent."""

    def __init__(self):
        self.replies, self.sent = {}, []

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.sent.append(request)
        reply = self.replies.get(request.url.host)
        if reply is None:
            raise httpx.ConnectError("offline", request=request)
        return httpx.Response(200, content=json.dumps(reply))


@pytest.fixture
def net():
    return Net()


@pytest.fixture
def make(net, tmp_path):
    def build(**kw):
        kw.setdefault("data_dir", tmp_path)
        http = httpx.AsyncClient(transport=httpx.MockTransport(net.handle))
        return TestClient(create_app(Settings(**kw), http))
    return build


def send(client, wav, mode="listen", ctype="audio/wav"):
    return client.post(f"/api/identify?mode={mode}", content=wav, headers={"Content-Type": ctype})
