// Podcasts: shows from Apple's directory, and their episodes, which play straight from each show's own host.
import { $, el, art, icon, button, playArt, arrive, backButton, songRow, queueButton, toast, failed } from "./ui.js";
import { playSongs, queueSong, current, isPlaying } from "./player.js";
import { sheet, item } from "./playlists.js";
import { podcast, podcastSearch, podcastTop } from "./api.js";
import { chartCountry } from "./views.js";
import * as store from "./store.js";

// Apple's numbers for podcast topics.
const TOPICS = [[0, "Popular"], [1310, "Music"], [1303, "Comedy"], [1489, "News"], [1488, "True crime"], [1324, "Society"], [1545, "Sports"], [1512, "Health"], [1304, "Education"], [1533, "Science"], [1487, "History"],
  [1321, "Business"], [1318, "Technology"], [1309, "TV and film"], [1483, "Fiction"], [1301, "Arts"], [1305, "Kids and family"], [1314, "Religion"]];
const last = { topic: 0, q: "" };

const long = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} hr ${Math.round((s % 3600) / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`);
const day = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) }); };
/** An episode the way the player takes it. */
const playable = (e, show) => ({ title: e.title, artist: show.name, art_url: e.art_url ?? show.art_url, seconds: e.seconds, preview_url: new URL(e.url).href, episode: e.id, show: show.id, date: e.date, about: e.about });

async function playShow(id) {
  try { const show = await podcast(id, chartCountry()); show.episodes.length ? playSongs(show.episodes.map((e) => playable(e, show))) : toast("This show has no episodes that play here."); } catch (e) { toast(e instanceof TypeError || e.name === "TimeoutError" ? "Couldn't reach the server. Check your connection." : e.message); }
}
const card = (s) => el("li", {}, playArt({ title: s.name, art_url: s.art_url }, { label: `the newest episode of ${s.name}`, click: () => playShow(s.id) }),
  el("a", { className: "open", href: `#podcast-${s.id}` }, el("b", {}, s.name), el("span", { className: "soft" }, s.by)));
function episodeRow(song) {
  const at = store.episodeAt(song.episode), left = at && song.seconds ? Math.max(1, song.seconds - at.time) : 0;
  const note = [day(song.date), left ? `${long(left)} left` : song.seconds && long(song.seconds), !at && store.heardEpisode(song.episode) && "played"].filter(Boolean).join(", ");
  const row = songRow(song, () => episodeMenu(song), { extra: el("div", { className: "moves" }, queueButton(song), el("button", { type: "button", className: "round", "aria-label": `More for ${song.title}`, on: { click: () => episodeMenu(song) } }, icon("more"))) });
  row.classList.add("episode");
  row.querySelector(".open .soft").textContent = note;
  if (left) { const bar = el("i"); bar.style.width = `${Math.min(100, (at.time / song.seconds) * 100)}%`; row.querySelector(".open > span").append(el("span", { className: "meter" }, bar)); }
  return row;
}

/** What an episode is about, and what can be done with it. */
export function episodeMenu(song) {
  const done = (fn) => () => { $("sheet").close(); fn(); }, at = store.episodeAt(song.episode), heard = store.heardEpisode(song.episode);
  sheet(song.title, el("p", { className: "soft" }, [song.artist, day(song.date), song.seconds && long(song.seconds)].filter(Boolean).join(", ")),
    item("play", at ? "Carry on" : "Play", done(() => playSongs([song]))),
    at && item("repeat", "Play from the start", done(() => { store.forgetEpisode(song.episode); playSongs([song]); })),
    item("next", "Play next", done(() => queueSong(song, true))), item("queue", "Add to queue", done(() => queueSong(song, false))),
    item("check", heard && !at ? "Mark as not played" : "Mark as played", done(() => { heard && !at ? store.forgetEpisode(song.episode) : store.finishEpisode(song); again(); })),
    item("list", "See the show", () => { const to = `#podcast-${song.show}`; if (location.hash === to) $("sheet").close(); else location.hash = to; }),
    song.about && el("p", { className: "abouttext" }, song.about));
}
const again = () => { const root = $(`view-${document.body.dataset.view}`); if (["podcast", "podcasts"].includes(document.body.dataset.view)) root.redraw?.(); };
let was = null; // rows show how far an episode is, so they're drawn again when one stops or changes
addEventListener("soundchange", () => { const now = current()?.episode ? `${current().episode} ${isPlaying()}` : ""; if (now !== was) { was = now; again(); } });

// ---- a row on Discover ----
export function podcastShelf(country) {
  const box = el("div", { id: "podcastshelf" });
  podcastTop(country).then(({ shows }) => shows.length && box.replaceChildren(el("section", { className: "shelf podcasts" }, el("div", { className: "parthead" }, el("h2", {}, "Podcasts"), el("a", { href: "#podcasts", className: "textlink" }, "See all podcasts")),
    el("ul", {}, [...store.shows().slice(0, 4), ...shows.filter((s) => !store.followsShow(s.id))].slice(0, 16).map(card)))), () => {
    box.replaceChildren(el("section", { className: "shelf podcasts" }, el("h2", {}, "Podcasts"), el("a", { href: "#podcasts", className: "textlink" }, "Browse podcasts")));
  });
  return box;
}

// ---- all of them ----
export function showPodcasts(root, country, { back }) {
  const list = el("div", { "aria-live": "polite" }), own = el("div");
  const input = el("input", { type: "search", id: "podcast-words", placeholder: "Search for a podcast", "aria-label": "Search for a podcast", value: last.q, maxLength: 200 });
  const fill = async () => {
    const turn = (list.turn = Symbol()), { q, topic } = last;
    topics.hidden = !!q; own.hidden = !!q;
    list.replaceChildren(el("p", { className: "soft" }, "Loading…"));
    try {
      const { shows } = await (q ? podcastSearch(q, country) : podcastTop(country, topic));
      if (list.turn !== turn) return;
      arrive();
      list.replaceChildren(el("h3", {}, q ? `Results for "${q}"` : topic ? TOPICS.find(([n]) => n === topic)[1] : "Popular right now"), shows.length ? el("ul", { className: "covers" }, shows.map(card)) : el("p", {}, q ? "No podcast found. Check the spelling or use fewer words." : "No shows here today."));
    } catch (e) { if (list.turn === turn) list.replaceChildren(failed(e, fill)); }
  };
  const mine = () => {
    const going = store.startedEpisodes().slice(0, 6), shows = store.shows();
    own.replaceChildren(...[going.length > 0 && el("section", { className: "part" }, el("h3", {}, "Carry on listening"), el("ul", { className: "rows wide" }, going.map(episodeRow))),
      shows.length > 0 && el("section", { className: "part" }, el("h3", {}, "Shows you follow"), el("ul", { className: "covers" }, shows.map(card)))].filter(Boolean));
  };
  const topics = el("div", { className: "ideas topics", role: "radiogroup", "aria-label": "Topic" }, TOPICS.map(([n, name]) => el("label", {}, el("input", { type: "radio", name: "topic", checked: last.topic === n, on: { change: () => { last.topic = n; fill(); } } }), el("span", {}, name))));
  root.redraw = mine;
  root.replaceChildren(backButton(back), el("h2", { className: "title", tabIndex: -1 }, "Podcasts"),
    el("form", { className: "bar", role: "search", on: { submit: (e) => { e.preventDefault(); last.q = input.value.trim(); fill(); } } }, input, el("button", { className: "solid" }, "Search")), own, el("section", { className: "part" }, topics, list));
  input.addEventListener("input", () => { if (!input.value && last.q) { last.q = ""; fill(); } });
  mine(); fill();
}

// ---- one show ----
export async function showPodcast(root, id, { back }) {
  const turn = (root.turn = Symbol());
  root.redraw = null;
  root.replaceChildren(backButton(back), el("p", { className: "soft" }, "Loading…"));
  let show;
  try { show = await podcast(id, chartCountry()); } catch (e) { if (root.turn === turn) root.replaceChildren(backButton(back), failed(e, () => showPodcast(root, id, { back }))); return; }
  if (root.turn !== turn) return;
  const songs = show.episodes.map((e) => playable(e, show)), rows = el("div"), follow = el("button", { type: "button", on: { click: () => { const on = store.followShow(show); draw(); toast(on ? `You follow ${show.name}. It's at the top of Podcasts.` : `You don't follow ${show.name} any more.`); } } });
  let most = 30, words = "";
  const draw = () => {
    const on = store.followsShow(show.id), found = songs.filter((s) => `${s.title} ${s.about}`.toLowerCase().includes(words));
    follow.className = on ? "outline" : "solid"; follow.textContent = on ? "Following" : "Follow show"; follow.setAttribute("aria-pressed", String(on));
    const held = rows.contains(document.activeElement) ? document.activeElement.getAttribute("aria-label") : null;
    rows.replaceChildren(found.length ? el("ol", { className: "rows episodes" }, found.slice(0, most).map(episodeRow)) : el("p", { className: "soft" }, songs.length ? "No episodes match." : "This show has no episodes that play here."),
      found.length > most ? button("Show more", () => { most += 30; draw(); }, "outline") : "");
    if (held) [...rows.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === held)?.focus({ preventScroll: true });
  };
  const input = el("input", { type: "search", id: "episode-words", placeholder: "Search the episodes", "aria-label": "Search the episodes", on: { input: () => { words = input.value.trim().toLowerCase(); draw(); } } });
  draw();
  root.redraw = draw;
  arrive();
  const going = songs.find((s) => store.episodeAt(s.episode));
  root.replaceChildren(backButton(back), el("div", { className: "playlisthead" }, playArt({ title: show.name, art_url: show.art_url }, { label: `the newest episode of ${show.name}`, cover: el("div", { className: "mosaic" }, art({ title: show.name, art_url: show.art_url })), click: () => playSongs(songs) }), el("div", { className: "about" },
    el("h2", { tabIndex: -1 }, show.name), el("p", { className: "soft" }, [show.by, show.genre].filter(Boolean).join(", ")),
    el("div", { className: "playbuttons" }, songs.length > 0 && el("button", { type: "button", className: "outline", on: { click: () => playSongs(songs, going ? songs.indexOf(going) : 0) } }, icon("play"), going ? "Carry on" : "Play newest"), follow))),
    el("section", { className: "part" }, el("h3", {}, "Episodes"), songs.length > 10 && el("div", { className: "bar" }, input), rows,
      show.link && el("p", { className: "soft small" }, "Listen shows up to 100 of the newest episodes. ", el("a", { href: show.link, target: "_blank", rel: "noopener noreferrer" }, "See this show on Apple Podcasts"))));
}
