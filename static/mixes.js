// Suggested playlists: some made from the person's own songs and searches, and
// a set for genres, moods and niches (listed in mixes.json).
import { el, art, playArt, arrive, toast, icon, button, backButton, failed } from "./ui.js";
import * as store from "./store.js";
import { mixList, mixSongs } from "./api.js";
import { wanted } from "./ratings.js";
import { playSongs, playButtons } from "./player.js";
import { trackList, covers, length, count } from "./playlists.js";

const today = () => new Date().toLocaleDateString("en-CA");

// The same shuffle all day, a new one tomorrow.
export function dailyShuffle(list, name) {
  let seed = [...`${today()} ${name}`].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261);
  const random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}
const unique = (songs) => [...new Map(songs.map((s) => [store.songKey(s), s])).values()];

// Songs come from what Discover already fetched, so this asks nothing more of anyone.
export function personalMixes({ library, artists, charts, searched, loved = [] }) {
  const mixes = [], add = (key, name, note, songs, least) => { const list = unique(songs).slice(0, 40).map(store.keep); if (list.length >= least) mixes.push({ key, name, note, songs: list }); };
  const have = new Set(library.map((e) => store.songKey(e.song))), fresh = (songs) => songs.filter((s) => !have.has(store.songKey(s)));
  const theirs = artists.flatMap((a) => dailyShuffle(a.page?.songs ?? [], a.name).slice(0, 8)), others = charts.flatMap(([, songs]) => fresh(songs).slice(0, 15));
  if (artists.length) add("yours", "Your mix", "A bit of everything you like", dailyShuffle([...theirs, ...others, ...dailyShuffle(library.map((e) => e.song), "yours").slice(0, 8)], "yours"), 8);
  add("loved", "More like this", "Based on your thumbs up", dailyShuffle(fresh(loved), "loved"), 6);
  for (const a of artists) {
    const songs = a.page?.songs ?? [], near = (charts.find(([style]) => style === a.style) ?? charts[0])?.[1] ?? [];
    if (songs.length) add(`artist ${a.name}`, `${a.page.name} mix`, "Their songs, and others in the same style", dailyShuffle([...songs.slice(0, 16), ...dailyShuffle(near, a.name).slice(0, 14)], a.name), 8);
  }
  for (const [[number, name], songs] of charts) if (number && artists.length) add(`style ${name}`, `${name} for you`, "Popular songs you don't have yet", fresh(songs), 8);
  add("searches", "From your searches", "Songs around what you looked up", dailyShuffle(searched, "searches"), 5);
  add("favorites", "Your favorites", "Every song you've liked", library.filter((e) => e.fav).map((e) => e.song), 3);
  add("library", "Back in rotation", "Songs from your library, shuffled daily", dailyShuffle(library.map((e) => e.song), "library"), 10);
  return mixes;
}

// ---- covers for the set playlists: a drawn pattern, always the same for each ----
const COLORS = [["#ff7a5c", "#10241f"], ["#f4c53d", "#7a2e1d"], ["#4fae95", "#0c1b17"], ["#10241f", "#ff7a5c"], ["#2f6f8f", "#f4c53d"], ["#e9b7a4", "#7a2e1d"], ["#7a2e1d", "#f4c53d"], ["#a9d3c0", "#1d4a5e"], ["#1d4a5e", "#e9b7a4"], ["#c9d66b", "#10241f"]];
const range = (n) => Array.from({ length: n }, (_, i) => i);
const PATTERNS = [
  () => range(6).map((i) => ["circle", { cx: 20, cy: 100, r: 14 + i * 16, fill: "none", "stroke-width": 7 }]),
  (r) => range(9).map((i) => { const h = 18 + r(i) * 64; return ["rect", { x: 9 + i * 9.4, y: 50 - h / 2, width: 5, height: h, rx: 2.5, solid: 1 }]; }),
  (r) => range(25).map((i) => ["circle", { cx: 14 + (i % 5) * 18, cy: 14 + Math.floor(i / 5) * 18, r: 2.5 + r(i) * 5.5, solid: 1 }]),
  () => range(7).map((i) => ["path", { d: `M-5 ${10 + i * 15} C 20 ${-8 + i * 15}, 35 ${28 + i * 15}, 55 ${10 + i * 15} S 85 ${-8 + i * 15}, 105 ${10 + i * 15}`, fill: "none", "stroke-width": 4.500 }]),
  () => [["circle", { cx: 50, cy: 50, r: 13, solid: 1 }], ...range(16).map((i) => { const a = (i * Math.PI) / 8, far = i % 2 ? 32 : 40; return ["path", { d: `M${50 + 20 * Math.cos(a)} ${50 + 20 * Math.sin(a)} L${50 + far * Math.cos(a)} ${50 + far * Math.sin(a)}`, "stroke-width": 5 }]; })],
  () => [["circle", { cx: 38, cy: 50, r: 25, fill: "none", "stroke-width": 7 }], ["circle", { cx: 62, cy: 50, r: 25, fill: "none", "stroke-width": 7 }]],
  (r) => range(5).map((i) => ["rect", { x: 12, y: 13 + i * 16, width: 24 + r(i) * 52, height: 9, rx: 4.5, solid: 1 }]),
];
export function tile(key) {
  const NS = "http://www.w3.org/2000/svg", n = [...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  const [ground, ink] = COLORS[n % COLORS.length], svg = document.createElementNS(NS, "svg");
  const make = (tag, props) => { const node = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(props)) if (k !== "solid") node.setAttribute(k, v); return node; };
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.append(make("rect", { width: 100, height: 100, fill: ground }));
  for (const [tag, props] of PATTERNS[(n >>> 5) % PATTERNS.length]((i) => ((n >>> (i % 23)) % 17) / 16)) svg.append(make(tag, { ...(props.solid ? { fill: ink } : { stroke: ink, "stroke-linecap": "round" }), ...props }));
  const box = el("div", { className: "art tile", "aria-hidden": "true" });
  box.append(svg);
  return box;
}

// ---- shelves on Discover ----
const card = (mix, cover, play, open) => el("li", {}, playArt({ title: mix.name }, { label: mix.name, cover, click: play }),
  el("button", { type: "button", className: "open", on: { click: open } }, el("b", {}, mix.name), el("span", { className: "soft" }, mix.note)));

export const personalShelf = (mixes, openMix) => mixes.length > 0 && el("section", { className: "shelf mixes" }, el("h2", {}, "Made for you"),
  el("ul", {}, mixes.map((m) => card(m, covers(m), () => playSongs(m.songs), () => openMix(m)))));

export function setShelves(openMix, country) {
  const box = el("div");
  mixList().catch(() => ({ groups: [] })) // the rest of Discover works without them
    .then(({ groups }) => box.replaceChildren(...groups.map((g) => el("section", { className: "shelf mixes" }, el("h2", {}, g.name),
    el("ul", {}, g.mixes.map((m) => card(m, tile(m.key), async () => {
      try { const songs = (await mixSongs(m.key, country)).songs.filter(wanted()); songs.length ? playSongs(songs) : toast("This playlist is empty today."); } catch (e) { toast(e.message); }
    }, () => openMix(m))))))));
  return box;
}

// ---- one suggested playlist ----
export async function showMix(root, key, own, country, { back, openSong, openPlaylist }) {
  const turn = (root.turn = Symbol());
  root.replaceChildren(backButton(back), el("p", { className: "soft" }, "Loading…"));
  let mix = own;
  if (!mix) {
    try {
      const { groups } = await mixList();
      mix = groups.flatMap((g) => g.mixes).find((m) => m.key === key);
      if (mix) mix = { ...mix, songs: (await mixSongs(key, country)).songs.filter(wanted()) };
    } catch (e) { if (root.turn === turn) root.replaceChildren(backButton(back), failed(e, () => showMix(root, key, own, country, { back, openSong, openPlaylist }))); return; }
  }
  if (root.turn !== turn) return;
  if (!mix) return root.replaceChildren(backButton(back), el("p", { className: "panel" }, "This playlist isn't here any more."));
  const from = `${mix.key} ${today()}`, spot = el("span");
  const draw = () => {
    const mine = store.playlists().find((p) => p.from === from);
    spot.replaceChildren(mine ? button("Open my copy", () => openPlaylist(mine.id), "outline")
      : el("button", { type: "button", className: "outline", on: { click: () => {
        const id = store.makePlaylist(mix.name, mix.songs, from);
        if (!id) return toast("This browser is out of space for playlists.");
        toast(`"${mix.name}" is now in your playlists.`);
        draw();
      } } }, icon("plus"), "Add to my playlists"));
  };
  draw();
  const cover = own ? covers(mix) : el("div", { className: "mosaic" }, tile(mix.key));
  arrive();
  root.replaceChildren(backButton(back),
    el("div", { className: "playlisthead" }, playArt({ title: mix.name }, { label: mix.name, cover, click: () => playSongs(mix.songs) }), el("div", { className: "about" },
      el("h2", { tabIndex: -1 }, mix.name), el("p", {}, mix.note),
      el("p", { className: "soft" }, [count(mix.songs.length), length(mix.songs), "new songs every day"].filter(Boolean).join(", ")),
      el("div", { className: "playbuttons" }, mix.songs.length > 0 && [...playButtons(mix.songs).children, spot]))),
    mix.songs.length ? trackList(mix.songs, { openSong }) : el("p", { className: "panel" }, "Apple has no songs for this one today."));
}
