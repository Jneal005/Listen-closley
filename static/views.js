// Library, charts, search and settings.
import { el, button, icon, songRow, shelf, undoable, toast } from "./ui.js";
import * as store from "./store.js";
import { searchSongs, topSongs } from "./api.js";

// ---- library ----
const look = { words: "", show: "all", sort: "new" };

export function showLibrary(root, open) {
  const list = store.all();
  if (!list.length) {
    root.replaceChildren(el("h2", { className: "title" }, "Library"),
      el("div", { className: "panel" }, el("h3", {}, "No songs yet"), el("p", {}, "Every song you find is saved here, on this device only."),
        el("a", { href: "#listen", className: "solid" }, "Find a song")));
    return;
  }
  const rows = el("div");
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
    for (const e of found) {
      const g = look.sort === "new" ? dayName(e.at) : look.sort === "artist" ? e.song.artist : "";
      groups.set(g, [...(groups.get(g) ?? []), e]);
    }
    rows.replaceChildren(...[...groups].map(([name, entries]) => el("section", {}, name && el("h3", {}, name),
      el("ul", { className: "rows" }, entries.map((e) => songRow(e.song, open, { extra: heart(e) }))))));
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
    el("h2", { className: "title" }, "Library"),
    el("p", { className: "soft" }, `${list.length} ${list.length === 1 ? "song" : "songs"}${most > 1 ? `, ${most} of them by ${artist}` : ""}.`),
    el("div", { className: "bar" },
      el("input", { type: "search", id: "library-words", placeholder: "Search your songs", "aria-label": "Search your songs", value: look.words, on: { input: (ev) => { look.words = ev.target.value; fill(); } } }),
      el("div", { className: "switch", role: "radiogroup", "aria-label": "Show" }, chip("all", "All"), chip("fav", "Favorites")),
      select("Sort by", [["new", "Newest first"], ["title", "Title"], ["artist", "Artist"]], look.sort, (v) => { look.sort = v; fill(); })),
    rows,
    el("div", { className: "row" }, button("Save list as a file", () => exportList(list), "quiet"),
      button("Delete all", () => { const before = store.all(); store.save([]); showLibrary(root, open); undoable("All songs deleted.", () => { store.save(before); showLibrary(root, open); }); }, "quiet")));
  fill();
}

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

export async function showCharts(root, open) {
  const local = (navigator.language.split("-")[1] ?? "").toLowerCase();
  const country = store.settings.country || (COUNTRIES.includes(local) ? local : "us");
  const body = el("div", { "aria-live": "polite" }, el("p", { className: "soft" }, "Loading the chart…"));
  root.replaceChildren(el("h2", { className: "title" }, "Charts"),
    el("div", { className: "bar" }, el("p", { className: "soft" }, "The 50 most played songs on Apple Music today."),
      select("Country", COUNTRIES.map((c) => [c, places.of(c.toUpperCase())]), country, (v) => { store.set("country", v); showCharts(root, open); })), body);
  try {
    const { songs } = await topSongs(country);
    body.replaceChildren(songs.length ? el("ol", { className: "rows ranked" }, songs.map((s, i) => songRow(s, open, { rank: i + 1 }))) : el("p", {}, "There's no chart for this country."));
  } catch (e) { body.replaceChildren(failed(e, () => showCharts(root, open))); }
}
const failed = (e, retry) => el("div", { className: "panel" }, el("p", {}, e.name === "TimeoutError" || e instanceof TypeError ? "Couldn't reach the server. Check your connection." : e.message), button("Try again", retry));

// ---- search ----
let lastSearch = { q: "", songs: null };
export function showSearch(root, open, q) {
  const body = el("div", { "aria-live": "polite" });
  const input = el("input", { type: "search", id: "search-words", placeholder: "Song, artist or album", "aria-label": "Song, artist or album", value: q ?? lastSearch.q, required: true, maxLength: 200 });
  const list = (songs) => body.replaceChildren(songs.length ? el("ul", { className: "rows" }, songs.map((s) => songRow(s, open, { note: s.year }))) : el("p", {}, "Nothing found. Check the spelling or use fewer words."));
  const run = async () => {
    const words = input.value.trim();
    if (!words) return;
    body.replaceChildren(el("p", { className: "soft" }, "Searching…"));
    try {
      const { songs } = await searchSongs(words);
      lastSearch = { q: words, songs };
      if (input.value.trim() === words) list(songs);
    } catch (e) { body.replaceChildren(failed(e, run)); }
  };
  root.replaceChildren(el("h2", { className: "title" }, "Search"),
    el("form", { className: "bar", role: "search", on: { submit: (e) => { e.preventDefault(); input.blur(); run(); } } }, input, el("button", { className: "solid" }, "Search")), body);
  if (q != null) run(); else if (lastSearch.songs) list(lastSearch.songs); else body.append(el("p", { className: "soft" }, "Know part of the name already? Look it up here. It doesn't use a song lookup."));
}

// ---- settings ----
function select(label, options, value, change) {
  return el("label", { className: "pick" }, el("span", {}, label),
    el("select", { on: { change: (e) => change(e.target.value) } }, options.map(([v, t]) => el("option", { value: v, selected: v === value }, t))));
}
export function applyTheme() {
  if (store.settings.theme === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = store.settings.theme;
}
let installer = null;
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installer = e; });

export function showSettings(root) {
  const s = store.settings, installed = matchMedia("(display-mode: standalone)").matches;
  const check = (key, title, note) => el("label", { className: "check" }, el("span", {}, el("b", {}, title), el("span", { className: "soft" }, note)),
    el("input", { type: "checkbox", checked: s[key], on: { change: (e) => store.set(key, e.target.checked) } }));
  const install = () => {
    if (installer) installer.prompt();
    else toast(/iPhone|iPad/.test(navigator.userAgent) ? "In Safari, press Share, then Add to Home Screen." : "Open your browser's menu and choose Install or Add to Home screen.");
  };
  root.replaceChildren(el("h2", { className: "title" }, "Settings"),
    el("div", { className: "panel settings" },
      select("Appearance", [["auto", "Same as device"], ["light", "Light"], ["dark", "Dark"]], s.theme, (v) => { store.set("theme", v); applyTheme(); }),
      select("Open songs in", [["spotify", "Spotify"], ["youtube", "YouTube"], ["apple_music", "Apple Music"]], s.service, (v) => store.set("service", v)),
      check("keepTrying", "Keep trying", "If there's no match, listen again, up to 3 times. Each try uses one song lookup."),
      navigator.vibrate && check("vibrate", "Vibrate when a song is found", "On phones that support it.")),
    !installed && el("div", { className: "panel" }, el("h3", {}, "Put Listen on your home screen"), el("p", {}, "It opens full screen, like an app."), button("Install", install)),
    el("div", { className: "panel" }, el("h3", {}, "Your privacy"),
      el("p", {}, "The microphone is on only after you press the button. The clip goes to a song service to be matched and isn't kept. If sending fails, the clip waits in this tab until you send it again, record again or close it."),
      el("p", {}, "Your library and settings stay in this browser. Song names and search words go to Apple's catalogue to get covers, previews and charts.")));
}
