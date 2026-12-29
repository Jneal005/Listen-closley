// The offline matcher from app/recognizers/local.py, in the browser.
const M_RATE = 11025, WIN = 1024, HOP = 256, BINS = 512, FAN_OUT = 10, MAX_GAP = 63, MIN_VOTES = 12, MIN_LEAD = 1.5;

async function toRate(samples, rate) {
  if (rate === M_RATE) return samples;
  const off = new OfflineAudioContext(1, Math.ceil((samples.length * M_RATE) / rate), M_RATE);
  const buf = off.createBuffer(1, samples.length, rate);
  buf.copyToChannel(samples, 0);
  const src = off.createBufferSource();
  src.buffer = buf; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0);
}

const hann = Float32Array.from({ length: WIN }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WIN));
const cosT = Float64Array.from({ length: WIN / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / WIN));
const sinT = Float64Array.from({ length: WIN / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / WIN));
const flip = Uint16Array.from({ length: WIN }, (_, i) => { let r = 0; for (let b = 0; b < 10; b++) r |= ((i >> b) & 1) << (9 - b); return r; });

function fft(re, im) {
  for (let size = 2; size <= WIN; size *= 2) {
    const half = size / 2, step = WIN / size;
    for (let a = 0; a < WIN; a += size) for (let k = 0; k < half; k++) {
      const c = cosT[k * step], s = sinT[k * step], i = a + k, j = i + half;
      const x = re[j] * c - im[j] * s, y = re[j] * s + im[j] * c;
      re[j] = re[i] - x; im[j] = im[i] - y; re[i] += x; im[i] += y;
    }
  }
}

const breathe = () => new Promise((r) => setTimeout(r));

// Pairs [hash, frame, hash, frame, ...]
async function landmarks(samples, rate) {
  const x = await toRate(samples, rate), frames = Math.floor((x.length - WIN) / HOP) + 1;
  if (frames < 1) return new Int32Array(0);
  const spec = new Float32Array(frames * BINS), re = new Float64Array(WIN), im = new Float64Array(WIN);
  let low = Infinity;
  for (let t = 0; t < frames; t++) {
    for (let i = 0; i < WIN; i++) { re[flip[i]] = x[t * HOP + i] * hann[i]; im[i] = 0; }
    fft(re, im);
    for (let f = 0; f < BINS; f++) {
      const v = Math.log(Math.hypot(re[f], im[f]) / (WIN / 2) + 1e-7);
      spec[t * BINS + f] = v;
      if (v < low) low = v;
    }
    if (t % 1500 === 1499) await breathe();
  }
  for (let t = 0; t < frames; t++) spec.fill(low, t * BINS, t * BINS + 4);
  const sample = spec.filter((_, i) => i % 7 === 0).sort(), floor = sample[sample.length >> 1] + 1;
  const freqs = [], times = [];
  for (let t = 0; t < frames; t++) {
    next: for (let f = 4; f < BINS; f++) {
      const v = spec[t * BINS + f];
      if (v <= floor) continue;
      for (let df = 1; df <= 12; df++) if ((f + df < BINS && spec[t * BINS + f + df] > v) || (f >= df && spec[t * BINS + f - df] > v)) continue next;
      for (let u = Math.max(0, t - 7); u <= Math.min(frames - 1, t + 7); u++)
        for (let g = Math.max(0, f - 12); g <= Math.min(BINS - 1, f + 12); g++) if (spec[u * BINS + g] > v) continue next;
      freqs.push(f); times.push(t);
    }
    if (t % 1500 === 1499) await breathe();
  }
  const out = [];
  for (let i = 0; i < freqs.length; i++) for (let j = i + 1, n = 0; j < freqs.length && n < FAN_OUT; j++) {
    const gap = times[j] - times[i];
    if (gap > MAX_GAP) break;
    if (gap > 0) { out.push((freqs[i] << 15) | (freqs[j] << 6) | gap, times[i]); n++; }
  }
  return Int32Array.from(out);
}

// songs: [{ title, artist, marks }]. Returns the matching song or null.
function bestMatch(clipMarks, songs) {
  const clip = new Map();
  for (let i = 0; i < clipMarks.length; i += 2) {
    const list = clip.get(clipMarks[i]);
    if (list) list.push(clipMarks[i + 1]); else clip.set(clipMarks[i], [clipMarks[i + 1]]);
  }
  const ranked = songs.map((song) => {
    const offsets = new Map(), m = song.marks;
    for (let i = 0; i < m.length; i += 2) for (const t of clip.get(m[i]) ?? []) offsets.set(m[i + 1] - t, (offsets.get(m[i + 1] - t) ?? 0) + 1);
    let votes = 0;
    for (const [o, n] of offsets) votes = Math.max(votes, n + (offsets.get(o + 1) ?? 0));
    return { song, votes };
  }).sort((a, b) => b.votes - a.votes);
  const [first, second] = ranked;
  if (!first || first.votes < MIN_VOTES || (second && first.votes < MIN_LEAD * second.votes)) return null;
  return first.song;
}
