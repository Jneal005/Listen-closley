"""Notifications while Listen is closed."""
import base64
import hashlib
import hmac
import json

import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.push import allowed, b64, encrypt, point, private, raw, signed

from .test_accounts import OURS, google, needs_database, new  # noqa: F401
from .test_groups import friends
from .test_messages import text
from .test_people import get, named, post, song

AUTH = "BTBZMqHH6r4Tts7J_aSIgg"


def opened(body: bytes, key, auth=AUTH) -> bytes:
    """What the browser does, written separately from the code it checks."""
    salt, theirs, sealed = body[:16], body[21:86], body[86:]
    mac = lambda k, m: hmac.new(k, m, hashlib.sha256).digest()
    shared = key.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), theirs))
    secret = mac(mac(raw(auth), shared), b"WebPush: info\0" + point(key) + theirs + b"\1")
    prk = mac(salt, secret)
    plain = AESGCM(mac(prk, b"Content-Encoding: aes128gcm\0\1")[:16]).decrypt(mac(prk, b"Content-Encoding: nonce\0\1")[:12], sealed, None)
    assert plain[-1] == 2
    return plain[:-1]


def test_the_standards_own_example():
    phone, own = private("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"), private("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw")
    words = b"When I grow up, I want to be a watermelon"
    body = encrypt(words, b64(point(phone)), AUTH, own, raw("DGv6ra1nlYgDCS1FRnbzlw"))
    assert b64(point(own)) == "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"
    assert body[:21] == raw("DGv6ra1nlYgDCS1FRnbzlw") + b"\0\0\x10\0\x41" and opened(body, phone) == words
    assert body[86:] == AESGCM(raw("oIhVW04MRdy2XN9CiKLxTg")).encrypt(raw("4h_95klXJ5E_qnoN"), words + b"\2", None)  # the key and nonce printed there


def test_only_real_services():
    for good in ("https://fcm.googleapis.com/fcm/send/a:b", "https://web.push.apple.com/QN", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-by3p.notify.windows.com/w/?token=a"):
        assert allowed(good)
    for bad in ("http://fcm.googleapis.com/x", "https://fcm.googleapis.com:8080/x", "https://me@fcm.googleapis.com/x", "https://169.254.169.254/", "https://fcm.googleapis.com.evil.test/", "https://evilpush.apple.com/", "https://fcm.googleapis.com\\@evil.test/", "https://[::1/", "x"):
        assert not allowed(bad), bad


class Service:
    """Stands in for Google's, Apple's and Mozilla's notification services."""
    def __init__(self, monkeypatch):
        self.got, self.status = [], 201

        async def go(http, url, content=None, headers=None, follow_redirects=False, **_):
            import httpx
            self.got.append((url, content, headers)); return httpx.Response(self.status)
        monkeypatch.setattr("httpx.AsyncClient.post", go)


@needs_database
def test_messages_arrive(new, monkeypatch):
    ann, bob, eve = named(new, "ann"), named(new, "bob"), named(new, "eve")
    friends(ann, bob, "ann", "bob")
    service, phone = Service(monkeypatch), ec.generate_private_key(ec.SECP256R1())
    device = {"endpoint": "https://web.push.apple.com/bob", "p256dh": b64(point(phone)), "auth": AUTH}
    key = get(bob, "/push").json()["key"]
    assert len(raw(key)) == 65 and key == get(ann, "/push").json()["key"] and get(new(), "/push").status_code == 401
    text(ann, "bob", "Before"); assert service.got == []
    for wrong in ({"endpoint": "https://evil.test/"}, {"auth": "x"}, {"p256dh": "B" + "A" * 86}):
        assert post(bob, "/push", **{**device, **wrong}).status_code == 422
    assert post(bob, "/push", **device).status_code == 200 == post(bob, "/push", **device).status_code

    text(ann, "bob", "Hi 🎵"); ((url, body, headers),) = service.got
    assert json.loads(opened(body, phone)) == {"title": "@ann", "body": "Hi 🎵", "url": "/#message-ann", "tag": "chat-ann", "count": 1}
    assert url == device["endpoint"] and headers["Content-Encoding"] == "aes128gcm" and int(headers["TTL"]) > 0
    token, own = headers["Authorization"].removeprefix("vapid t=").split(", k=")
    head, claims, signature = token.split(".")
    claims = json.loads(raw(claims))
    import time
    assert own == key and claims["aud"] == "https://web.push.apple.com" and claims["sub"] == "https://listen.test" and 40000 < claims["exp"] - time.time() < 86400
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
    s = raw(signature)
    ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw(key)).verify(encode_dss_signature(int.from_bytes(s[:32], "big"), int.from_bytes(s[32:], "big")), token.rsplit(".", 1)[0].encode(), ec.ECDSA(hashes.SHA256()))

    post(ann, "/chats/bob", kind="song", song=song("One")); assert json.loads(opened(service.got[-1][1], phone))["body"].startswith("Sent a song: One by ")
    text(ann, "bob", "x" * 1000); assert len(json.loads(opened(service.got[-1][1], phone))["body"]) == 200 and len(service.got[-1][1]) < 4096
    text(bob, "ann", "Back"); assert len(service.got) == 3  # ann didn't turn them on
    # Requests from strangers, and people who are blocked, stay quiet.
    post(eve, "/people/bob/follow", follow=True); assert text(eve, "bob").status_code == 200 and len(service.got) == 3
    text(bob, "eve"); text(eve, "bob"); assert len(service.got) == 4  # once he has answered, it's a chat
    post(bob, "/people/eve/block", blocked=True); text(eve, "bob"); assert len(service.got) == 4
    # A test goes only to the device that asked, and not too often.
    assert post(ann, "/push/test").status_code == 409 and post(bob, "/push/test").status_code == 200 and post(bob, "/push/test").status_code == 409 and len(service.got) == 5
    # Trouble at the service never loses a message. An address that's gone is forgotten.
    service.status = 500; assert text(ann, "bob").status_code == 200
    service.status = 410; assert text(ann, "bob").status_code == 200 and len(service.got) == 7
    text(ann, "bob"); assert len(service.got) == 7
    # Signing out, or off, ends it. The same browser can move to another person.
    service.status = 201
    post(bob, "/push", **device); post(ann, "/push", **device); text(ann, "bob"); assert len(service.got) == 7
    text(bob, "ann"); assert len(service.got) == 8
    ann.request("DELETE", "/api/account/push", headers=OURS); text(bob, "ann"); assert len(service.got) == 8
    post(bob, "/push", **device); post(bob, "/signout"); text(ann, "bob"); assert len(service.got) == 8

