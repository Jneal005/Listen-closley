// How loud a song is from moment to moment, so the sphere can move to it. Only Apple's preview can
// be read: it's fetched once more and measured here, in memory. YouTube and Apple Music don't let
// a page hear their players, so there the preview's rhythm is used, going round and round.
const STEP = 1 / 40, seen = new Map();

/** Loudness for each step, 0 to 1, or null if the preview can't be read. */
async function measure(url) {
  const res = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(20000) });
  if (!res.ok) return null;
  const Context = self.OfflineAudioContext || self.webkitOfflineAudioContext;
  const sound = await new Context(1, 1, 22050).decodeAudioData(await res.arrayBuffer());
  const data = sound.getChannelData(0), hop = Math.round(sound.sampleRate * STEP), low = 1 - Math.exp((-2 * Math.PI * 150) / sound.sampleRate);
  const all = [], bass = [];
  let b = 0;
  for (let i = 0; i + hop <= data.length; i += hop) {
    let x = 0, y = 0;
    for (let j = i; j < i + hop; j++) { b += low * (data[j] - b); x += data[j] * data[j]; y += b * b; }
    all.push(Math.sqrt(x / hop)); bass.push(Math.sqrt(y / hop));
  }
  // Each song is measured against itself, so quiet ones move as much as loud ones.
  const even = (list) => { const order = [...list].sort((p, q) => p - q), lo = order[Math.floor(order.length * 0.1)], hi = order[Math.floor(order.length * 0.96)]; return list.map((v) => (hi - lo > 1e-4 ? Math.min(1, Math.max(0, (v - lo) / (hi - lo))) : 0)); };
  const e = even(all), d = even(bass);
  return e.map((v, i) => 0.45 * v + 0.55 * d[i]);
}
export function hear(song) {
  const url = song.preview_url;
  if (!url?.startsWith("https://audio-ssl.itunes.apple.com/")) return null;
  if (!seen.has(url)) {
    const entry = { steps: null };
    seen.set(url, entry);
    if (seen.size > 20) seen.delete(seen.keys().next().value);
    measure(url).then((steps) => { if (steps?.some((v) => v > 0)) entry.steps = steps; }).catch(() => { /* a made-up beat does it */ });
  }
  return seen.get(url).steps;
}
/** The loudness at a moment of the song. Without a preview: a calm beat of the song's own speed. */
export function loudness(song, steps, seconds) {
  if (seconds < 0) return 0;
  if (steps) { const at = (seconds / STEP) % steps.length, i = Math.floor(at); return steps[i] + ((steps[(i + 1) % steps.length]) - steps[i]) * (at - i); }
  let n = 7;
  for (const c of `${song.title}${song.artist}`) n = (n * 31 + c.charCodeAt(0)) % 9973;
  const beat = (seconds * (84 + (n % 44))) / 60, fall = (x, k) => Math.exp(-k * (x % 1));
  return 0.12 + 0.6 * fall(beat, 5) * (Math.floor(beat) % 4 ? 0.8 : 1) + 0.28 * fall(beat * 2, 6) * (0.6 + 0.4 * Math.sin(seconds * 0.35 + n));
}
