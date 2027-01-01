// Library, charts, search and settings.
import { notifyPanel } from "./notify.js";
import { suggestionPanel } from "./suggestions.js";
import { updatePanel } from "./update.js";
import { addPanel } from "./install.js";
import { el, arrive, button, icon, songRow, moreButton, songButtons, tapPlays, albumGrid, undoable, toast, failed } from "./ui.js";
import { showFiles, filePicker, takeIn } from "./files.js";
import { playlistWall } from "./playlists.js";
import { playButtons } from "./player.js";
import { isLink, linkForm, showLink } from "./links.js";
import { showSearchResults } from "./catalog.js";
import { suggestBox } from "./suggest.js";
import { accountPanel } from "./account.js";
import { profilePanel, findPeople } from "./people.js";
import * as store from "./store.js";
import { topSongs } from "./api.js";

// ---- library ----
const look = { words: "", show: "all", sort: "new", tab: "songs" };
const TABS = { songs: "Songs", playlists: "Playlists", artists: "Artists", albums: "Albums", files: "Files", history: "History" };
/** Opens the Library at the person's own files. */
export const aimAtFiles = () => { look.tab = "files"; };

export function showLibrary(root, links) {
  const body = el("div", { className: "librarybody" });
  const adder = linkForm(() => { if (look.tab === "songs") fill(); });
  const fill = () => {
    adder.hidden = look.tab !== "songs";
    if (look.tab === "playlists") return playlistWall(body, links);
    if (look.tab === "files") return showFiles(body);
    if (look.tab === "history") return showHistory(body, links.openSong);
    if (look.tab === "songs") return showSongs(body, links.openSong);
    // Artists and albums of the songs in the library and in playlists.
    const songs = [...store.all().map((e) => e.song), ...store.playlists().flatMap((p) => p.songs)], groups = new Map();
    const artists = look.tab === "artists";
    for (const s of songs) {
      const name = artists ? s.artist : s.album, id = `${name}\n${artists ? "" : s.artist}`.toLowerCase();
      if (name && (artists || s.album_id)) groups.set(id, { ...(groups.get(id) ?? s), n: (groups.get(id)?.n ?? new Set()).add(store.songKey(s)) });
    }
    const list = [...groups.values()].sort((a, b) => (artists ? a.artist.localeCompare(b.artist) : a.album.localeCompare(b.album)));
    if (!list.length) return body.replaceChildren(el("div", { className: "panel" }, el("h3", {}, artists ? "No artists yet" : "No albums yet"), el("p", {}, "They show up here once you find a song or add one to a playlist.")));
    if (!artists) return body.replaceChildren(albumGrid(list.map((s) => ({ ...s, id: s.album_id, title: s.album.replace(/ - (Single|EP)$/, "") })), links.openAlbum, true));
    body.replaceChildren(el("ul", { className: "rows wide" }, list.map((s) => songRow({ ...s, title: s.artist, artist: `${s.n.size} ${s.n.size === 1 ? "song" : "songs"}` }, () => links.openArtist(s.artist_id ? { id: s.artist_id } : { name: s.artist }), { extra: false }))));
  };
  root.replaceChildren(el("div", { className: "parthead" }, el("h2", { className: "title" }, "Library"), el("div", { className: "playbuttons" }, filePicker("Add video or music files", (files) => { look.tab = "files"; showLibrary(root, links); takeIn(files); }), button("Import from Spotify or Apple Music", links.openImport, "outline"))),
    el("div", { className: "switch tabs", role: "radiogroup", "aria-label": "Show in library" }, Object.entries(TABS).map(([value, text]) =>
      el("label", {}, el("input", { type: "radio", name: "tab", value, checked: look.tab === value, on: { change: () => { look.tab = value; fill(); } } }), el("span", {}, text)))), adder, body);
  fill();
}

function showSongs(root, open) {
  const list = store.all();
  if (!list.length) {
    root.replaceChildren(
      el("div", { className: "panel" }, el("h3", {}, "No songs yet"), el("p", {}, "Every song you find is saved here, on this device only. You can also paste a YouTube link above."),
        el("a", { href: "#listen", className: "solid" }, "Find a song")));
    return;
  }
  const rows = el("div");
  let room = 200;
  const chip = (value, text) => el("label", {}, el("input", { type: "radio", name: "show", value, checked: look.show === value, on: { change: () => { look.show = value; fill(); } } }), el("span", {}, text));
  const counts = {};
  for (const e of list) counts[e.song.artist] = (counts[e.song.artist] ?? 0) + 1;
  const [artist, most] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];

  function fill() {
    const words = look.words.trim().toLowerCase();
    const found = store.all().filter((e) => (look.show === "all" || e.fav) && `${e.song.title} ${e.song.artist} ${e.song.album ?? ""}`.toLowerCase().includes(words));
    const by = (k) => (a, b) => a.song[k].localeCompare(b.song[k]);
    if (look.sort !== "new") found.sort(by(look.sort));
    const groups = new Map();
    for (const e of found.slice(0, room)) {
      const g = look.sort === "new" ? dayName(e.at) : look.sort === "artist" ? e.song.artist : "";
      groups.has(g) ? groups.get(g).push(e) : groups.set(g, [e]);
    }
    rows.replaceChildren(...[...groups].map(([name, entries]) => el("section", {}, name && el("h3", {}, name),
      el("ul", { className: "rows wide" }, entries.map((e) => songRow(e.song, open, { extra: el("div", { className: "moves" }, heart(e), songButtons(e.song)) }))))));
    if (found.length > room) rows.append(button("Show more", () => { room += 400; fill(); }, "outline"));
    if (!found.length) rows.replaceChildren(el("p", { className: "soft" }, look.show === "fav" && !words ? "No favorites yet. Press the heart next to a song to add it." : "No songs match."));
  }
  function heart(e) {
    const b = el("button", { type: "button", className: "round", "aria-pressed": String(!!e.fav), "aria-label": `Favorite ${e.song.title}`, on: { click: () => {
      e.fav = !e.fav; store.change(e.song, () => ({ fav: e.fav }));
      if (look.show === "fav") fill(); else b.setAttribute("aria-pressed", String(e.fav));
    } } }, icon("heart"));
    return b;
  }
  root.replaceChildren(
    el("p", { className: "soft" }, `${list.length} ${list.length === 1 ? "song" : "songs"}${most > 1 ? `, ${most} of them by ${artist}` : ""}.`),
    el("div", { className: "bar" },
      el("input", { type: "search", id: "library-words", placeholder: "Search your songs", "aria-label": "Search your songs", value: look.words, on: { input: (ev) => { look.words = ev.target.value; room = 200; fill(); } } }),
      el("div", { className: "switch", role: "radiogroup", "aria-label": "Show" }, chip("all", "All"), chip("fav", "Favorites")),
      select("Sort by", [["new", "Newest first"], ["title", "Title"], ["artist", "Artist"]], look.sort, (v) => { look.sort = v; fill(); })),
    rows,
    el("div", { className: "row" }, button("Save list as a file", () => exportList(list), "quiet"),
      button("Delete all", () => { const before = store.all(); store.save([]); showSongs(root, open); undoable("All songs deleted.", () => { store.save(before); showSongs(root, open); }); }, "quiet")));
  fill();
}

// ---- history ----
const clock = (at) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
function fullDay(at) {
  const name = dayName(at), date = new Date(at), near = name === "Today" || name === "Yesterday";
  return `${near ? name : date.toLocaleDateString(undefined, { weekday: "long" })}, ${date.toLocaleDateString(undefined, { month: "long", day: "numeric", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" })}`;
}
let renew = null; // redraws the history while it's on screen

function showHistory(root, open) {
  let words = "", most = 100;
  const head = el("p", { className: "soft" }), rows = el("div");
  const input = el("input", { type: "search", id: "history-words", placeholder: "Search your history", "aria-label": "Search your history", on: { input: () => { words = input.value.trim().toLowerCase(); most = 100; fill(); } } });
  const undo = (before) => () => store.restorePlays(before);
  const clear = button("Clear history", () => { const before = store.playsBackup(); store.forgetPlayed(); undoable("History cleared.", undo(before)); }, "outline");
  const bar = el("div", { className: "bar" }, input, clear);
  function fill() {
    const all = store.history(), found = all.filter((e) => `${e.song.title} ${e.song.artist} ${e.song.album ?? ""}`.toLowerCase().includes(words)), days = new Map();
    const songs = new Set(all.map((e) => store.songKey(e.song))).size;
    head.textContent = `${all.length} ${all.length === 1 ? "play" : "plays"} of ${songs} ${songs === 1 ? "song" : "songs"}. Kept in this browser only.`;
    head.hidden = bar.hidden = !all.length;
    if (!all.length) return rows.replaceChildren(el("div", { className: "panel" }, el("h3", {}, "Nothing played yet"), el("p", {}, "Every song you play in the app shows up here, with the date and time.")));
    for (const e of found.slice(0, most)) { const d = fullDay(e.at); days.set(d, [...(days.get(d) ?? []), e]); }
    rows.replaceChildren(...[...days].map(([day, plays]) => el("section", {}, el("h3", {}, day), el("ul", { className: "rows wide" }, plays.map((e) => songRow(e.song, open, { when: clock(e.at), extra:
      el("div", { className: "moves" }, moreButton(e.song), el("button", { type: "button", className: "round", "aria-label": `Remove ${e.song.title}, ${clock(e.at)}, from history`, on: { click: () => {
        const before = store.playsBackup(); store.forgetPlay(e.at); undoable(`"${e.song.title}" removed from history.`, undo(before));
      } } }, icon("close"))) }))))));
    if (!found.length) rows.replaceChildren(el("p", { className: "soft" }, "No plays match."));
    if (found.length > most) rows.append(button("Show more", () => { most += 200; fill(); }, "outline"));
  }
  renew = () => {
    const at = [...rows.querySelectorAll(".play")].indexOf(document.activeElement), before = rows.querySelectorAll(".play").length;
    fill();
    const now = rows.querySelectorAll(".play");
    if (at >= 0) now[at + Math.max(0, now.length - before)]?.focus({ preventScroll: true });
  };
  root.replaceChildren(head, bar, rows);
  fill();
}
addEventListener("historychange", () => { if (look.tab === "history" && document.body.dataset.view === "library") renew?.(); });

function dayName(at) {
  const day = (d) => new Date(d).setHours(0, 0, 0, 0), ago = Math.round((day(Date.now()) - day(at)) / 864e5);
  return ago === 0 ? "Today" : ago === 1 ? "Yesterday" : new Date(at).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

function exportList(list) {
  // A leading apostrophe stops spreadsheets from running a title as a formula.
  const cell = (v) => `"${String(v ?? "").replace(/^[=+\-@]/, "'$&").replaceAll('"', '""')}"`;
  const lines = [["Title", "Artist", "Album", "Year", "Favorite", "Found on"], ...list.map((e) => [e.song.title, e.song.artist, e.song.album, e.song.year, e.fav ? "yes" : "", new Date(e.at).toLocaleString()])];
  const url = URL.createObjectURL(new Blob(["\ufeff", lines.map((l) => l.map(cell).join(",")).join("\r\n")], { type: "text/csv" }));
  el("a", { href: url, download: "my-songs.csv" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---- charts ----
const COUNTRIES = ["us", "gb", "ca", "au", "ie", "nz", "za", "ng", "gh", "ke", "jm", "in", "ph", "de", "fr", "es", "it", "nl", "se", "br", "mx", "co", "jp", "kr"];
const places = new Intl.DisplayNames(undefined, { type: "region" });

export function chartCountry() {
  const local = (navigator.language.split("-")[1] ?? "").toLowerCase();
  return store.settings.country || (COUNTRIES.includes(local) ? local : "us");
}
export async function showCharts(root, open) {
  const country = chartCountry();
  const body = el("div", { "aria-live": "polite" }, el("p", { className: "soft" }, "Loading the chart…"));
  root.replaceChildren(el("h2", { className: "title" }, "Charts"),
    el("div", { className: "bar" }, el("p", { className: "soft" }, "The 50 most played songs on Apple Music today."),
      select("Country", COUNTRIES.map((c) => [c, places.of(c.toUpperCase())]), country, (v) => { store.set("country", v); showCharts(root, open); })), body);
  try {
    const { songs } = await topSongs(country);
    arrive();
    body.replaceChildren(songs.length ? el("div", {}, playButtons(songs), el("ol", { className: "rows ranked wide" }, songs.map((s, i) => songRow(s, open, { rank: i + 1 })))) : el("p", {}, "There's no chart for this country."));
  } catch (e) { body.replaceChildren(failed(e, () => showCharts(root, open))); }
}

// ---- search ----
const last = { q: "", kind: "songs" };
const WORDS = "Song, artist, album or YouTube link";
const hint = () => el("p", { className: "soft" }, "Look up any song, artist or album by name, or paste a YouTube link to play that song or add it to your library.");
/** Opens Search ready to look for a username. */
export const aimAtPeople = () => { last.q = ""; last.kind = "people"; };
export function showSearch(root, links, q) {
  if (q != null) last.q = q;
  const body = el("div", { "aria-live": "polite" });
  const input = el("input", { type: "search", id: "search-words", placeholder: WORDS, "aria-label": WORDS, value: last.q, required: true, maxLength: 500,
    on: { paste: () => setTimeout(() => { if (isLink(input.value.trim())) go(); }) } }); // a pasted link needs no button
  const go = () => { input.blur(); run(); if (last.q && last.kind !== "people" && !isLink(last.q)) store.addSearch(last.q); };
  const play = (song) => dispatchEvent(new CustomEvent("playfrom", { detail: { song, list: [song] } }));
  const field = suggestBox(input, {
    country: chartCountry(), skip: (text) => last.kind === "people" || isLink(text),
    play,
    pick: (item) => {
      if (item.kind === "words") return go();
      store.addSearch(item.text);
      if (item.kind === "artist") links.openArtist({ id: item.id }); else if (tapPlays()) play(item.song); else links.openSong(item.song);
    },
  });
  const run = () => { last.q = input.value.trim(); kinds.hidden = isLink(last.q); input.required = last.kind !== "people"; input.placeholder = last.kind === "people" ? "Username" : WORDS; if (last.kind === "people" && !isLink(last.q)) return findPeople(body, last.q); if (!last.q) return body.replaceChildren(hint()); if (isLink(last.q)) showLink(body, last.q, links); else { body.asked = null; showSearchResults(body, last.q, last.kind, links); } };
  const chip = (value, text) => el("label", {}, el("input", { type: "radio", name: "kind", value, checked: last.kind === value, on: { change: () => { last.kind = value; run(); } } }), el("span", {}, text));
  const kinds = el("div", { className: "switch", role: "radiogroup", "aria-label": "Look for" }, chip("songs", "Songs"), chip("artists", "Artists"), chip("albums", "Albums"), Object.assign(chip("people", "People"), { className: "peoplechip" }));
  root.replaceChildren(el("h2", { className: "title" }, "Search"),
    el("form", { className: "bar", role: "search", on: { submit: (e) => { e.preventDefault(); go(); } } }, field, el("button", { className: "solid" }, "Search"), kinds), body);
  if (last.q || last.kind === "people") run(); else body.append(hint());
}

// ---- settings ----
function select(label, options, value, change) {
  return el("label", { className: "pick" }, el("span", {}, label),
    el("select", { on: { change: (e) => change(e.target.value) } }, options.map(([v, t]) => el("option", { value: v, selected: v === value }, t))));
}
export function showSettings(root) {
  const s = store.settings;
  const check = (key, title, note) => el("label", { className: "check" }, el("span", {}, el("b", {}, title), el("span", { className: "soft" }, note)),
    el("input", { type: "checkbox", checked: s[key], on: { change: (e) => store.set(key, e.target.checked) } }));
  root.replaceChildren(el("h2", { className: "title" }, "Settings"),
    el("div", { className: "panels" }, accountPanel(), profilePanel(), notifyPanel(), updatePanel(), el("div", { className: "panel settings" },
      select("Appearance", [["auto", "Same as device"], ["light", "Light"], ["dark", "Dark"]], s.theme, (v) => { store.set("theme", v); self.applyTheme(); }),
      select("Open songs in", [["spotify", "Spotify"], ["youtube", "YouTube"], ["apple_music", "Apple Music"]], s.service, (v) => store.set("service", v)),
      check("keepTrying", "Keep trying", "If there's no match, listen again, up to 3 times. Each try uses one song lookup."),
      navigator.vibrate && check("vibrate", "Vibrate when a song is found", "On phones that support it.")),
    suggestionPanel(), addPanel(),
    el("div", { className: "panel" }, el("h3", {}, "Your privacy"),
      el("p", {}, "The microphone is on only after you press the button. A playing song's clip goes to a song service to be matched. A hummed clip is matched on Listen's own server. Neither is kept. If sending fails, the clip waits in this tab until you send it again, record again or close it."),
      el("p", {}, "Your library, playlists and settings stay in this browser, and so do song words you add and files you import. If you sign in, they're also saved in your account, so your other devices have them. If you then pick a username, other people who are signed in can see your library and playlists, unless you make your profile private. Settings stay here. Song names go to Apple's catalogue, and so do search words as you type them, to get covers, previews, charts and suggestions."),
        el("p", {}, "Discover uses your library, playlists, recent searches, thumbs up and down, and the songs you've played. Those lists, and your history in the Library, also stay in this browser or your account."), el("p", {}, el("a", { href: "/privacy.html" }, "Read the full privacy page")),
        el("p", {}, "Humming compares your tune with melodies transcribed by the ", el("a", { href: "https://www.hooktheory.com", target: "_blank", rel: "noopener noreferrer" }, "Hooktheory"), " community, from the ",
          el("a", { href: "https://github.com/chrisdonahue/sheetsage", target: "_blank", rel: "noopener noreferrer" }, "Sheet Sage"), " dataset, simplified and used under ",
          el("a", { href: "https://creativecommons.org/licenses/by-nc-sa/3.0/", target: "_blank", rel: "noopener noreferrer" }, "CC BY-NC-SA 3.0"), "."),
        el("p", {}, "Full songs play in YouTube's or Apple Music's own player, and only if you choose them. They then see that you're playing, as on their own sites. YouTube's player falls under ",
          el("a", { href: "https://www.youtube.com/t/terms", target: "_blank", rel: "noopener noreferrer" }, "YouTube's terms"), " and ",
          el("a", { href: "https://policies.google.com/privacy", target: "_blank", rel: "noopener noreferrer" }, "Google's privacy policy"), "."),
        store.played().length + store.searches().length > 0 && button("Forget plays and searches", () => { store.forgetPlayed(); store.forgetSearches(); showSettings(root); toast("Plays and searches forgotten."); }, "outline"),
        store.ratings().length > 0 && button("Forget thumbs up and down", () => { store.forgetRatings(); showSettings(root); toast("Thumbs forgotten. Suggestions start over from your library and plays."); }, "outline"))));
}
