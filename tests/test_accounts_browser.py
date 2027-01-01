"""Accounts in real browsers: two devices of one person, and someone else. Needs TEST_DATABASE_URL."""
import json
import socket
import threading
import time
from types import SimpleNamespace
from urllib.parse import urlencode

import httpx
import pytest
import uvicorn
from starlette.responses import RedirectResponse
from starlette.routing import Route

from app.config import Settings
from app.main import create_app

from .test_accounts import URL, Google, inbox  # noqa: F401
from .test_browser import sync_api
from .test_import import library, names

pytestmark = [pytest.mark.browser, pytest.mark.skipif(not URL, reason="no TEST_DATABASE_URL")]
expect = sync_api.expect


@pytest.fixture
def world(tmp_path, monkeypatch, inbox):
    import os
    import psycopg
    google = Google()
    pushed = []
    reply = lambda r: (pushed.append(r), httpx.Response(201))[1] if r.url.host == "fcm.googleapis.com" else google(r) if "googleapis" in str(r.url) else httpx.Response(200, json={"results": [], "feed": {"results": []}})
    app = create_app(Settings(data_dir=tmp_path, database_url=URL, google_id="id", google_secret="s", mail_address="listen@mail.test", mail_password="p"), httpx.AsyncClient(transport=httpx.MockTransport(reply)))

    def consent(request):  # Google's page, where the person picks their account
        google.nonce = request.query_params["nonce"]
        return RedirectResponse("/api/account/back?" + urlencode({"code": "c", "state": request.query_params["state"]}))
    app.router.routes.insert(0, Route("/consent", consent))
    monkeypatch.setattr("app.accounts.AUTH", "/consent")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, port=port, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.05)
    url = f"http://localhost:{port}"
    with sync_api.sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.getenv("CHROME_PATH") or None)

        def device(who, sign_in=True, **stored):
            page = b.new_context().new_page()
            page.problems = []
            page.on("pageerror", lambda e: page.problems.append(str(e)))
            page.who = lambda name: setattr(google, "who", name)
            page.who(who)
            page.goto(url)
            for key, value in stored.items():
                page.evaluate("([k, v]) => localStorage.setItem(k, v)", [key.replace("_", "-"), json.dumps(value)])
            page.goto(url + "/#settings")
            page.reload()
            if sign_in:
                enter(page)
            return page
        yield SimpleNamespace(device=device, url=url, inbox=inbox, pushed=pushed)
        b.close()
    server.should_exit = True
    thread.join(5)
    with psycopg.connect(URL, autocommit=True) as db:
        db.execute("drop table if exists message_reactions, friend_asks, pushes, server_keys, items, sessions, users, codes, suggestions, profiles, shares, blocks, follows, chats, messages, groups, group_people, group_songs, rooms, room_people, room_invites, room_reactions")


def enter(page):
    page.get_by_role("link", name="Sign in with Google").click()
    expect(page.locator("#account")).to_contain_text("Everything is saved online", timeout=15000)


def save(page):
    page.evaluate("location.hash = '#settings'")
    page.get_by_role("button", name="Save now").click()
    expect(page.locator("#account [role=status]")).to_contain_text("Everything is saved online")
    page.wait_for_timeout(150)


def entry(title, at, fav=False):
    return {"id": title, "at": at, "mode": "saved", "song": {"title": title, "artist": "Ann"}, "fav": fav, "times": 1}


edit = lambda page, js: page.evaluate("async () => { const store = await import('/store.js'); " + js + " }")


def test_two_devices_and_a_stranger(world):
    phone = world.device("ann", found_songs=[entry("Phone song", 5), entry("Both", 3)], words={"both\nann": {"text": "la la"}},
                         playlists=[{"id": 1, "name": "Mine", "at": 1, "songs": [{"title": "Phone song", "artist": "Ann"}]}])
    laptop = world.device("ann", found_songs=[entry("Laptop song", 9), entry("Both", 2, True)],
                          history={"songs": {"both\nann": {"title": "Both", "artist": "Ann"}}, "plays": [[1700000000000, "both\nann"]]})
    # What was in each browser came along, and a like on either one counts.
    want = [["Laptop song", "Ann", False], ["Phone song", "Ann", False], ["Both", "Ann", True]]
    assert library(laptop) == want and names(laptop) == {"Mine": ["Phone song"]}
    save(phone)
    assert library(phone) == want
    assert edit(phone, "return store.history().map(e => [e.at, e.song.title]).concat(store.played().map(e => e.song.title))") == [[1700000000000, "Both"], "Both"]
    assert edit(laptop, "return store.wordsFor({title: 'Both', artist: 'Ann'}).text") == "la la"
    # Different changes on both at once both survive; a removal travels too.
    edit(phone, "store.changePlaylist(1, p => p.songs.push({title: 'New', artist: 'Ann'})); store.remove({title: 'Laptop song', artist: 'Ann'})")
    edit(laptop, "store.rate({title: 'Both', artist: 'Ann'}, 1); store.like({title: 'Phone song', artist: 'Ann'})")
    save(phone); save(laptop); save(phone)
    for d in (phone, laptop):
        assert library(d) == [["Phone song", "Ann", True], ["Both", "Ann", True]] and names(d) == {"Mine": ["Phone song", "New"]}
        assert edit(d, "return store.rating({title: 'Both', artist: 'Ann'})") == 1
    # Changes save by themselves.
    edit(phone, "store.makePlaylist('Later')")
    phone.wait_for_timeout(5500)
    laptop.reload()
    laptop.wait_for_function("() => JSON.parse(localStorage.playlists).length === 2")
    # Someone else, on their own device, sees none of it.
    bob = world.device("bob")
    expect(bob.locator("#account h3")).to_have_text("Hi, Bob")
    assert library(bob) == [] and names(bob) == {}
    assert phone.problems + laptop.problems + bob.problems == []


@pytest.mark.parametrize("way", ["address", "return", "reopen"])
def test_signing_in_ends_in_another_window(world, way):
    # Home screen apps: Google opens in a window of its own, and the app behind it isn't loaded again.
    world.device("ann", found_songs=[entry("Laptop song", 9)], playlists=[{"id": 1, "name": "Mine", "at": 1, "songs": []}])
    app = world.device("ann", sign_in=False)
    other = app.context.new_page()
    other.goto(world.url + "/privacy.html")
    other.request.get(world.url + "/api/account/google")  # ends with the cookie in this browser
    expect(app.get_by_role("link", name="Sign in with Google")).to_be_visible()
    if way == "address": app.evaluate("location.hash = '#settings-signedin'")
    elif way == "return": app.evaluate("dispatchEvent(new Event('focus'))")
    else: app.reload()
    expect(app.locator("#account")).to_contain_text("On this device: 1 song and 1 playlist.", timeout=15000)
    assert app.evaluate("location.hash") == "#settings" and names(app) == {"Mine": []}
    app.evaluate("location.hash = '#library'")
    expect(app.locator("#view-library")).to_contain_text("Laptop song")
    assert app.problems == []


def test_sharing_one_browser(world):
    page = world.device("ann", found_songs=[entry("Ann's", 5)])
    page.get_by_role("button", name="Sign out").click()
    expect(page.get_by_role("link", name="Sign in with Google")).to_be_visible()
    assert library(page) == []
    page.who("bob")
    enter(page)
    assert library(page) == []
    edit(page, "store.add({title: 'Bobs', artist: 'B'}, 'saved')")
    # Bob is signed out by the server, and Ann signs in: Bob's songs don't end up with her.
    page.context.clear_cookies()
    page.reload()
    expect(page.locator("#account")).to_contain_text("You've been signed out")
    assert library(page) == [["Bobs", "B", False]]
    page.who("ann")
    enter(page)
    assert library(page) == [["Ann's", "Ann", False]]
    assert page.problems == []


def test_offline_then_delete(world):
    page = world.device("ann", found_songs=[entry("One", 5)])
    page.context.set_offline(True)
    edit(page, "store.add({title: 'Two', artist: 'Ann'}, 'saved')")
    page.get_by_role("button", name="Sign out").click()
    expect(page.locator("#account")).to_contain_text("aren't saved online yet")
    page.get_by_role("button", name="Stay signed in").click()
    expect(page.locator("#account [role=status]")).to_contain_text("offline")
    page.context.set_offline(False)
    save(page)
    page.get_by_role("button", name="Delete account").click()
    page.get_by_role("button", name="Delete my account").click()
    expect(page.get_by_role("link", name="Sign in with Google")).to_be_visible()
    assert len(library(page)) == 2  # still in this browser
    again = world.device("ann")
    assert library(again) == []
    assert page.problems + again.problems == []


def test_big_library(world):
    many = [entry(f"Song number {i}", 10_000 - i) for i in range(6000)]
    one = world.device("ann", found_songs=many)
    two = world.device("ann")
    assert len(library(two)) == 6000 and library(two)[0][0] == "Song number 0"
    assert one.problems + two.problems == []


def test_email_sign_in(world):
    page = world.device("ann", sign_in=False)
    box = page.locator("#account")
    shots = __import__("os").getenv("SHOTS")
    if shots: page.screenshot(path=shots + "/30-signin.png")
    box.get_by_label("Sign in with your email").fill("ann@mail.test")
    box.get_by_role("button", name="Email me a code").click()
    code = box.get_by_label("Type the code we sent to ann@mail.test")
    expect(code).to_be_focused()
    right = world.inbox[0][1][:6]
    code.fill("000000" if right != "000000" else "111111")
    box.get_by_role("button", name="Sign in", exact=True).click()
    expect(box.get_by_role("alert")).to_contain_text("isn't right")
    if shots: page.screenshot(path=shots + "/31-code.png")
    box.get_by_role("button", name="Send a new code").click()
    expect(box.get_by_role("alert")).to_contain_text("just sent")
    code.fill(f"{right[:3]} {right[3:]}")
    code.press("Enter")
    expect(box).to_contain_text("Everything is saved online", timeout=15000)
    expect(box).to_contain_text("ann@mail.test")
    page.reload()
    expect(box).to_contain_text("Everything is saved online", timeout=15000)
    other = world.device("ann", sign_in=False)
    assert other.problems == []
    assert [p for p in page.problems if "401" not in p and "429" not in p] == []


def test_suggestion_box(world):
    import os
    import psycopg
    guest = world.device("ann", sign_in=False)
    box = guest.locator("#suggestions")
    box.get_by_label("Tell us what to add, change or fix").fill("<img src=x onerror=alert(1)> Add a sleep timer")
    guest.evaluate("dispatchEvent(new Event('focus'))")
    if os.getenv("SHOTS"): box.screenshot(path=os.getenv("SHOTS") + "/41-suggest.png")
    box.get_by_role("button", name="Send suggestion").click()
    expect(box).to_contain_text("Your suggestion was sent")
    expect(box).not_to_contain_text("Sent in")
    ann = world.device("ann")
    expect(ann.locator("#suggestions")).not_to_contain_text("Sent in")
    with psycopg.connect(URL, autocommit=True) as db: db.execute("update users set owner = true")
    ann.set_viewport_size({"width": 390, "height": 844})
    ann.reload()
    sent = ann.locator("#suggestions .sentin")
    expect(sent.locator("li p")).to_have_text(["<img src=x onerror=alert(1)> Add a sleep timer"])
    if os.getenv("SHOTS"): ann.locator("#suggestions").screenshot(path=os.getenv("SHOTS") + "/42-sentin.png")
    sent.get_by_role("button", name="Done").click()
    expect(sent).to_contain_text("Nothing yet")
    ann.get_by_role("button", name="Undo").click()
    expect(sent.locator("li")).to_have_count(1)
    ann.get_by_role("button", name="Sign out").click()
    expect(ann.locator("#suggestions")).not_to_contain_text("Sent in")
    assert guest.problems + ann.problems == []


def profile(page, name, private=False):
    page.evaluate("location.hash = '#settings'")
    page.get_by_label("Username", exact=True).fill(name)
    if private:
        page.get_by_label("Private profile").check()
    page.get_by_role("button", name="Create my profile").click()
    expect(page.locator("#profile .who b")).to_have_text(f"@{name}")


def shot(page, name):
    import os
    if os.getenv("SHOTS"):
        page.wait_for_timeout(900)
        page.screenshot(path=f"{os.environ['SHOTS']}/{name}.png")


def test_profiles_and_sharing(world, tmp_path):
    tune = lambda t: {"title": t, "artist": "Band", "links": {"youtube": {"url": "https://www.youtube.com/watch?v=abcdefghijk", "direct": True}}}
    ann = world.device("ann", found_songs=[entry("Ann song", 5, True), entry("Second", 3)], playlists=[{"id": 1, "name": "Road trip", "note": "Windows down", "at": 1, "songs": [tune("One"), tune("Two")]}])
    bob = world.device("bob")
    bob.set_viewport_size({"width": 390, "height": 844})
    # Without usernames nobody is there.
    bob.goto(world.url + "/#search"); bob.locator(".peoplechip").click()
    expect(bob.locator("#view-search")).to_contain_text("Nobody else has a public profile yet")
    shot(ann, "profile-new")
    ann.get_by_label("Username", exact=True).fill("listen")
    ann.get_by_role("button", name="Create my profile").click()
    expect(ann.locator("#profile [role=alert]")).to_contain_text("can't be used")
    profile(ann, "ann_1")
    # A picture is made small and square before it's sent.
    from PIL import Image
    Image.effect_noise((1600, 900), 90).convert("RGB").save(tmp_path / "me.png")
    ann.locator("#profile input[type=file]").set_input_files(tmp_path / "me.png")
    ann.get_by_role("button", name="Save picture").click()
    expect(ann.locator("#person img")).to_be_visible()
    assert ann.evaluate("(async () => { const i = new Image(); i.src = document.querySelector('#person img').src; await i.decode(); return [i.width, i.height, i.src.length < 41000]; })()") == [192, 192, True]
    shot(ann, "profile-mine")
    # Bob finds Ann, sees the library and playlists, and keeps a playlist.
    profile(bob, "bob")
    bob.evaluate("location.hash = '#search'")
    bob.locator("#search-words").fill("ann"); bob.get_by_role("button", name="Search", exact=True).click()
    shot(bob, "people-phone")
    bob.get_by_role("link", name="@ann_1").click()
    view = bob.locator("#view-person")
    expect(view.locator("h2")).to_have_text("@ann_1")
    expect(view.locator(".rows .open b")).to_have_text(["Ann song", "Second"])
    shot(bob, "person-phone")
    view.get_by_role("button", name="Road trip").last.click()
    expect(view).to_contain_text("Windows down")
    expect(view.locator(".tracklist.rows li")).to_have_count(2)
    shot(bob, "list-phone")
    view.get_by_role("button", name="Save to my playlists").click()
    expect(view.get_by_role("link", name="Open my copy")).to_be_visible()
    assert names(bob) == {"Road trip": ["One", "Two"]}
    # Ann shares a song and a playlist.
    ann.evaluate("location.hash = '#playlist-1'")
    ann.get_by_role("button", name="Share", exact=True).click()
    ann.get_by_label("Username of the person").fill("bo")
    shot(ann, "share")
    ann.get_by_role("button", name="Send to bob").click()
    expect(ann.locator("#toast")).to_have_text("Shared with @bob.")
    ann.keyboard.press("Escape")
    ann.evaluate("location.hash = '#library'")
    ann.locator(".tabs label", has_text="Songs").click()
    ann.get_by_role("button", name="More for Ann song").click()
    ann.locator("#sheet").get_by_role("button", name="Share", exact=True).click()
    ann.get_by_role("button", name="Send to bob").click()  # someone they shared with before
    expect(ann.get_by_role("button", name="Send to bob")).to_have_text("Sent")
    # Bob sees both, marked as new, with a dot on Library until then.
    bob.evaluate("location.hash = '#settings'"); save(bob)
    expect(bob.locator("nav a.news")).to_have_count(1)
    bob.evaluate("location.hash = '#library'"); bob.locator(".tabs label", has_text="Playlists").click()
    shared = bob.locator(".shared")
    expect(shared.locator(".new")).to_have_count(2)
    expect(shared).to_contain_text("from @ann_1")
    shared.scroll_into_view_if_needed(); shot(bob, "shared-phone")
    expect(bob.locator("nav a.news")).to_have_count(0)
    shared.locator(".covers .open").click()
    expect(bob.locator("#view-shared")).to_contain_text("Shared by @ann_1")
    bob.get_by_role("button", name="Remove from Shared").click()
    expect(bob.locator(".shared .covers")).to_have_count(0)
    # Private closes it all but the name.
    ann.evaluate("location.hash = '#settings'")
    ann.get_by_label("Private profile").check()
    expect(ann.locator("#profile .who")).to_contain_text("Private")
    bob.goto(world.url + "/#person-ann_1"); bob.reload()
    expect(bob.locator("#view-person")).to_contain_text("keeps their library and playlists private")
    expect(bob.locator("#view-person .rows")).to_have_count(0)
    bob.get_by_role("button", name="Block or report").click(); shot(bob, "block-phone")
    bob.get_by_role("button", name="Block", exact=True).click()
    expect(bob.locator("#toast")).to_contain_text("is blocked")
    bob.evaluate("location.hash = '#person-ann_1'")
    expect(bob.locator("#view-person")).to_contain_text("Nobody here has that username")
    bob.evaluate("location.hash = '#settings'")
    bob.get_by_role("button", name="People you blocked").click(); bob.get_by_role("button", name="Unblock").click()
    expect(bob.locator("#profile")).to_contain_text("You haven't blocked anyone")
    assert ann.problems == [] and bob.problems == []


def test_people_need_an_account(world):
    page = world.device("ann", sign_in=False, playlists=[{"id": 1, "name": "Mine", "at": 1, "songs": [{"title": "One", "artist": "Band"}]}])
    expect(page.locator("#profile")).to_be_hidden()
    page.evaluate("location.hash = '#person-bob'")
    expect(page.locator("#view-person")).to_contain_text("Sign in to see other people")
    page.evaluate("location.hash = '#library'"); page.locator(".tabs label", has_text="Playlists").click()
    expect(page.locator(".shared")).to_contain_text("Sign in to share")
    page.evaluate("location.hash = '#playlist-1'")
    page.get_by_role("button", name="Share", exact=True).click()
    expect(page.locator("#sheet")).to_contain_text("Sign in to share this")
    assert page.problems == []


def test_friends(world):
    ann, bob = world.device("ann"), world.device("bob")
    profile(ann, "ann"); profile(bob, "bob", private=True)
    ann.set_viewport_size({"width": 390, "height": 844})
    ann.evaluate("location.hash = '#chat'")
    ann.locator(".tabs label", has_text="Friends").click()
    friends = ann.locator(".friends")
    expect(friends).to_contain_text("Find someone and press Add friend")
    friends.get_by_role("button", name="Find people").click()
    ann.locator("#search-words").fill("bo"); ann.get_by_role("button", name="Search", exact=True).click()
    expect(ann.get_by_role("button", name="Add as a friend: bob")).to_be_visible(); ann.get_by_role("link", name="@bob").click()
    ann.get_by_role("button", name="Follow bob").click()
    expect(ann.get_by_role("button", name="Stop following bob")).to_have_text("Following")
    ann.evaluate("location.hash = '#chat'")
    expect(friends).to_contain_text("Following (1)")
    bob.evaluate("location.hash = '#person-ann'")
    expect(bob.locator("#view-person")).to_contain_text("Follows you")
    bob.get_by_role("button", name="Add as a friend: ann").click()
    expect(bob.locator(".personhead")).to_contain_text("Friends")
    shot(bob, "follow-person")
    ann.evaluate("location.hash = '#listen'"); ann.evaluate("location.hash = '#chat'")
    expect(friends).to_contain_text("Friends (1)")
    shot(ann, "friends-phone")
    friends.get_by_role("link", name="@bob").click()
    expect(ann.locator("#view-person")).to_contain_text("keeps their library and playlists private")
    ann.go_back()
    bob.reload(); bob.get_by_role("button", name="Friends with ann").click(); bob.get_by_role("button", name="Remove friend").click()
    expect(bob.locator("#toast")).to_contain_text("aren't friends any more")
    ann.evaluate("location.hash = '#listen'"); ann.evaluate("location.hash = '#chat'"); expect(friends).not_to_contain_text("Friends (1)")
    ann.locator("#view-chat .tabs label", has_text="Music helper").click()
    expect(ann.locator("#chat-words")).to_be_visible()
    expect(friends).to_be_hidden()
    assert ann.problems == [] and bob.problems == []


def test_phone_pictures(world, tmp_path):
    """A large sideways photo, on phones where some ways of opening it don't work."""
    from PIL import Image
    ann = world.device("ann"); ann.set_viewport_size({"width": 390, "height": 844})
    profile(ann, "ann")
    photo = Image.new("RGB", (4032, 3024), "red"); photo.paste("blue", (0, 0, 2016, 3024))  # left half blue; turned upright: top half
    exif = Image.Exif(); exif[0x0112] = 6
    photo.save(tmp_path / "IMG_1.jpg", exif=exif, quality=90); (tmp_path / "bad.jpg").write_bytes(b"x" * 5000)
    corner = "(async () => { const i = new Image(); i.src = document.querySelector('#profile .who img').src; await i.decode(); const c = document.createElement('canvas').getContext('2d'); c.drawImage(i, 0, 0); return [[10, 140], [180, 10]].map(([x, y]) => c.getImageData(x, y, 1, 1).data[0] > 128); })()"
    breaks = ["", "self.createImageBitmap = () => { throw new Error(); }", "URL.createObjectURL = () => 'blob:nothing'"]
    for n, broken in enumerate(breaks):
        ann.reload(); expect(ann.locator("#profile .who")).to_be_visible(); ann.evaluate(f"() => {{ {broken} }}")
        if n: ann.get_by_role("button", name="Remove picture").click(); expect(ann.locator("#profile .who img")).to_have_count(0)
        with ann.expect_file_chooser() as picked: ann.locator(".pickface" if n else "#profile .filebutton").click()
        picked.value.set_files(tmp_path / "IMG_1.jpg")
        ann.get_by_role("button", name="Save picture").click(timeout=15000)
        expect(ann.locator("#profile .who img")).to_be_visible(timeout=15000)
        assert ann.evaluate(corner) == [True, False], broken
    shot(ann, "picture-phone")
    ann.locator("#picture-file").set_input_files(tmp_path / "bad.jpg")
    expect(ann.locator("#toast")).to_contain_text("couldn't be opened here (image/jpeg, 0.0 MB)")
    ann.locator("#picture-file").set_input_files(tmp_path / "IMG_1.jpg")
    ann.get_by_role("button", name="Save picture").click(timeout=15000)
    expect(ann.locator("#toast")).to_contain_text("picture is saved", timeout=15000)


def test_fitting_a_picture(world, tmp_path):
    """Dragging, pinching, the slider and the keys all decide which part of the photo is used."""
    from PIL import Image
    ann = world.device("ann"); ann.set_viewport_size({"width": 390, "height": 844}); profile(ann, "ann")
    photo = Image.new("RGB", (900, 300), "red"); photo.paste("lime", (300, 0, 600, 300)); photo.paste("blue", (600, 0, 900, 300)); photo.save(tmp_path / "wide.png")
    at = lambda where, *spots: ann.evaluate("""async ([w, spots]) => { let c = document.querySelector(w); if (c.tagName === 'IMG') { await c.decode(); const d = document.createElement('canvas'); d.width = d.height = 192; d.getContext('2d').drawImage(c, 0, 0); c = d; }
        return spots.map(([x, y]) => { const p = c.getContext('2d').getImageData(x * c.width, y * c.height, 1, 1).data; return 'rgb'[[0, 1, 2].reduce((a, b) => p[b] > p[a] ? b : a)]; }).join(''); }""", [where, spots])
    left, mid, right = (0.1, 0.5), (0.5, 0.5), (0.9, 0.5)
    def choose():
        ann.locator("#picture-file").set_input_files(tmp_path / "wide.png"); expect(ann.locator(".cropper")).to_be_visible(); ann.wait_for_timeout(500)
        return ann.locator(".cropper").bounding_box()
    box = choose(); assert at(".cropper", left, mid, right) == "ggg"
    x, y, w = box["x"], box["y"], box["width"]
    drag = lambda a, b: (ann.mouse.move(x + w * a, y + w / 2), ann.mouse.down(), ann.mouse.move(x + w * b, y + w / 2, steps=4), ann.mouse.up())
    drag(0.2, 0.7); assert at(".cropper", left, mid, right) == "rgg"  # half a circle to the right
    for _ in range(4): drag(0.1, 0.9)
    assert at(".cropper", left, mid, right) == "rrr"  # it stops at the edge
    shot(ann, "crop-phone")
    ann.get_by_role("button", name="Save picture").click(); expect(ann.locator("#profile .who img")).to_be_visible()
    assert at("#profile .who img", left, mid, right) == "rrr" and not ann.locator("#sheet").is_visible()
    # Two fingers apart around the line between red and green make it bigger, and that line stays put.
    choose(); drag(0.2, 0.7)
    cdp = ann.context.new_cdp_session(ann)
    touch = lambda kind, *spots: cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [{"x": x + w * s, "y": y + w / 2, "id": n} for n, s in enumerate(spots)]})
    touch("touchStart", 0.4, 0.6)
    for step in range(1, 11): touch("touchMove", 0.4 - step * 0.03, 0.6 + step * 0.03)
    touch("touchEnd")
    zoom = float(ann.get_by_label("Zoom", exact=True).input_value()); assert 3 < zoom <= 5, zoom
    assert at(".cropper", (0.45, 0.5), (0.55, 0.5)) == "rg"
    ann.get_by_label("Zoom", exact=True).fill("1"); assert at(".cropper", (0.45, 0.5), (0.55, 0.5)) == "rg"
    ann.locator(".cropper").focus()
    for _ in range(10): ann.keyboard.press("ArrowRight")
    assert at(".cropper", left, mid, right) == "ggg"
    ann.get_by_role("button", name="Zoom in").click(); ann.get_by_role("button", name="Cancel").click()
    assert at("#profile .who img", mid) == "r"  # nothing changed
    # If it can't be saved, the photo stays open to try again.
    ann.route("**/api/account/picture", lambda r: r.abort()); choose(); ann.get_by_role("button", name="Save picture").click()
    expect(ann.locator("#sheet [role=alert]")).to_contain_text("Couldn't reach the server"); ann.unroute("**/api/account/picture")
    ann.get_by_role("button", name="Save picture").click(); expect(ann.locator("#sheet")).to_be_hidden(); assert at("#profile .who img", mid) == "g"
    assert ann.problems == []
