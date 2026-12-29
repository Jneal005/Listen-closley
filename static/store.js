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

// ---- songs whose preview was played, used only for suggestions ----
export const played = () => { const list = read("played-songs", []); return Array.isArray(list) ? list : []; };
export function addPlayed(song) {
  const old = played().find((e) => same(e.song, song)), { title, artist, artist_id, genre } = song;
  write("played-songs", [{ at: Date.now(), times: (old?.times ?? 0) + 1, song: { title, artist, artist_id, genre } }, ...played().filter((e) => !same(e.song, song))].slice(0, 100));
}
export const forgetPlayed = () => write("played-songs", []);

// ---- settings ----
const DEFAULTS = { theme: "auto", service: "spotify", keepTrying: false, vibrate: true, country: "" };
export const settings = { ...DEFAULTS, ...read("settings", {}) };
export function set(key, value) { settings[key] = value; write("settings", settings); }
