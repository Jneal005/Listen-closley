// Found songs, kept in this browser only. Audio is never stored.
const KEY = "found-songs", LIMIT = 200;

export function all() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

export function save(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, LIMIT))); return true; } catch { return false; }
}

export function add(song, mode) {
  const rest = all().filter((e) => !(e.song.title === song.title && e.song.artist === song.artist));
  return save([{ id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, at: Date.now(), mode, song }, ...rest]);
}

export function remove(id) { save(all().filter((e) => e.id !== id)); }
