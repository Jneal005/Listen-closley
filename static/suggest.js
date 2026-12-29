// Suggestions under a search box. What this browser already knows (past searches,
// saved songs, the chart, a list of well known artists) shows at once; Apple's catalogue fills in a moment later.
import { el, art, icon } from "./ui.js";
import { suggest, topSongs, artistNames } from "./api.js";
import * as store from "./store.js";

const WAIT = 220, MOST = 8;
const plain = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/[’']/g, "").toLowerCase();
const fits = (text, words) => ` ${plain(text).replace(/[([\-/]/g, " ")}`.includes(` ${words}`); // at the start of any word
const usual = (country) => topSongs(country).then((r) => r.songs).catch(() => []);
let boxes = 0;

/** Wraps `input`. `pick` gets { kind: "words" | "artist" | "song", text, id?, song? }; `play` gets a song when its cover is pressed. */
export function suggestBox(input, { country, pick, play, skip = () => false }) {
  const list = el("ul", { className: "suggest", id: `suggest-${++boxes}`, role: "listbox", "aria-label": "Suggestions", hidden: true });
  Object.assign(input, { autocomplete: "off", spellcheck: false });
  for (const [k, v] of Object.entries({ role: "combobox", "aria-autocomplete": "list", "aria-controls": list.id, "aria-expanded": "false" })) input.setAttribute(k, v);
  let items = [], at = -1, timer, turn = 0, chart = [], known = [], typed = "";

  const close = () => { clearTimeout(timer); turn++; items = []; at = -1; list.replaceChildren(); list.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); };
  const choose = (item) => { if (item.kind === "words") input.value = item.text; close(); input.blur(); pick(item); };

  function gather(words, found) {
    const past = store.searches().filter((q) => !words || (fits(q, words) && plain(q) !== words)).slice(0, words ? 2 : MOST).map((text) => ({ kind: "words", text }));
    if (!words) return past;
    const own = [...store.all().map((e) => e.song), ...store.playlists().flatMap((p) => p.songs), ...chart];
    const songs = new Map(), artists = new Map();
    for (const s of [...own.filter((s) => fits(s.title, words) || fits(`${s.artist} ${s.title}`, words) || fits(`${s.title} ${s.artist}`, words)), ...(found?.songs ?? [])]) if (!songs.has(store.songKey(s))) songs.set(store.songKey(s), { kind: "song", text: s.title, song: s });
    const named = known.filter(([name]) => fits(name, words)).slice(0, 40).sort(([a], [b]) => plain(b).startsWith(words) - plain(a).startsWith(words));
    for (const a of [...named.map(([name, id]) => ({ id, name })), ...(found?.artists ?? [])]) if (!artists.has(plain(a.name))) artists.set(plain(a.name), { kind: "artist", text: a.name, id: a.id });
    const head = [...past, ...[...artists.values()].slice(0, 3)];
    return [...head, ...[...songs.values()].slice(0, MOST - head.length)];
  }
  // As on search pages: what you typed is light, the rest stands out.
  function marked(text) {
    const start = plain(text) === text.toLowerCase() ? text.toLowerCase().indexOf(typed) : -1;
    return start < 0 || !typed ? el("b", {}, text) : el("b", {}, text.slice(0, start), el("span", { className: "typed" }, text.slice(start, start + typed.length)), text.slice(start + typed.length));
  }
  function show(next) {
    const held = items[at];
    items = next;
    at = held ? items.findIndex((x) => x.kind === held.kind && x.text === held.text) : -1;
    list.replaceChildren(...items.map((item, i) => el("li", { id: `${list.id}-${i}`, role: "option", on: {
      click: (e) => { if (play && item.song && e.target.closest(".art")) { close(); input.blur(); play(item.song); } else choose(item); },
    } }, item.song ? art(item.song) : el("span", { className: "sign" }, icon(item.kind === "artist" ? "note" : "search")),
      el("span", {}, marked(item.text), item.kind !== "words" && el("span", { className: "soft" }, item.song ? item.song.artist : "Artist")))));
    list.hidden = !items.length;
    input.setAttribute("aria-expanded", String(!list.hidden));
    light();
  }
  function light() {
    [...list.children].forEach((li, i) => li.setAttribute("aria-selected", String(i === at)));
    if (at < 0) return input.removeAttribute("aria-activedescendant");
    input.setAttribute("aria-activedescendant", list.children[at].id);
    list.children[at].scrollIntoView({ block: "nearest" });
  }
  function update() {
    clearTimeout(timer);
    const mine = ++turn, asked = input.value.trim(), words = plain(asked);
    typed = asked.toLowerCase();
    if (skip(asked)) return close();
    show(gather(words));
    if (words.length < 2) return;
    timer = setTimeout(async () => {
      try {
        const found = await suggest(asked);
        if (mine === turn) show(gather(words, found));
      } catch { /* the ones already showing stay */ }
    }, WAIT);
  }
  input.addEventListener("input", update);
  input.addEventListener("focus", () => { if (!chart.length) usual(country).then((songs) => { chart = songs; }); if (!known.length) artistNames().then((list) => { known = list; }, () => {}); update(); });
  input.addEventListener("click", () => { if (list.hidden) update(); });
  input.addEventListener("blur", close);
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && items.length) {
      e.preventDefault();
      at = (at + (e.key === "ArrowDown" ? 1 : -1) + items.length + 1 + 1) % (items.length + 1) - 1; // one stop is the box itself
      light();
    } else if (e.key === "Escape" && !list.hidden) { e.preventDefault(); close(); }
    else if (e.key === "Enter" && items[at]) { e.preventDefault(); choose(items[at]); }
    else if (e.key === "Enter") close();
  });
  list.addEventListener("mousedown", (e) => e.preventDefault()); // keeps the box focused while pressing
  return el("div", { className: "suggestbox" }, input, list);
}
