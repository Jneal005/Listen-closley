// A worker that splits a song, piece by piece. One worker does the sound (from waves to frequencies and back),
// one or two others run the four trained networks. The networks are Spleeter's, see /split/1/LICENSES.txt.
const SIZE = 4096, HOP = 1024, PAD = SIZE - HOP, FRAMES = 512, EDGE = 32, STEP = FRAMES - 2 * EDGE, BINS = 1024, HALF = SIZE / 2;
const reply = (m, move = []) => postMessage(m, move);

// ---- frequencies ----
const turn = new Uint16Array(SIZE), cos = new Float64Array(HALF), sin = new Float64Array(HALF), hann = new Float64Array(SIZE);
for (let i = 0; i < SIZE; i++) { let r = 0; for (let b = 0; b < 12; b++) r |= ((i >> b) & 1) << (11 - b); turn[i] = r; hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE); }
for (let i = 0; i < HALF; i++) { cos[i] = Math.cos((2 * Math.PI * i) / SIZE); sin[i] = -Math.sin((2 * Math.PI * i) / SIZE); }
const re = new Float64Array(SIZE), im = new Float64Array(SIZE);
/** In place. Swap the two for the way back. */
function fft(a, b) {
  for (let i = 0; i < SIZE; i++) { const j = turn[i]; if (j > i) { let t = a[i]; a[i] = a[j]; a[j] = t; t = b[i]; b[i] = b[j]; b[j] = t; } }
  for (let n = 2; n <= SIZE; n *= 2) {
    const h = n / 2, step = SIZE / n;
    for (let k = 0; k < h; k++) {
      const c = cos[k * step], s = sin[k * step];
      for (let i = k; i < SIZE; i += n) { const j = i + h, x = a[j] * c - b[j] * s, y = a[j] * s + b[j] * c; a[j] = a[i] - x; b[j] = b[i] - y; a[i] += x; b[i] += y; }
    }
  }
}

let total = 0, made = -PAD; // samples in the song; how far the result is
let tails = null, kept = new Map();
/** Left and right go through together, as the two halves of a complex number. */
function look({ piece, left, right }) {
  const size = new Float32Array(2 * FRAMES * BINS), A = new Float32Array(STEP * SIZE), B = new Float32Array(STEP * SIZE);
  for (let f = 0; f < FRAMES; f++) {
    const from = f * HOP;
    for (let i = 0; i < SIZE; i++) { re[i] = left[from + i] * hann[i]; im[i] = right[from + i] * hann[i]; }
    fft(re, im);
    for (let k = 0; k < BINS; k++) {
      const j = (SIZE - k) % SIZE;
      size[f * BINS + k] = Math.hypot(re[k] + re[j], im[k] - im[j]) / 2;
      size[(FRAMES + f) * BINS + k] = Math.hypot(im[k] + im[j], re[j] - re[k]) / 2;
    }
    if (f >= EDGE && f < EDGE + STEP) { A.set(re, (f - EDGE) * SIZE); B.set(im, (f - EDGE) * SIZE); }
  }
  kept.set(piece, [A, B]);
  reply({ piece, size }, [size.buffer]);
}
/** Every part gets its share of each frequency, by how strongly its network heard it. The shares add up to the song. */
function share({ piece, heard }) {
  const [A, B] = kept.get(piece), names = Object.keys(heard), n = names.length;
  kept.delete(piece);
  tails ??= Object.fromEntries(names.map((p) => [p, [new Float32Array(STEP * HOP + SIZE), new Float32Array(STEP * HOP + SIZE)]]));
  const masks = names.map(() => [new Float32Array(HALF + 1), new Float32Array(HALF + 1)]), sums = new Float64Array(n);
  for (let f = 0; f < STEP; f++) {
    for (let c = 0; c < 2; c++) {
      const at = (c * FRAMES + f + EDGE) * BINS;
      sums.fill(0);
      for (let k = 0; k < BINS; k++) {
        let all = 1e-10;
        for (let p = 0; p < n; p++) { const v = heard[names[p]][at + k]; all += v * v; }
        for (let p = 0; p < n; p++) { const v = heard[names[p]][at + k], m = (v * v + 1e-10 / n) / all; masks[p][c][k] = m; sums[p] += m; }
      }
      for (let p = 0; p < n; p++) masks[p][c].fill(sums[p] / BINS, BINS); // the networks don't hear above 11 kHz
    }
    const at = f * SIZE;
    for (let p = 0; p < n; p++) {
      const [ml, mr] = masks[p], [tl, tr] = tails[names[p]];
      for (let k = 0; k <= HALF; k++) {
        const j = (SIZE - k) % SIZE, ar = A[at + k], ai = B[at + k], br = A[at + j], bi = B[at + j];
        const lr = (ar + br) / 2 * ml[k], li = (ai - bi) / 2 * ml[k], rr = (ai + bi) / 2 * mr[k], ri = (br - ar) / 2 * mr[k];
        re[k] = lr - ri; im[k] = li + rr;
        if (j !== k) { re[j] = lr + ri; im[j] = rr - li; }
      }
      fft(im, re); // backwards
      for (let i = 0, o = f * HOP; i < SIZE; i++, o++) { const w = hann[i] / (SIZE * 1.5); tl[o] += re[i] * w; tr[o] += im[i] * w; }
    }
  }
  const skip = Math.max(0, -made), many = Math.max(0, Math.min(STEP * HOP, total - made) - skip), sound = {};
  for (const p of names) {
    const out = (sound[p] = new Int16Array(many * 2)), sides = tails[p];
    for (let c = 0; c < 2; c++) {
      const t = sides[c];
      for (let i = 0; i < many; i++) out[2 * i + c] = Math.max(-32768, Math.min(32767, Math.round(t[skip + i] * 32767)));
      t.copyWithin(0, STEP * HOP); t.fill(0, SIZE);
    }
  }
  made += STEP * HOP;
  reply({ piece, sound }, Object.values(sound).map((s) => s.buffer));
}

// ---- the networks ----
const nets = new Map();
let ort = null;
async function load({ names, base }) {
  const file = async (name) => { const hit = await self.caches?.match(base + name).catch(() => null); const res = hit ?? (await fetch(base + name)); if (!res.ok) throw new Error("download"); return res.arrayBuffer(); };
  ort = await import(`${base}ort.wasm.min.mjs`);
  Object.assign(ort.env.wasm, { numThreads: 1, wasmPaths: base, wasmBinary: await file("ort-wasm-simd-threaded.wasm") });
  for (const name of names) nets.set(name, await ort.InferenceSession.create(await file(`${name}.onnx`), { executionProviders: ["wasm"] }));
  reply({ loaded: true });
}
async function hear({ piece, size }) {
  const x = new ort.Tensor("float32", size, [2, 1, FRAMES, BINS]), heard = {};
  for (const [name, net] of nets) { const { y } = await net.run({ x }); heard[name] = y.data.slice(); y.dispose?.(); }
  reply({ piece, heard }, Object.values(heard).map((h) => h.buffer));
}

let line = Promise.resolve(); // one thing after the other
onmessage = ({ data }) => { line = line.then(() => (data.names ? load(data) : data.total != null ? void (total = data.total) : data.left ? look(data) : data.heard ? share(data) : hear(data))).catch((e) => reply({ problem: String(e?.message ?? e).slice(0, 200) })); };
