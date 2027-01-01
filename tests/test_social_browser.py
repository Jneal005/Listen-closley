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
