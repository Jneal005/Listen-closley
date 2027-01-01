"""Podcasts: what the server makes of Apple's directory, and the screens in a real browser."""
import pytest

from .test_accounts_browser import shot
from .test_browser import open_page, site, sync_api  # noqa: F401
from .test_files import until
from .test_playlists import page, song, sound  # noqa: F401
from .test_together_browser import part

expect = sync_api.expect


def feed(number, name):
    return {"im:name": {"label": name}, "im:artist": {"label": "Ann"}, "id": {"attributes": {"im:id": str(number)}}, "im:image": [{"label": "https://is1-ssl.mzstatic.com/a/55x55bb.png"}, {"label": "https://is1-ssl.mzstatic.com/a/170x170bb.png"}]}


def test_the_directory(make, net):
    net.replies["itunes.apple.com"] = {"feed": {"entry": [feed(1, "One"), feed(2, "Two")]}}
    c = make()
    assert [(s["id"], s["name"], s["by"]) for s in c.get("/api/podcasts?country=gb&genre=1310").json()["shows"]] == [(1, "One", "Ann"), (2, "Two", "Ann")]
    assert "/gb/rss/toppodcasts/limit=50/genre=1310/" in str(net.sent[0].url)
    net.replies["itunes.apple.com"] = {"feed": {}}
    assert c.get("/api/podcasts").json() == {"shows": []}
    about = {"kind": "podcast", "collectionId": 5, "collectionName": "Show", "artistName": "Ann", "artworkUrl100": "https://is1-ssl.mzstatic.com/a/100x100bb.jpg"}
    net.replies["itunes.apple.com"] = {"results": [about, {"kind": "podcast"}]}
    assert [s["name"] for s in c.get("/api/podcasts?q=sh").json()["shows"]] == ["Show"] and net.sent[-1].url.params["media"] == "podcast"
    ep = {"wrapperType": "podcastEpisode", "episodeContentType": "audio", "trackId": 9, "trackName": "E", "releaseDate": "2026-12-31T11:00:00Z", "trackTimeMillis": 61000, "episodeUrl": "http://host.example/e.mp3", "description": "<p>A &amp; B</p><script>x</script>" + " word" * 500}
    net.replies["itunes.apple.com"] = {"results": [about, ep, {**ep, "episodeContentType": "video"}, {**ep, "episodeUrl": "javascript:alert(1)"}, {**ep, "episodeUrl": None}]}
    got = c.get("/api/podcast?id=5").json()
    (e,) = got["episodes"]
    assert e["url"] == "https://host.example/e.mp3" and e["seconds"] == 61 and e["about"].startswith("A & B") and "<" not in e["about"] and len(e["about"]) <= 1201
    net.replies["itunes.apple.com"] = {"results": []}
    assert c.get("/api/podcast?id=5").status_code == 404 and c.get("/api/podcast?id=x").status_code == 422


@pytest.mark.browser
@pytest.mark.parametrize("phone", [True, False])
def test_listening(page, phone):  # noqa: F811
    page = page(phone=phone)
    shows = [{"id": i, "name": f"Show {i}", "by": "Ann", "art_url": None} for i in range(1, 9)]
    page.route("**/api/podcasts?**", lambda r: r.fulfill(json={"shows": [{"id": 50, "name": "Found", "by": "Bo", "art_url": None}] if "q=" in r.request.url else shows}))
    page.route("**/api/podcast?**", lambda r: r.fulfill(json={**shows[0], "genre": "Music", "link": "https://podcasts.apple.com/x", "episodes": [{"id": n, "title": f"Episode {n}, a long title about music and the people who make it", "date": "2026-12-20T00:00:00Z", "seconds": 300, "about": "All about it.", "art_url": None, "url": f"https://host.example/{n}.mp3"} for n in range(40, 0, -1)]}))
    page.route("**/api/charts?**", lambda r: r.fulfill(json={"songs": [song("Top")]}))
    page.route("https://host.example/**", lambda r: part(r, sound(300)))
    page.evaluate("location.hash = '#discover'")
    shelf = page.locator("#podcastshelf")
    expect(shelf.locator("li")).to_have_count(8)
    shelf.scroll_into_view_if_needed(); page.wait_for_timeout(600); shot(page, f"pod-shelf-{phone}")
    shelf.get_by_role("link", name="See all podcasts").click()
    every = page.locator("#view-podcasts")
    every.get_by_role("radio", name="Comedy").check(); expect(every.locator("h3").last).to_have_text("Comedy")
    page.wait_for_timeout(600); shot(page, f"pods-{phone}")
    page.locator("#podcast-words").fill("fo"); every.get_by_role("button", name="Search").click()
    expect(every.locator(".covers li")).to_have_count(1)
    page.locator("#podcast-words").fill(""); expect(every.locator(".covers li")).to_have_count(8)
    every.locator(".covers a").first.click()
    view = page.locator("#view-podcast")
    expect(view.locator(".episode")).to_have_count(30)
    view.get_by_role("button", name="Follow show").click()
    view.locator(".episode .play").nth(1).click()
    now = page.locator("#now")
    expect(now).to_contain_text("Episode 39"); expect(page.locator("body")).to_have_attribute("data-sound", "on")
    expect(now.locator(".keep")).to_have_count(0)
    if phone: page.get_by_role("button", name="Up next").click()
    expect(page.locator("#times")).to_contain_text("of 5:00")
    for _ in range(3): page.get_by_role("button", name="Forward 30 seconds").click()
    page.get_by_role("button", name="Back 15 seconds").click()
    page.wait_for_timeout(300); shot(page, f"pod-playing-{phone}")
    now.get_by_role("button", name="Pause", exact=True).click()
    if phone: page.get_by_role("button", name="Up next").click()
    expect(view.locator(".episode").nth(1)).to_contain_text("4 min left"); page.wait_for_timeout(300); shot(page, f"pod-show-{phone}")
    # After closing the app, it goes on from there.
    page.reload(); page.evaluate("location.hash = '#podcasts'")
    expect(every).to_contain_text("Carry on listening"); expect(every).to_contain_text("Shows you follow")
    every.locator(".episode .play").click()
    if phone: page.get_by_role("button", name="Up next").click()
    expect(page.locator("#times")).to_contain_text("1:1")
    page.locator("#seek").evaluate("s => { s.value = 99.5; s.dispatchEvent(new Event('input')); }")
    until(page, "JSON.parse(localStorage.episodes).heard.includes(39) && !JSON.parse(localStorage.episodes).going.length")
    # Not a song: nothing in the history, and it can't be taken into a session.
    assert page.evaluate("localStorage.history ?? ''") == ""
    assert page.problems == []
