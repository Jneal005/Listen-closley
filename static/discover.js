// Suggestions from what the person liked, found and played. The choosing happens
// here in the browser; the server is only asked for artists and charts.
import { el, shelf, albumGrid, songRow, moreButton, undoable } from "./ui.js";
import { playButtons } from "./player.js";
import { load } from "./catalog.js";
import { personalMixes, personalShelf, setShelves } from "./mixes.js";
import { lead, thumbs, wanted } from "./ratings.js";
import { artistPage, mixList, mixSongs, search, topSongs } from "./api.js";
import { podcastShelf } from "./podcasts.js";
import { friendsShelf } from "./people.js";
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

// The artists and styles that come up most. A thumb or a like counts most, then finding a
// song or putting it in a playlist, then playing it. A thumb down takes points away.
export function taste(library, played, saved = [], ratings = []) {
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
  for (const s of saved) count(s, 1.5, false);
  for (const e of played) count(e.song, Math.min(e.times, 3) * 0.75, false);
  for (const { song, value } of ratings) count(song, value > 0 ? 5 : -5, value > 0);
  return {
    artists: [...artists.values()].filter((a) => a.points > 0).sort((a, b) => b.points - a.points).slice(0, 4),
    styles: [...styles].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([s]) => s),
  };
}

const good = async (jobs) => {
  const done = await Promise.allSettled(jobs);
  if (done.length && done.every((d) => d.status === "rejected")) throw done[0].reason;
  return done.map((d) => d.value);
};

/** Everything Discover shows, before it is laid out. */
export async function suggestions(country) {
  const library = store.all(), played = store.played(), saved = store.playlists().flatMap((p) => p.songs), ratings = store.ratings(), ok = wanted();
  const liked = taste(library, played, saved, ratings);
  const looked = Promise.allSettled(store.searches().slice(0, 3).map((q) => search(q, "songs"))).then((done) => done.flatMap((d) => (d.value?.songs ?? []).filter(ok).slice(0, 12)));
  if (!liked.artists.length) {
    const top = await topSongs(country), searched = await looked;
    return { fresh: true, picks: top.songs.filter(ok), mixes: personalMixes({ library, artists: [], charts: [], searched }), known: new Set() };
  }
  const pages = (await Promise.allSettled(liked.artists.map((a) => artistPage(a.id ? { id: a.id } : { name: a.name })))).map((d) => d.value && { ...d.value, songs: d.value.songs.filter(ok) });
  // Songs found by listening may not have a style yet, so ask their artists' pages.
  const styles = [...new Set([...liked.styles, ...pages.map((p) => styleOf(p?.genre)).filter(Boolean)])].slice(0, 2);
  const charts = await good((styles.length ? styles : [null]).map((s) => topSongs(country, s?.[0])));
  const found = {
    artists: liked.artists.map((a, i) => ({ ...a, page: pages[i], style: styleOf(pages[i]?.genre) })),
    charts: (styles.length ? styles : [[0, "the charts"]]).map((s, i) => [s, (charts[i]?.songs ?? []).filter(ok)]),
  };
  // More like the songs with a thumb up: their artists, and the niche playlists those artists belong to.
  const up = new Set(ratings.filter((r) => r.value > 0).slice(0, 12).map((r) => lead(r.song.artist)));
  const theirs = found.artists.filter((a) => up.has(lead(a.name)) && a.page), ids = new Set([...theirs.map((a) => a.page.id), ...ratings.filter((r) => r.value > 0).map((r) => r.song.artist_id)]);
  const near = up.size ? (await mixList().catch(() => ({ groups: [] }))).groups.flatMap((g) => g.mixes).filter((m) => m.artists?.some((n) => ids.has(n))).slice(0, 2) : [];
  found.near = (await Promise.allSettled(near.map((m) => mixSongs(m.key, country)))).map((d) => (d.value?.songs ?? []).filter(ok));
  found.loved = [...theirs.flatMap((a) => a.page.songs.slice(0, 10)), ...found.near.flatMap((songs) => songs.slice(0, 16)), ...(theirs.length ? found.charts[0][1].slice(0, 8) : [])];
  return { ...found, mixes: personalMixes({ library, ...found, searched: await looked }), known: new Set([...library, ...played, ...saved.map((song) => ({ song }))].map((e) => id(e.song))) };
}

export function showDiscover(root, { openSong, openAlbum, openMix }, country) {
  return load(root, [el("h2", { className: "title" }, "Discover")], () => suggestions(country), ({ fresh, picks, mixes, artists = [], charts, near, known }) => {
    // Each song is suggested once, and never one the person already has.
    const take = (songs, n) => {
      const out = [];
      for (const s of songs) if (out.length < n && !known.has(id(s))) { known.add(id(s)); out.push(s); }
      return out;
    };
    const row = (title, songs) => songs.length > 0 && shelf(title, songs, openSong);
    const made = personalShelf(mixes, openMix), sets = setShelves(openMix, country);
    if (fresh) return [el("p", { className: "soft" }, "Popular picks to start with. Like, find, play or search for a few songs and this page will follow your taste. A thumbs up or down on any song steers it too."),
      made, friendsShelf(openSong, known), row("Popular right now", take(picks, 12)), podcastShelf(country), sets];

    // Mostly new artists from the same styles, with a few songs by the ones they know.
    const names = new Set(artists.map((a) => lead(a.name)));
    const others = [...near, ...charts.map(([, songs]) => songs)].map((songs) => songs.filter((s) => !names.has(lead(s.artist)))), theirs = artists.map((a) => a.page?.songs ?? []);
    const mix = [];
    for (let i = 0; i < 8 && mix.length < 12; i++) mix.push(...take(others.map((l) => l.filter((s) => !known.has(id(s)))[0]).filter(Boolean), 3), ...(i % 2 ? take(theirs[(i >> 1) % theirs.length] ?? [], 1) : []));
    // A thumb down takes the row away at once.
    const drop = (song) => {
      const li = [...root.querySelectorAll(".part .rate")].find((b) => b.rated === song)?.closest("li"), next = li?.nextSibling, list = li?.parentNode;
      if (!li) return;
      li.remove();
      undoable("You'll get less like this.", () => { store.rate(song, -1); list.insertBefore(li, next?.parentNode === list ? next : null); });
    };
    const seen = new Set();
    const albums = artists.flatMap((a) => (a.page?.albums ?? []).slice(0, Math.ceil(8 / artists.length))).filter((a) => !seen.has(a.id) && seen.add(a.id)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);
    return [made, friendsShelf(openSong, known),
      mix.length > 0 && el("section", { className: "part" }, el("div", { className: "parthead" }, el("h3", {}, "Picked for you"), playButtons(mix)), el("ul", { className: "rows wide" }, mix.map((s) => songRow(s, openSong, { note: s.year, extra: el("div", { className: "moves" }, thumbs(s, { then: (now) => { if (now < 0) drop(s); } }), moreButton(s)) })))),
      ...artists.map((a) => row(`Because you ${a.liked ? "liked" : "listened to"} ${a.page?.name ?? a.name}`, take(a.page?.songs ?? [], 12))),
      podcastShelf(country), sets,
      albums.length > 0 && el("section", { className: "part" }, el("h3", {}, "Latest from your artists"), albumGrid(albums, openAlbum, true))];
  });
}
