"""What friends do together, in real browsers."""
import json
import re

import pytest

from .test_accounts import URL, inbox  # noqa: F401
from .test_accounts_browser import entry, profile, shot, world  # noqa: F401
from .test_browser import sync_api
from .test_playlists import song

pytestmark = [pytest.mark.browser, pytest.mark.skipif(not URL, reason="no TEST_DATABASE_URL")]
expect = sync_api.expect
ask = lambda page, path, method="GET", **body: page.evaluate("([p, m, b]) => fetch('/api/account' + p, { method: m, headers: { 'X-Listen': '1' }, body: b && JSON.stringify(b) }).then(r => r.json())", [path, method, body or None])


@pytest.fixture
def pair(world):  # noqa: F811
    """Ann and Bob, who are friends. Bob has a phone."""
    def go(private=False, **stored):
        ann, bob = world.device("ann", **stored.get("ann", {})), world.device("bob", **stored.get("bob", {}))
        bob.set_viewport_size({"width": 390, "height": 844})
        profile(ann, "ann"); profile(bob, "bob", private=private)
        ask(ann, "/people/bob/follow", "POST", follow=True); ask(bob, "/people/ann/follow", "POST", follow=True)
        return ann, bob
    return go


def test_a_playlist_made_together(pair):
    ann, bob = pair(ann={"playlists": [{"id": 1, "name": "Party", "at": 1, "songs": [song("One"), song("Two")]}]})
    ann.evaluate("location.hash = '#playlist-1'")
    ann.get_by_role("button", name="Share", exact=True).click()
    ann.get_by_role("button", name="Make it together with friends").click()
    view = ann.locator("#view-group")
    expect(view.locator("h2")).to_have_text("Party")
    view.get_by_role("button", name="Add bob").click()
    expect(view.locator(".faces li")).to_have_count(2)
    # Bob sees a dot, opens it, and adds a song from elsewhere in the app.
    bob.reload()
    expect(bob.locator("nav a.news")).to_have_count(1)
    bob.evaluate("location.hash = '#library'"); bob.locator(".tabs label", has_text="Playlists").click()
    grouped = bob.locator(".grouped")
    expect(grouped.locator(".new")).to_have_count(1)
    expect(bob.locator("nav a.news")).to_have_count(0)
    shot(bob, "grouped-phone")
    bob.evaluate("s => dispatchEvent(new CustomEvent('addsong', { detail: s }))", song("Three"))
    bob.locator("#sheet").get_by_role("button", name=re.compile("Party")).click()
    expect(bob.locator("#toast")).to_contain_text('Added to "Party"')
    grouped.locator(".covers .open").last.click()
    theirs = bob.locator("#view-group")
    expect(theirs.locator(".rows .open")).to_have_count(3)
    expect(theirs).to_contain_text("added by @bob")
    expect(theirs.get_by_role("button", name="Take One out")).to_have_count(0)
    shot(bob, "group-phone")
    # Ann has the page open, and the song shows up there.
    expect(view.locator(".rows .open")).to_have_count(3, timeout=25000)
    shot(ann, "group")
    view.get_by_role("button", name="Take Three out").click()
    expect(view.locator(".rows .open")).to_have_count(2)
    view.get_by_role("button", name="Edit").click(); view.get_by_label("Playlist name").fill("Big party"); view.get_by_role("button", name="Done").click()
    expect(view.locator("h2")).to_have_text("Big party")
    theirs.get_by_role("button", name="Leave").click(); bob.locator("#sheet").get_by_role("button", name="Leave", exact=True).click()
    expect(bob.locator(".grouped .covers li")).to_have_count(1)
    # A new one from the Library.
    bob.get_by_role("button", name="New one with friends").click()
    bob.locator("#group-name").fill("Mine"); bob.get_by_role("button", name="Create").click()
    expect(theirs).to_contain_text("No songs yet")
    assert ann.problems == [] and bob.problems == []


def play(page, one):
    page.evaluate("s => dispatchEvent(new CustomEvent('playfrom', { detail: { song: s, list: [s] } }))", one)


def quiet(page):
    """Previews from a stand-in, so nothing leaves the test."""
    from .test_playlists import sound
    from .test_together_browser import part
    page.route("https://audio-ssl.itunes.apple.com/**", lambda r: part(r, sound(60)))
    page.evaluate("localStorage.setItem('settings', JSON.stringify({ playWith: 'preview' }))"); page.reload()
    expect(page.locator("#profile .who")).to_be_visible()


def test_joining_a_friend_and_reacting(pair):
    ann, bob = pair(private=True)
    quiet(ann); quiet(bob)
    play(ann, song("One"))
    ann.evaluate("location.hash = '#together'")
    expect(ann.get_by_label("Show it to my friends")).to_be_checked()
    ann.get_by_role("button", name="Start with what's playing").click()
    bob.evaluate("location.hash = '#chat'"); bob.locator("#view-chat .tabs label", has_text="Friends").click()
    friends = bob.locator(".friends")
    expect(friends).to_contain_text("Listening to One by Ann")
    shot(bob, "friend-listening-phone")
    friends.get_by_role("link", name="Join").click()
    bob.get_by_role("button", name="Join").click()
    expect(ann.locator("#view-together .faces li")).to_have_count(2, timeout=10000)
    bob.locator("#view-together").get_by_role("button", name="Fire").click()
    expect(bob.locator("#reactions > span")).to_contain_text("@bob")
    expect(ann.locator("#reactions > span")).to_contain_text("🔥", timeout=8000)
    shot(ann, "reaction")
    expect(ann.locator("#reactions > span")).to_have_count(0, timeout=8000)
    ann.wait_for_timeout(3500)
    assert ann.locator("#reactions > span").count() == 0  # shown once
    # Hidden from friends, for those in it nothing changes.
    expect(bob.get_by_label("Show it to my friends")).to_have_count(0)
    ann.get_by_label("Show it to my friends").uncheck()
    ann.wait_for_timeout(500)
    bob.evaluate("location.hash = '#chat'")
    expect(friends).to_contain_text("@ann")
    expect(friends).not_to_contain_text("Listening to")
    assert ann.evaluate("JSON.parse(localStorage.settings).openSession") is False
    assert ann.problems == [] and bob.problems == []


def test_friends_songs_and_match(pair):
    mine = lambda *t: [{**entry(x, 1700000000000 + i), "song": song(x, "Abba")} for i, x in enumerate(t)]
    ann, bob = pair(ann={"found_songs": mine("A", "B", "C", "D", "E", "F")}, bob={"found_songs": mine("A", "B", "X", "Y", "Z")})
    from .test_accounts_browser import save
    save(ann); save(bob)
    bob.evaluate("location.hash = '#discover'")
    shelf = bob.locator("#friendsongs")
    expect(shelf.locator("li b")).to_have_text(["F", "E", "D", "C"])  # not the ones bob has
    expect(shelf).to_contain_text("@ann")
    shelf.scroll_into_view_if_needed(); shot(bob, "friendsongs-phone")
    bob.evaluate("location.hash = '#person-ann'")
    bob.get_by_role("link", name="Music match").click()
    view = bob.locator("#view-match")
    expect(view.locator("strong")).to_have_text(re.compile(r"^\d+%$"))
    expect(view).to_contain_text("2 songs in common")
    shot(bob, "match-phone")
    view.get_by_role("button", name="Save to my playlists").click()
    from .test_import import names
    assert sorted(names(bob)["bob and ann"]) == list("ABCDEFXYZ")
    view.get_by_role("button", name="Make it together").click()
    expect(bob.locator("#view-group .faces li")).to_have_count(2)
    ann.evaluate("location.hash = '#match-bob'"); shot(ann, "match")
    ann.evaluate("location.hash = '#settings'"); ann.get_by_label("Private profile").check()
    expect(ann.locator("#profile .who")).to_contain_text("Private")
    bob.evaluate("location.hash = '#match-ann'")
    expect(view).to_contain_text("private")
    bob.evaluate("location.hash = '#discover'")
    expect(shelf).to_be_empty()
    assert ann.problems == [] and bob.problems == []


def test_chatting(pair):
    """Words, a song and a session, all from a chat opened on a profile."""
    ann, bob = pair()
    quiet(ann); quiet(bob)
    ann.route("**/api/search?**", lambda r: r.fulfill(json={"songs": [song("Found")]}))
    ann.evaluate("location.hash = '#person-bob'")
    ann.get_by_role("button", name="Message", exact=True).click()
    a, b = ann.locator("#view-message"), bob.locator("#view-message")
    expect(a).to_contain_text("Nothing here yet")
    ann.get_by_label("Your message").fill("Hi <b>Bob</b>"); ann.keyboard.press("Enter")
    expect(a.locator(".said")).to_have_text(["Hi <b>Bob</b>"])
    expect(ann.get_by_label("Your message")).to_have_value("")
    # Bob sees a dot and finds it in Chat.
    bob.reload(); expect(bob.locator("nav a.news[href='#chat']")).to_have_count(1)
    bob.evaluate("location.hash = '#chat'")
    expect(bob.locator(".chats li")).to_contain_text("1 new"); shot(bob, "chats-phone")
    bob.locator(".chats a").click()
    expect(b.locator(".said")).to_have_count(1); expect(bob.locator("nav a.news")).to_have_count(0)
    b.get_by_label("Your message").fill("Hello!"); b.get_by_role("button", name="Send", exact=True).click()
    expect(a.locator(".said")).to_have_count(2, timeout=9000)
    # A song.
    a.get_by_role("button", name="Send a song").click()
    ann.locator("#send-words").fill("fo"); ann.locator("#sheet").get_by_role("button", name="Search").click()
    ann.locator("#sheet .songitem").click()
    expect(a.locator(".said.song")).to_contain_text("Found")
    expect(b.locator(".said.song")).to_contain_text("Found", timeout=9000)
    # Nothing is playing, so a song is picked first.
    a.get_by_role("button", name="Listen together").click()
    ann.locator("#send-words").fill("fo"); ann.locator("#sheet").get_by_role("button", name="Search").click()
    ann.locator("#sheet .songitem").click()
    expect(a).to_contain_text("You're listening together")
    b.get_by_role("button", name="Join").click(timeout=9000)
    expect(b).to_contain_text("You're listening together")
    expect(bob.locator("#player")).to_contain_text("Found")
    bob.wait_for_timeout(800); shot(bob, "message-phone"); shot(ann, "message")
    # Reactions, on words and on a song.
    b.get_by_role("button", name="React to: Hi <b>Bob</b>").click(); b.get_by_role("button", name="Love it").click()
    expect(b.locator(".chip.own")).to_have_text("❤️"); expect(a.locator(".chip")).to_have_text("❤️", timeout=9000)
    a.get_by_role("button", name="React to: Found by").click(); shot(ann, "react"); a.get_by_role("button", name="Fire").click()
    expect(b.locator(".chip")).to_have_text(["❤️", "🔥"], timeout=9000)
    b.get_by_role("button", name="Fire, from @ann").click(); expect(b.locator(".chip.own")).to_have_text(["❤️", "🔥2"])
    b.get_by_role("button", name="React to: Hi <b>Bob</b>").click(); bob.wait_for_timeout(300); shot(bob, "react-phone")
    assert bob.evaluate("document.documentElement.scrollWidth <= innerWidth")
    b.get_by_role("group", name="React").get_by_role("button", name="Love it").click(); expect(b.locator(".chip")).to_have_text(["🔥2"]); expect(a.locator(".chip")).to_have_text(["🔥2"], timeout=9000)
    a.get_by_role("button", name="Take back: Hi <b>Bob</b>").click(); ann.get_by_role("button", name="Take it back").click()
    expect(b.locator(".said")).to_have_count(3, timeout=9000)
    bob.evaluate("location.hash = '#chat'"); bob.wait_for_timeout(500); shot(bob, "friends-message-phone")
    assert ann.problems == [] and bob.problems == []


def test_a_request(world):  # noqa: F811
    ann, bob = world.device("ann"), world.device("bob")
    profile(ann, "ann"); profile(bob, "bob")
    ann.evaluate("location.hash = '#person-bob'")
    expect(ann.get_by_role("button", name="Follow bob")).to_be_visible()
    expect(ann.get_by_role("button", name="Message", exact=True)).to_be_hidden()
    ann.get_by_role("button", name="Follow bob").click()
    ann.get_by_role("button", name="Message", exact=True).click()
    a, b = ann.locator("#view-message"), bob.locator("#view-message")
    for n in range(4):
        ann.get_by_label("Your message").fill(f"Number {n}"); ann.keyboard.press("Enter")
        if n < 3: expect(a.locator(".said")).to_have_count(n + 1)
    expect(ann.locator("#toast")).to_contain_text("once @bob accepts")
    expect(ann.get_by_label("Your message")).to_have_value("Number 3")
    expect(a).to_contain_text("arrived as a request")
    bob.reload(); expect(bob.locator("#toast")).to_contain_text("new message"); bob.locator("#toast a").click()
    expect(bob.locator(".friends")).to_contain_text("Requests")
    bob.locator(".chats a").click(); expect(b).to_contain_text("would like to chat"); bob.wait_for_timeout(600); shot(bob, "request")
    b.get_by_role("button", name="Accept").click()
    expect(b).not_to_contain_text("would like to chat")
    expect(a).not_to_contain_text("arrived as a request", timeout=9000)
    assert [p for p in ann.problems if "409" not in p] == [] and bob.problems == []


# A browser's own notification service can't be reached here, so its address is made up. Everything after that is real.
SUBSCRIBE = """(keys) => { let on = null;
  const sub = (o) => ({ options: { applicationServerKey: o.applicationServerKey.buffer }, toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/bob', keys }), unsubscribe: async () => { on = null; return true; } });
  PushManager.prototype.subscribe = async function (o) { if (!o.userVisibleOnly || o.applicationServerKey.length !== 65) throw new Error('bad'); return (on = sub(o)); };
  PushManager.prototype.getSubscription = async () => on; }"""


def test_notifications(pair, world):  # noqa: F811
    from cryptography.hazmat.primitives.asymmetric import ec
    from app.push import b64, point
    from .test_push import AUTH, opened
    ann, bob = pair(); quiet(ann)
    phone = ec.generate_private_key(ec.SECP256R1())
    keys = {"p256dh": b64(point(phone)), "auth": AUTH}
    bob.context.grant_permissions(["notifications"], origin=world.url)
    bob.add_init_script(f"({SUBSCRIBE})({json.dumps(keys)})"); bob.reload()
    cdp, seen = bob.context.new_cdp_session(bob), []
    cdp.on("ServiceWorker.workerRegistrationUpdated", lambda e: seen.extend(r["registrationId"] for r in e["registrations"] if not r["isDeleted"]))
    cdp.send("ServiceWorker.enable")
    shown = lambda: bob.evaluate("navigator.serviceWorker.ready.then(r => r.getNotifications()).then(l => l.map(n => [n.title, n.body, n.tag]))")

    def deliver():
        cdp.send("ServiceWorker.deliverPushMessage", {"origin": world.url, "registrationId": seen[-1], "data": opened(world.pushed[-1].content, phone).decode()})
        bob.wait_for_timeout(700)
    bob.evaluate("location.hash = '#chat'"); bob.locator("#view-chat label", has_text="Friends").click()
    expect(bob.locator(".offer")).to_contain_text("Know about messages and friend requests"); bob.wait_for_timeout(500); shot(bob, "notify-offer")
    bob.evaluate("location.hash = '#settings'")
    panel = bob.locator("#notifications")
    panel.get_by_role("button", name="Turn on notifications").click()
    expect(panel).to_contain_text("On for this device"); panel.scroll_into_view_if_needed(); shot(bob, "notify-panel")
    panel.get_by_role("button", name="Send a test").click(); expect(bob.locator("#toast")).to_contain_text("Sent")
    deliver(); assert shown() == [["Listen", "Notifications work on this device.", "test"]]
    bob.evaluate("navigator.serviceWorker.ready.then(r => r.getNotifications()).then(l => l.forEach(n => n.close()))")
    # Listen is closed: the message shows, and a newer one takes its place.
    bob.goto("about:blank")
    for words in ("Hi Bob", "Are you there?"):
        ask(ann, "/chats/bob", "POST", kind="text", text=words); deliver()
    bob.goto(f"{world.url}/#settings")
    assert shown() == [["@ann", "Are you there?", "chat-ann"]]
    # Opening it leads to the chat, and clears it.
    bob.evaluate("navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: '/#message-ann' } }))")
    expect(bob.locator("#view-message .said")).to_have_text(["Hi Bob", "Are you there?"])
    bob.wait_for_timeout(400); assert shown() == []
    # In front, the chat shows the message at once.
    ask(ann, "/chats/bob", "POST", kind="text", text="Three"); before = len(world.pushed); deliver()
    expect(bob.locator("#view-message .said")).to_have_count(3, timeout=2500)
    # It stays on after opening Listen again, and ends with signing out.
    bob.evaluate("location.hash = '#settings'"); bob.reload(); expect(panel).to_contain_text("On for this device")
    panel.get_by_role("button", name="Turn off").click(); expect(panel.get_by_role("button", name="Turn on notifications")).to_be_visible()
    ask(ann, "/chats/bob", "POST", kind="text", text="Four"); assert len(world.pushed) == before
    panel.get_by_role("button", name="Turn on notifications").click(); expect(panel).to_contain_text("On for this device")
    bob.get_by_role("button", name="Sign out").click(); expect(panel).to_be_hidden()
    bob.wait_for_timeout(500); assert bob.evaluate("JSON.parse(localStorage.settings).notify") is False
    ask(ann, "/chats/bob", "POST", kind="text", text="Five"); assert len(world.pushed) == before
    assert ann.problems == [] and bob.problems == []


def test_friend_requests(world):  # noqa: F811
    ann, bob = world.device("ann"), world.device("bob")
    bob.set_viewport_size({"width": 390, "height": 844})
    profile(ann, "ann"); profile(bob, "bob")
    ann.evaluate("location.hash = '#person-bob'")
    add = lambda: ann.get_by_role("button", name="Add as a friend: bob")
    add().click(); expect(ann.locator("#toast")).to_contain_text("Friend request sent to @bob")
    ann.get_by_role("button", name="Take back the friend request to bob").click(); add().click()
    expect(ann.get_by_role("button", name="Take back")).to_have_text("Requested"); shot(ann, "asked")
    # Bob sees it when he opens Listen, and in Chat.
    bob.reload(); expect(bob.locator("#toast")).to_contain_text("You have a friend request"); expect(bob.locator("nav a.news[href='#chat']")).to_have_count(1)
    bob.locator("#toast a").click()
    row = bob.locator(".friends section", has_text="Friend requests (1)"); expect(row).to_contain_text("@ann"); bob.wait_for_timeout(600); shot(bob, "asks-phone")
    assert bob.evaluate("document.documentElement.scrollWidth <= innerWidth")
    row.get_by_role("button", name="Ignore").click()
    expect(row).to_have_count(0); expect(bob.locator("nav a.news")).to_have_count(0)
    bob.evaluate("location.hash = '#person-ann'"); bob.get_by_role("button", name="Add as a friend: ann").click()
    expect(bob.locator("#toast")).to_contain_text("You and @ann are friends now"); expect(bob.get_by_role("button", name="Friends with ann")).to_be_visible()
    bob.wait_for_timeout(400); shot(bob, "friend-phone")
    bob.get_by_role("button", name="Friends with ann").click(); bob.get_by_role("button", name="Remove friend").click()
    expect(bob.get_by_role("button", name="Add as a friend: ann")).to_be_visible()
    # Accepting on her page, which is where a notification leads.
    ann.reload(); add().click(); bob.reload()
    bob.get_by_role("button", name="Accept the friend request from ann").click()
    expect(bob.get_by_role("button", name="Message", exact=True)).to_be_visible()
    expect(bob.locator("nav a.news")).to_have_count(0)
    ann.reload(); expect(ann.get_by_role("button", name="Friends with bob")).to_be_visible()
    assert ann.problems == [] and bob.problems == []
