// Everything the app remembers, kept in this browser only. Audio is never stored.
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };

// ---- songs ----
const KEY = "found-songs", LIMIT = 500;
const same = (a, b) => a.title === b.title && a.artist === b.artist;

export const all = () => { const list = read(KEY, []); return Array.isArray(list) ? list : []; };
export const save = (list) => write(KEY, list.slice(0, LIMIT));
export const find = (song) => all().find((e) => same(e.song, song));

export function add(song, mode, fav = false) {
  const old = find(song);
  const entry = { id: old?.id ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`, at: Date.now(), mode, song: { ...old?.song, ...song }, fav: old?.fav ?? fav, times: (old?.times ?? 0) + 1 };
  return save([entry, ...all().filter((e) => !same(e.song, song))]);
}
export function change(song, edit) { save(all().map((e) => (same(e.song, song) ? { ...e, ...edit(e) } : e))); }
export function remove(song) { save(all().filter((e) => !same(e.song, song))); }

// ---- playlists ----
export const songKey = (s) => `${s.title}\n${s.artist}`.toLowerCase();
const KEPT = ["title", "artist", "album", "year", "art_url", "genre", "seconds", "preview_url", "artist_id", "album_id", "links"];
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

// ---- songs whose preview was played, used only for suggestions ----
export const played = () => { const list = read("played-songs", []); return Array.isArray(list) ? list : []; };
export function addPlayed(song) {
  const old = played().find((e) => same(e.song, song)), { title, artist, artist_id, genre } = song;
  write("played-songs", [{ at: Date.now(), times: (old?.times ?? 0) + 1, song: { title, artist, artist_id, genre } }, ...played().filter((e) => !same(e.song, song))].slice(0, 100));
}
export const forgetPlayed = () => write("played-songs", []);

// ---- settings ----
const DEFAULTS = { theme: "auto", service: "spotify", keepTrying: false, vibrate: true, country: "", playWith: "", autoplay: true };
export const settings = { ...DEFAULTS, ...read("settings", {}) };
export function set(key, value) { settings[key] = value; write("settings", settings); }
