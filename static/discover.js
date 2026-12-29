// Suggestions from what the person liked, found and played. The choosing happens
// here in the browser; the server is only asked for artists and charts.
import { el, shelf, albumGrid, songRow } from "./ui.js";
import { playButtons } from "./player.js";
import { load } from "./catalog.js";
import { artistPage, topSongs } from "./api.js";
import * as store from "./store.js";

// Apple's numbers for styles of music, and the words its genre names contain.
const STYLES = [
  [14, "Pop", /pop/i], [18, "Hip-Hop", /hip|rap/i], [15, "R&B", /r&b|soul|funk/i], [6, "Country", /country|americana/i], [21, "Rock", /rock/i],
  [20, "Alternative", /alternative|indie|punk|grunge/i], [12, "Latin", /latin|reggaeton|m[uú]sica|urbano|salsa|bachata/i], [22, "Gospel and Christian", /christian|gospel|worship/i],
  [17, "Dance", /dance|house|techno/i], [7, "Electronic", /electro|ambient|dubstep/i], [51, "K-Pop", /k-pop|korean/i], [1203, "African", /afr/i],
  [24, "Reggae", /reggae|dancehall|ska/i], [11, "Jazz", /jazz/i], [2, "Blues", /blues/i], [1153, "Metal", /metal/i], [5, "Classical", /classical|opera/i],
];
const styleOf = (genre) => {
  if (!genre) return;
  // Narrow styles first, so "K-Pop" isn't filed under Pop.
  const order = [51, 1203, 12, 1153, 24];
  return [...order.map((n) => STYLES.find((s) => s[0] === n)), ...STYLES].find(([, , words]) => words.test(genre));
};
const id = (song) => `${song.title} ${song.artist}`.toLowerCase();
const lead = (name) => name.split(/\s*(?:,|&|\bfeat\b\.?|\bfeaturing\b)\s*/i)[0].toLowerCase();

// The artists and styles that come up most. A like counts most, then finding a song, then playing its preview.
export function taste(library, played) {
  const artists = new Map(), styles = new Map();
  const count = (song, points, liked) => {
    if (song.artist) {
      const a = artists.get(lead(song.artist)) ?? { name: song.artist, points: 0, liked: false };
      artists.set(lead(song.artist), { ...a, id: a.id ?? song.artist_id, points: a.points + points, liked: a.liked || liked });
    }
    const style = styleOf(song.genre);
    if (style) styles.set(style, (styles.get(style) ?? 0) + points);
  };
  for (const e of library) count(e.song, (e.fav ? 4 : 0) + Math.min(e.times, 3), e.fav);
  for (const e of played) count(e.song, Math.min(e.times, 3) * 0.75, false);
  return {
    artists: [...artists.values()].sort((a, b) => b.points - a.points).slice(0, 3),
    styles: [...styles].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([s]) => s),
  };
}

const good = async (jobs) => {
  const done = await Promise.allSettled(jobs);
  if (done.length && done.every((d) => d.status === "rejected")) throw done[0].reason;
  return done.map((d) => d.value);
};

async function gather(country) {
  const library = store.all(), played = store.played(), liked = taste(library, played);
  if (!liked.artists.length) {
    const defaults = STYLES.slice(0, 5);
    const [top, ...charts] = await good([topSongs(country), ...defaults.map(([n]) => topSongs(country, n))]);
    return { fresh: true, picks: top?.songs ?? [], charts: defaults.map((s, i) => [s, charts[i]?.songs ?? []]), known: new Set() };
  }
  const pages = (await Promise.allSettled(liked.artists.map((a) => artistPage(a.id ? { id: a.id } : { name: a.name })))).map((d) => d.value);
  // Songs found by listening may not have a style yet, so ask their artists' pages.
  const styles = [...new Set([...liked.styles, ...pages.map((p) => styleOf(p?.genre)).filter(Boolean)])].slice(0, 2);
  const charts = await good((styles.length ? styles : [null]).map((s) => topSongs(country, s?.[0])));
  return {
    artists: liked.artists.map((a, i) => ({ ...a, page: pages[i] })),
    charts: (styles.length ? styles : [[0, "the charts"]]).map((s, i) => [s, charts[i]?.songs ?? []]),
    known: new Set([...library, ...played].map((e) => id(e.song))),
  };
}

export function showDiscover(root, { openSong, openAlbum }, country) {
  const chosen = el("div", { "aria-live": "polite" });
  const styles = el("section", { className: "part" }, el("h3", {}, "Pick a style"),
    el("div", { className: "chips" }, STYLES.map(([n, name]) => el("button", { type: "button", "aria-pressed": "false", on: { click: (e) => {
      for (const b of e.currentTarget.parentNode.children) b.setAttribute("aria-pressed", String(b === e.currentTarget));
      load(chosen, [], () => topSongs(country, n), ({ songs }) => [songs.length ? el("ul", { className: "rows wide" }, songs.slice(0, 24).map((s) => songRow(s, openSong, { note: s.year }))) : el("p", {}, "No songs in this style right now.")]);
    } } }, name))), chosen);

  return load(root, [el("h2", { className: "title" }, "Discover")], () => gather(country), ({ fresh, picks, artists = [], charts, known }) => {
    // Each song is suggested once, and never one the person already has.
    const take = (songs, n) => {
      const out = [];
      for (const s of songs) if (out.length < n && !known.has(id(s))) { known.add(id(s)); out.push(s); }
      return out;
    };
    const row = (title, songs) => songs.length > 0 && shelf(title, songs, openSong);
    if (fresh) return [el("p", { className: "soft" }, "Popular picks to start with. Like, find or play a few songs and this page will follow your taste."),
      row("Popular right now", take(picks, 12)), ...charts.map(([[, name], songs]) => row(name, take(songs, 12))), styles];

    // Mostly new artists from the same styles, with a few songs by the ones they know.
    const names = new Set(artists.map((a) => lead(a.name)));
    const others = charts.map(([, songs]) => songs.filter((s) => !names.has(lead(s.artist)))), theirs = artists.map((a) => a.page?.songs ?? []);
    const mix = [];
    for (let i = 0; i < 8 && mix.length < 12; i++) mix.push(...take(others.map((l) => l.filter((s) => !known.has(id(s)))[0]).filter(Boolean), 2), ...(i % 2 ? take(theirs[(i >> 1) % theirs.length] ?? [], 1) : []));
    const seen = new Set();
    const albums = artists.flatMap((a) => (a.page?.albums ?? []).slice(0, Math.ceil(8 / artists.length))).filter((a) => !seen.has(a.id) && seen.add(a.id)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);
    return [
      mix.length > 0 && el("section", { className: "part" }, el("div", { className: "parthead" }, el("h3", {}, "Picked for you"), playButtons(mix)), el("ul", { className: "rows wide" }, mix.map((s) => songRow(s, openSong, { note: s.year })))),
      ...artists.map((a) => row(`Because you ${a.liked ? "liked" : "listened to"} ${a.page?.name ?? a.name}`, take(a.page?.songs ?? [], 12))),
      albums.length > 0 && el("section", { className: "part" }, el("h3", {}, "Latest from your artists"), albumGrid(albums, openAlbum, true)),
      ...charts.map(([[, name], songs]) => row(`Popular in ${name}`, take(songs, 12))), styles];
  });
}
