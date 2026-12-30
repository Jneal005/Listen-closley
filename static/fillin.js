// Songs from an imported library come without covers. The ones on screen get theirs from
// Apple's catalogue, one at a time and slowly, because Apple limits how often it may be asked.
import { art } from "./ui.js";
import { songCover } from "./api.js";
import * as store from "./store.js";

const PAUSE = 3500, tried = new Set();
let waiting = [], busy = false, found = [];
const seen = new IntersectionObserver((all) => {
  for (const { target, isIntersecting } of all) {
    waiting = waiting.filter((b) => b !== target);
    if (isIntersecting) waiting.push(target);
  }
  work();
}, { rootMargin: "100px" });

/** Called for the covers on a page; ignores songs that have one. */
export function watch(b) {
  if (b.watched || !b.song?.bare || b.song.art_url) return;
  b.watched = true;
  seen.observe(b);
}
async function work() {
  if (busy) return;
  busy = true;
  while (waiting.length) {
    const b = waiting.shift(), { song } = b, id = store.songKey(song);
    if (!b.isConnected || song.art_url || tried.has(id)) continue;
    let wait = PAUSE;
    try {
      const { song: s } = await songCover(song);
      tried.add(id);
      if (s?.art_url) {
        const more = Object.fromEntries(["art_url", "album_id", "artist_id", "seconds", "genre", "year"].filter((k) => s[k] != null && song[k] == null).map((k) => [k, s[k]]));
        Object.assign(song, more);
        found.push([id, more]);
        for (const other of document.querySelectorAll(".play")) if (other.song && store.songKey(other.song) === id) { Object.assign(other.song, more); other.querySelector(".art")?.replaceWith(art(other.song)); }
      }
    } catch { wait = 60000; } // Apple is busy, so leave it alone for a while
    if (found.length >= 8) keep();
    await new Promise((r) => setTimeout(r, wait));
  }
  busy = false;
  keep();
}
function keep() { if (found.length) store.fillIn(new Map(found)); found = []; }
addEventListener("pagehide", keep);
document.addEventListener("visibilitychange", () => { if (document.hidden) keep(); });
addEventListener("popstate", keep);
