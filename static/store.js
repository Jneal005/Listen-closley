// Everything the app remembers, kept in this browser only. Audio is never stored.
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };

// ---- songs ----
const KEY = "found-songs", LIMIT = 500;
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
const KEPT = ["title", "artist", "album", "year", "art_url", "genre", "seconds", "preview_url", "artist_id", "album_id", "links", "instrumental"];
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
  for (let most = PLAYS; most > 20; most = Math.floor(Math.min(most, plays.length) / 2)) { // if the browser is full, the oldest go first
    const kept = plays.slice(0, most), used = new Set(kept.map(([, k]) => k));
    if (write("history", { songs: Object.fromEntries(Object.entries(songs).filter(([k]) => used.has(k))), plays: kept })) break;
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

// ---- settings ----
const DEFAULTS = { theme: "auto", service: "spotify", keepTrying: false, vibrate: true, country: "", playWith: "", autoplay: true, lyricStyle: "flow", smallPlayer: false };
export const settings = { ...DEFAULTS, ...read("settings", {}) };
export function set(key, value) { settings[key] = value; write("settings", settings); }
