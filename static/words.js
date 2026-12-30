// Where the words of a song come from. For now there is one source: words the person
// added, kept in this browser. A licensed lyrics service would be a second entry in
// SOURCES, with the same find(song), and nothing else would have to change.
import * as store from "./store.js";

const SOURCES = [{ name: "yours", find: async (song) => store.wordsFor(song) }];

/** { text, times?, shift? } or null. times: one start in seconds for each line. */
export async function findWords(song) {
  for (const source of SOURCES) {
    const found = await source.find(song);
    if (found) return { ...found, source: source.name };
  }
  return null;
}

const STAMP = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
const LABEL = /^\s*\[[^\]]*\]\s*$/; // [Chorus], or a file's [ar:Name]

/** Reads plain words, or timed ones (an .lrc file). Gives { lines: [{ text, gap }], times }. */
export function readWords(text) {
  const rows = text.replace(/^\ufeff/, "").split(/\r\n|\r|\n/), timed = [];
  const early = Number(text.match(/^\[offset:\s*([+-]?\d+)\s*\]/im)?.[1] ?? 0) / 1000;
  for (const row of rows) {
    const words = row.replace(STAMP, "").replace(/<\d+:\d+(?:[.:]\d+)?>/g, "").replace(/\s+/g, " ").trim();
    for (const [, m, s] of row.matchAll(STAMP)) timed.push([Math.max(0, m * 60 + Number(s.replace(":", ".")) - early), words]);
  }
  if (timed.length) {
    timed.sort((a, b) => a[0] - b[0]);
    return { lines: timed.map(([, words]) => ({ text: words })), times: timed.map(([t]) => t) };
  }
  const lines = [];
  let gap = false;
  for (const row of rows) {
    const words = row.replace(/\s+/g, " ").trim();
    if (!words || LABEL.test(words)) { gap = lines.length > 0; continue; }
    lines.push({ text: words, gap });
    gap = false;
  }
  return { lines, times: null };
}

/** A first guess at when each line starts: longer lines take longer, spread over the song. */
export function guessTimes(lines, seconds) {
  const long = lines.map((l) => 1.3 + 0.35 * l.text.split(" ").length), gaps = lines.map((l) => (l.gap ? 3 : 0));
  const all = long.reduce((a, b) => a + b, 0) + gaps.reduce((a, b) => a + b, 0);
  const start = seconds ? Math.min(14, seconds * 0.08) : 0, stretch = seconds ? (seconds * 0.93 - start) / all : 1;
  let t = start;
  return lines.map((_, i) => { t += gaps[i] * stretch; const mine = t; t += long[i] * stretch; return mine; });
}
