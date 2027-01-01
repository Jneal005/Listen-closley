// Everything the app remembers, kept in this browser only. Audio is never stored.
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); dispatchEvent(new CustomEvent("stored", { detail: key })); return true; } catch { return false; } };

// ---- songs ----
const KEY = "found-songs";
export const LIMIT = 10000;
const same = (a, b) => a.title === b.title && a.artist === b.artist;

export const all = () => { const list = read(KEY, []); return Array.isArray(list) ? list : []; };
export function save(list) { const ok = write(KEY, list.slice(0, LIMIT)); dispatchEvent(new Event("librarychange")); return ok; }
export const find = (song) => all().find((e) => same(e.song, song));

export function add(song, mode, fav = false) {
  const old = find(song);
  const entry = { id: old?.id ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`, at: Date.now(), mode, song: { ...old?.song, ...song }, fav: old?.fav ?? fav, times: (old?.times ?? 0) + 1 };
  return save([entry, ...all().filter((e) => !same(e.song, song))]);
}
/** Likes a song, or takes the like back. Liked songs are kept in the library. */
export function like(song) {
  const old = find(song);
  if (old) change(song, () => ({ fav: !old.fav })); else add(keep(song), "saved", true);
  return !!find(song)?.fav;
}
export function change(song, edit) { save(all().map((e) => (same(e.song, song) ? { ...e, ...edit(e) } : e))); }
export function remove(song) { save(all().filter((e) => !same(e.song, song))); }

// ---- playlists ----
export const songKey = (s) => `${s.title}\n${s.artist}`.toLowerCase();
const KEPT = ["title", "artist", "album", "year", "art_url", "genre", "seconds", "preview_url", "artist_id", "album_id", "links", "instrumental", "bare"];
export const keep = (song) => Object.fromEntries(KEPT.filter((k) => song[k] != null).map((k) => [k, song[k]]));
export const playlists = () => { const list = read("playlists", []); return Array.isArray(list) ? list : []; };
export const playlist = (id) => playlists().find((p) => String(p.id) === String(id));
export const savePlaylists = (list) => write("playlists", list);
export function makePlaylist(name, songs = [], from) { // from: the suggested playlist it was copied from
  let id = Date.now();
  while (playlist(id)) id++;
  return savePlaylists([{ id, name, from, at: Date.now(), songs: songs.map(keep) }, ...playlists()]) ? id : null;
}
export function changePlaylist(id, edit) {
  const list = playlists(), p = list.find((x) => String(x.id) === String(id));
  if (!p) return true;
  edit(p); p.at = Date.now();
  return savePlaylists(list);
}

// ---- bringing in a library from another service ----
/** Adds songs and playlists. Nothing is changed unless all of it fits; then returns null. */
export function bringIn(songs, lists) {
  const before = [KEY, "playlists"].map((k) => [k, localStorage.getItem(k)]);
  const undo = () => { for (const [k, v] of before) v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); dispatchEvent(new Event("librarychange")); };
  const have = new Map(all().map((e) => [songKey(e.song), e])), now = Date.now(), room = LIMIT - have.size, fresh = new Map();
  let known = 0, over = 0;
  songs.forEach(({ song, at, fav }, i) => {
    const id = songKey(song), old = have.get(id) ?? fresh.get(id);
    if (old) { if (have.has(id)) known++; old.fav ||= fav; return; }
    if (fresh.size >= room) return over++;
    fresh.set(id, { id: `${now}-in${i}`, at: at ?? now - i, mode: "imported", song: { ...song, bare: true }, fav, times: 1 });
  });
  const mine = playlists(), made = [];
  let number = now;
  for (const p of lists) {
    const old = mine.find((x) => x.from === p.from), add = p.songs.map((s) => ({ ...keep(s), bare: true }));
    if (old) { // brought in before: only what's new is added
      const there = new Set(old.songs.map(songKey)), extra = add.filter((s) => !there.has(songKey(s)));
      if (extra.length) { old.songs.push(...extra); old.at = now; }
      made.push(old.id);
      continue;
    }
    while (mine.some((x) => x.id === number)) number++;
    mine.push({ id: number, name: p.name, note: p.note, from: p.from, at: now, songs: add });
    made.push(number);
  }
  // Leave some room, so plays and new finds can still be kept.
  const spare = "spare", ok = write(KEY, [...have.values(), ...fresh.values()].sort((a, b) => b.at - a.at)) && write("playlists", mine) && write(spare, "x".repeat(300000));
  try { localStorage.removeItem(spare); } catch { /* nothing was kept */ }
  if (!ok) { try { undo(); } catch { /* it never changed */ } return null; }
  dispatchEvent(new Event("librarychange"));
  return { added: fresh.size, known, over, lists: made, undo };
}
/** Covers and such for imported songs, by songKey. */
export function fillIn(found) {
  const lists = playlists(), songs = all(), add = (s) => Object.assign(s, found.get(songKey(s)));
  songs.forEach((e) => add(e.song)); lists.forEach((p) => p.songs.forEach(add));
  write(KEY, songs); savePlaylists(lists);
}
/** Links that search each service, for songs that came without any. */
export function links({ title, artist, links: known }) {
  const q = encodeURIComponent(`${title} ${artist}`), url = (u) => ({ url: u + q, direct: false });
  return { spotify: url("https://open.spotify.com/search/"), youtube: url("https://www.youtube.com/results?search_query="), apple_music: url("https://music.apple.com/us/search?term="), ...known };
}

// ---- thumbs up (1) and down (-1), used only for suggestions ----
export const ratings = () => { const list = read("ratings", []); return Array.isArray(list) ? list : []; };
export const rating = (song) => ratings().find((r) => songKey(r.song) === songKey(song))?.value ?? 0;
/** Pressing the same thumb again takes it back. Returns the rating it now has. */
export function rate(song, value) {
  const next = rating(song) === value ? 0 : value, { title, artist, artist_id, genre } = song, others = ratings().filter((r) => songKey(r.song) !== songKey(song));
  write("ratings", [...(next ? [{ at: Date.now(), value: next, song: { title, artist, artist_id, genre } }] : []), ...others].slice(0, 1000));
  dispatchEvent(new Event("ratingchange"));
  return next;
}
export const forgetRatings = () => { write("ratings", []); dispatchEvent(new Event("ratingchange")); };

// ---- recent searches, used only for suggestions ----
export const searches = () => { const list = read("searches", []); return Array.isArray(list) ? list : []; };
export const addSearch = (q) => write("searches", [q, ...searches().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 20));
export const forgetSearches = () => write("searches", []);

// ---- people something was shared with, latest first ----
export const metPeople = () => { const list = read("met-people", []); return Array.isArray(list) ? list : []; };
export const metPerson = (name) => write("met-people", [name, ...metPeople().filter((x) => x !== name)].slice(0, 8));

// ---- a session's link, opened before signing in ----
export const openLink = (code) => write("session-link", { code, at: Date.now() });
export function takeLink() { const l = read("session-link", null); localStorage.removeItem("session-link"); return l && Date.now() - l.at < 3600000 ? l.code : null; }

// ---- which YouTube video belongs to a song ----
const MONTH = 30 * 864e5; // YouTube's rules: look again after 30 days, unless the person chose the video
export function videosFor(song) { const v = read("videos", {})[songKey(song)]; return v && (v.chosen || Date.now() - v.at < MONTH) ? v.ids : []; }
export function saveVideos(song, ids, chosen = false) {
  const fresh = Object.entries(read("videos", {})).filter(([, v]) => v.chosen || Date.now() - v.at < MONTH).slice(-1000);
  write("videos", { ...Object.fromEntries(fresh), [songKey(song)]: { ids, at: Date.now(), chosen } });
}

// ---- words someone added to a song ----
const bare = (song) => songKey({ ...song, title: song.title.replace(/ \(Instrumental\)$/, "") }); // the instrumental has the same words
export const wordsFor = (song) => read("words", {})[bare(song)] ?? null;
export function saveWords(song, words) {
  const all = read("words", {});
  if (words) all[bare(song)] = { text: words.text, times: words.times, shift: words.shift }; else delete all[bare(song)];
  return write("words", all);
}

// ---- history: every play with its time. Songs are kept once, however often they're played. ----
const PLAYS = 5000;
function log() {
  const kept = read("history", null);
  if (Array.isArray(kept?.plays)) return kept;
  const old = played(); // plays from before there was a history: the last time for each song
  return { songs: Object.fromEntries(old.map((e) => [songKey(e.song), e.song])), plays: old.map((e) => [e.at, songKey(e.song)]) };
}
function saveLog({ songs, plays }) {
  const before = plays;
  for (let most = PLAYS; most > 20; most = Math.floor(Math.min(most, plays.length) / 2)) { // if the browser is full, the oldest go first
    const kept = plays.slice(0, most), used = new Set(kept.map(([, k]) => k));
    if (write("history", { songs: Object.fromEntries(Object.entries(songs).filter(([k]) => used.has(k))), plays: kept })) {
      if (kept.length < before.length) dispatchEvent(new CustomEvent("trimmed", { detail: before.slice(kept.length) })); // dropped for room, not deleted by the person
      break;
    }
  }
  dispatchEvent(new Event("historychange"));
}
/** Newest first: { at, song }. */
export const history = () => { const { songs, plays } = log(); return plays.filter(([, k]) => songs[k]).map(([at, k]) => ({ at, song: { ...songs[k] } })); };
export function forgetPlay(at) {
  const all = log(), gone = all.plays.find((p) => p[0] === at)?.[1];
  all.plays = all.plays.filter((p) => p[0] !== at);
  if (!all.plays.some((p) => p[1] === gone)) write("played-songs", played().filter((e) => songKey(e.song) !== gone));
  saveLog(all);
}
export const playsBackup = () => [log(), played()];
export function restorePlays([all, list]) { write("played-songs", list); saveLog(all); }

// ---- songs that were played, used only for suggestions ----
export const played = () => { const list = read("played-songs", []); return Array.isArray(list) ? list : []; };
export function addPlayed(song) {
  const all = log(), id = songKey(song);
  all.songs[id] = { ...all.songs[id], ...keep(song) };
  all.plays.unshift([Math.max(Date.now(), (all.plays[0]?.[0] ?? 0) + 1), id]); // times are also what tells plays apart
  saveLog(all);
  const old = played().find((e) => same(e.song, song)), { title, artist, artist_id, genre } = song;
  write("played-songs", [{ at: Date.now(), times: (old?.times ?? 0) + 1, song: { title, artist, artist_id, genre } }, ...played().filter((e) => !same(e.song, song))].slice(0, 100));
}
export const forgetPlayed = () => restorePlays([{ songs: {}, plays: [] }, []]);

// ---- podcasts: shows someone follows, and where they stopped in an episode ----
export const shows = () => { const list = read("shows", []); return Array.isArray(list) ? list : []; };
export const followsShow = (id) => shows().some((s) => s.id === id);
/** Follows a show or stops following it. True if it's followed now. */
export function followShow({ id, name, by, art_url }) {
  const on = followsShow(id);
  write("shows", on ? shows().filter((s) => s.id !== id) : [{ id, name, by, art_url, at: Date.now() }, ...shows()].slice(0, 500));
  return !on;
}
const episodes = () => { const e = read("episodes", null); return { going: e?.going ?? [], heard: e?.heard ?? [] }; }; // kept on this device
export const startedEpisodes = () => episodes().going.map((e) => e.song);
export const episodeAt = (id) => episodes().going.find((e) => e.song.episode === id) ?? null;
export const heardEpisode = (id) => episodes().heard.includes(id);
export function saveEpisode(song, time) {
  const { going, heard } = episodes(), about = song.about?.slice(0, 400);
  write("episodes", { going: [{ song: { ...song, about }, time: Math.round(time) }, ...going.filter((e) => e.song.episode !== song.episode)].slice(0, 30), heard: heard.filter((id) => id !== song.episode) });
}
export function finishEpisode({ episode }) { const { going, heard } = episodes(); write("episodes", { going: going.filter((e) => e.song.episode !== episode), heard: [episode, ...heard.filter((id) => id !== episode)].slice(0, 1000) }); }
export function forgetEpisode(id) { const { going, heard } = episodes(); write("episodes", { going: going.filter((e) => e.song.episode !== id), heard: heard.filter((x) => x !== id) }); }

// ---- for accounts: everything that follows a person between devices, as separate items ----
const playSong = ({ title, artist, album, art_url, artist_id, album_id, genre, instrumental }) => ({ title, artist, album, art_url, artist_id, album_id, genre, instrumental });
export const synced = {
  song: { read: () => all().map((e) => [songKey(e.song), e]), write: (items) => write(KEY, items.sort((a, b) => b.at - a.at).slice(0, LIMIT)) },
  playlist: { read: () => playlists().map((p) => [String(p.id), p]), write: savePlaylists },
  rating: { read: () => ratings().map((r) => [songKey(r.song), r]), write: (items) => write("ratings", items.sort((a, b) => b.at - a.at).slice(0, 1000)) },
  play: {
    read: () => { const { songs, plays } = log(); return plays.filter(([, k]) => songs[k]).map(([at, k]) => [`${at} ${k}`, { at, song: playSong(songs[k]) }]); },
    write(items) {
      const { songs } = log(), last = new Map();
      items.sort((a, b) => b.at - a.at);
      for (const { song } of items) songs[songKey(song)] ??= song;
      saveLog({ songs, plays: items.map(({ at, song }) => [at, songKey(song)]) });
      for (const { at, song } of items) { const k = songKey(song), e = last.get(k); if (e) e.times++; else if (last.size < 100) last.set(k, { at, times: 1, song }); }
      return write("played-songs", [...last.values()]);
    },
  },
  show: { read: () => shows().map((s) => [String(s.id), s]), write: (items) => write("shows", items.sort((a, b) => b.at - a.at)) },
  words: { read: () => Object.entries(read("words", {})).map(([k, w]) => [k, { key: k, ...w }]), write: (items) => write("words", Object.fromEntries(items.map(({ key, ...w }) => [key, w]))) },
  video: { // only videos the person chose; the others are looked up again
    read: () => Object.entries(read("videos", {})).filter(([, v]) => v.chosen).map(([k, v]) => [k, { key: k, ...v }]),
    write: (items) => write("videos", { ...Object.fromEntries(Object.entries(read("videos", {})).filter(([, v]) => !v.chosen)), ...Object.fromEntries(items.map(({ key, ...v }) => [key, v])) }),
  },
};
export const syncState = { get: () => read("sync", null), set: (v) => write("sync", v), forget: () => localStorage.removeItem("sync") };
/** Takes a person's things out of this browser after they sign out. */
export function clearAll() {
  for (const k of [KEY, "playlists", "ratings", "history", "played-songs", "words", "videos", "searches", "met-people", "shows", "episodes", "sync"]) localStorage.removeItem(k);
}

// ---- settings ----
const DEFAULTS = { theme: "auto", service: "spotify", keepTrying: false, vibrate: true, country: "", playWith: "", autoplay: true, lyricStyle: "flow", smallPlayer: false, openSession: true };
export const settings = { ...DEFAULTS, ...read("settings", {}) };
export function set(key, value) { settings[key] = value; write("settings", settings); }
