// Thumbs up and down: what to suggest more of and less of. Separate from the heart,
// which keeps a song in the library.
import { el, icon, toast } from "./ui.js";
import * as store from "./store.js";

const SAY = { 1: "More like this", "-1": "Less like this" };
export const lead = (name) => name.split(/\s*(?:,|&|\bfeat\b\.?|\bfeaturing\b)\s*/i)[0].toLowerCase();

export function rate(song, value) {
  const now = store.rate(song, value);
  toast(now > 0 ? "Thumbs up. Discover will suggest more like this." : now < 0 ? "Thumbs down. Discover will suggest less like this." : "Thumb taken back.");
  return now;
}

/** One thumb. `text` shows the words beside it. `then` runs after a press. */
export function thumb(song, value, { text = false, then } = {}) {
  const b = el("button", { type: "button", className: `rate ${text ? "outline" : "round"}`, "aria-label": text ? SAY[value] : `${SAY[value]}: ${song.title}`, "aria-pressed": String(store.rating(song) === value),
    on: { click: () => { const now = rate(song, value); then?.(now); } } }, icon(value > 0 ? "thumbup" : "thumbdown"), text && SAY[value]);
  return Object.assign(b, { rated: song, thumb: value });
}
export const thumbs = (song, options) => [thumb(song, 1, options), thumb(song, -1, options)];
// The same song can be on screen in several places.
addEventListener("ratingchange", () => { for (const b of document.querySelectorAll(".rate")) b.setAttribute("aria-pressed", String(store.rating(b.rated) === b.thumb)); });

/** A test for suggestions: not a song with a thumb down, nor an artist with two more down than up. */
export function wanted() {
  const down = new Set(), artists = new Map();
  for (const { song, value } of store.ratings()) {
    if (value < 0) down.add(store.songKey(song));
    artists.set(lead(song.artist), (artists.get(lead(song.artist)) ?? 0) + value);
  }
  return (song) => !down.has(store.songKey(song)) && !(artists.get(lead(song.artist)) <= -2);
}
