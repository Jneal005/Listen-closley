// Splits a person's own song into vocals, drums, bass and the other instruments. It all happens in this browser:
// neither the file nor the parts are sent anywhere. The parts are kept next to the files, in a store of their own.
import { $, el, icon, button, backButton, arrive, toast } from "./ui.js";
import { pause, isPlaying } from "./player.js";

export const PARTS = { vocals: "Vocals", drums: "Drums", bass: "Bass", other: "Instruments" };
const NAMES = Object.keys(PARTS), BASE = `${location.origin}/split/1/`, RATE = 44100, HEAD = 44;
const NEEDED = { "ort-wasm-simd-threaded.wasm": 14848852, "vocals.onnx": 9874642, "drums.onnx": 9874641, "bass.onnx": 9874640, "other.onnx": 9874641 };
const touch = matchMedia("(pointer: coarse)");

// ---- kept parts ----
let base = null;
const open = () => (base ??= new Promise((done, fail) => {
  const ask = indexedDB.open("listen-stems", 1);
  ask.onupgradeneeded = () => ask.result.createObjectStore("stems", { keyPath: "id" });
  ask.onsuccess = () => done(ask.result); ask.onerror = () => { base = null; fail(ask.error); };
}));
const store = (mode, job) => open().then((db) => new Promise((done, fail) => {
  const t = db.transaction("stems", mode), ask = job(t.objectStore("stems"));
  t.oncomplete = () => done(ask.result); t.onabort = t.onerror = () => fail(t.error ?? new Error());
}));
const forget = (id) => store("readwrite", (s) => s.delete(id));
addEventListener("fileremoved", (e) => { if (job?.id === e.detail) stop(); forget(e.detail).catch(() => {}); });

// ---- splitting ----
let job = null; // the one that's running: it goes on while someone looks around in Listen
const redraw = () => $("view-split").redraw?.();
const say = (words) => Object.assign(new Error(words), { said: true });

async function download(tell, gone) {
  const cache = await self.caches?.open("split-1").catch(() => null), all = Object.values(NEEDED).reduce((a, b) => a + b);
  let have = 0;
  for (const [name, size] of Object.entries(NEEDED)) {
    if (await cache?.match(BASE + name)) { have += size; tell(have / all); continue; }
    const res = await fetch(BASE + name, { signal: gone });
    if (!res.ok) throw say("The splitting tool couldn't be downloaded. Check your connection and try again.");
    const pieces = [], from = res.body.getReader();
    for (let got = 0; ;) { const { done, value } = await from.read(); if (done) break; pieces.push(value); got += value.length; tell(Math.min(1, (have + got) / all)); }
    have += size;
    await cache?.put(BASE + name, new Response(new Blob(pieces), { headers: { "Content-Type": res.headers.get("Content-Type") ?? "application/octet-stream" } })).catch(() => {});
  }
}
async function soundOf(blob) {
  if (blob.size > (touch.matches ? 600e6 : 1900e6)) throw say(`This file is too big to split here. ${touch.matches ? "Try it on a computer, or use" : "Use"} a shorter or smaller version, for example only the sound as an MP3.`);
  let sound;
  try { sound = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(await blob.arrayBuffer()); } catch { throw say("No sound could be read from this file. MP4 videos and MP3 music work best."); }
  if (sound.duration > 20 * 60) throw say("This is longer than 20 minutes. Use a shorter file.");
  if (sound.length < RATE) throw say("This is too short to split.");
  return sound;
}
function wav(samples) {
  const v = new DataView(new ArrayBuffer(HEAD)), text = (at, t) => [...t].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF"); v.setUint32(4, 36 + samples * 4, true); text(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); text(36, "data"); v.setUint32(40, samples * 4, true);
  return v.buffer;
}
/** A worker that answers one message at a time, in order. */
function helper(gone) {
  const w = new Worker("/splitter.js", { type: "module" }), waiting = [];
  const fail = (words) => { for (const [, no] of waiting.splice(0)) no(new Error(words)); };
  w.onmessage = ({ data }) => { const [yes, no] = waiting.shift() ?? []; if (data.problem) no?.(new Error(data.problem)); else yes?.(data); };
  w.onerror = (e) => { e.preventDefault(); fail(e.message || "worker"); };
  gone.addEventListener("abort", () => { w.terminate(); fail("stopped"); });
  return { ask: (m, move = []) => new Promise((yes, no) => { if (gone.aborted) return no(new Error("stopped")); waiting.push([yes, no]); w.postMessage(m, move); }), tell: (m) => w.postMessage(m) };
}
const SIZE = 4096, HOP = 1024, PAD = SIZE - HOP, FRAMES = 512, EDGE = 32, STEP = FRAMES - 2 * EDGE; // as in splitter.js

async function split(sound, tell, gone) {
  const cores = navigator.hardwareConcurrency ?? 2, many = touch.matches || cores < 4 ? 1 : cores < 8 ? 2 : 4; // a phone has less room
  const ears = Array.from({ length: many }, () => helper(gone)), waves = helper(gone);
  await Promise.all(ears.map((h, i) => h.ask({ names: NAMES.filter((_, n) => n % many === i), base: BASE })));
  const total = sound.length, left = sound.getChannelData(0), right = sound.numberOfChannels > 1 ? sound.getChannelData(1) : left;
  waves.tell({ total });
  const pieces = Math.ceil(Math.ceil((PAD + total) / HOP) / STEP), parts = Object.fromEntries(NAMES.map((n) => [n, [wav(total)]]));
  const cut = (side, from) => { const out = new Float32Array((FRAMES - 1) * HOP + SIZE), a = Math.max(0, from), b = Math.min(total, from + out.length); if (b > a) out.set(side.subarray(a, b), a - from); return out; };
  const look = (piece) => { if (piece >= pieces) return null; const from = (piece * STEP - EDGE) * HOP - PAD, l = cut(left, from), r = cut(right, from); const p = waves.ask({ piece, left: l, right: r }, [l.buffer, r.buffer]); p.catch(() => {}); return p; };
  let next = look(0), saving = null;
  for (let piece = 0; piece < pieces; piece++) {
    const { size } = await next;
    await saving;
    next = look(piece + 1); // made ready while the networks work
    const heard = Object.assign({}, ...(await Promise.all(ears.map((h) => h.ask({ piece, size })))).map((a) => a.heard));
    saving = waves.ask({ piece, heard }, Object.values(heard).map((h) => h.buffer)).then(({ sound: out }) => { for (const n of NAMES) parts[n].push(new Blob([out[n]])); });
    saving.catch(() => {});
    tell((piece + 1) / pieces);
  }
  await saving;
  return Object.fromEntries(NAMES.map((n) => [n, new Blob(parts[n], { type: "audio/wav" })]));
}
function stop() { job?.ender.abort(); job = null; redraw(); }

export async function start(file, blob) {
  if (job) return toast(`"${job.title}" is being split. One at a time.`);
  const mine = (job = { id: file.id, title: file.title, step: "Getting the splitting tool ready", part: 0, ender: new AbortController(), at: 0 }), gone = mine.ender.signal;
  const now = (step) => (part) => { if (job !== mine) return; if (mine.step !== step) { mine.step = step; mine.at = Date.now(); } mine.part = part; redraw(); };
  failures.delete(file.id);
  redraw();
  let awake = null;
  const hold = async () => { if (!document.hidden && job === mine) awake = await navigator.wakeLock?.request("screen").catch(() => null); }; // or the phone goes to sleep and everything stops
  document.addEventListener("visibilitychange", hold); hold();
  try {
    const room = await navigator.storage?.estimate?.().catch(() => null);
    if (room?.quota && (file.seconds || 300) * RATE * 16 > room.quota - room.usage) throw say("There isn't enough free room on this device for the four tracks.");
    await download(now("Downloading the splitting tool, only the first time"), gone);
    now("Reading the sound")(0);
    const sound = await soundOf(blob);
    if (gone.aborted) return;
    now("Splitting")(0);
    const parts = await split(sound, now("Splitting"), gone);
    if (gone.aborted) return;
    try { await store("readwrite", (s) => s.put({ id: file.id, at: Date.now(), seconds: sound.duration, parts })); } catch { throw say("There isn't enough free room on this device for the four tracks."); }
    job = null;
    if (document.body.dataset.view !== "split") toast(`"${file.title}" is split.`, el("a", { href: `#split-${file.id}` }, "Open"));
  } catch (e) {
    if (gone.aborted) return;
    failures.set(file.id, e.said ? e.message : e instanceof TypeError && /fetch|network|load/i.test(e.message) ? "The splitting tool couldn't be downloaded. Check your connection and try again." : `It stopped before the end (${String(e.message).slice(0, 80)}). ${touch.matches ? "The phone may be short of memory. Close other apps and try again, or do this one on a computer." : "Close other tabs and try again."}`);
    job = null;
  } finally { mine.ender.abort(); awake?.release?.().catch(() => {}); document.removeEventListener("visibilitychange", hold); redraw(); }
}
const failures = new Map();

// ---- playing the parts together ----
// Small pieces of all four are lined up a few seconds ahead, so they can't drift apart and little memory is used.
class Mixer {
  constructor({ parts, seconds }) { Object.assign(this, { parts, seconds, at: 0, playing: false, turn: 0, sources: new Set(), level: Object.fromEntries(NAMES.map((n) => [n, { on: true, volume: 1 }])) }); }
  gain(n) { const l = this.level[n]; return l.on ? l.volume : 0; }
  set(n, what) { Object.assign(this.level[n], what); this.knobs?.[n].gain.setTargetAtTime(this.gain(n), this.sound.currentTime, 0.02); }
  position() { return this.playing ? Math.max(0, Math.min(this.seconds, this.sound.currentTime - this.zero)) : this.at; }
  play() {
    if (this.playing) return;
    if (isPlaying()) pause();
    if (!this.sound) {
      this.sound = new AudioContext({ sampleRate: RATE });
      this.knobs = Object.fromEntries(NAMES.map((n) => { const k = this.sound.createGain(); k.gain.value = this.gain(n); k.connect(this.sound.destination); return [n, k]; }));
      this.still = el("audio", { src: URL.createObjectURL(new Blob([wav(RATE), new Uint8Array(RATE * 4)], { type: "audio/wav" })), loop: true }); // without it an iPhone on silent plays nothing
    }
    this.sound.resume(); this.still.play().catch(() => {});
    if (this.at >= this.seconds - 0.05) this.at = 0;
    this.playing = true; this.zero = this.sound.currentTime + 0.25 - this.at; this.ready = this.at;
    const turn = ++this.turn;
    clearInterval(this.clock); this.clock = setInterval(() => this.fill(turn), 400); this.fill(turn);
    this.change?.();
  }
  async fill(turn) {
    if (this.filling === turn || turn !== this.turn) return;
    this.filling = turn;
    try {
      while (turn === this.turn && this.ready < this.seconds && this.ready < this.position() + 4) {
        const from = Math.round(this.ready * RATE), many = Math.min(RATE, Math.round(this.seconds * RATE) - from);
        if (many < 1) break;
        const raw = await Promise.all(NAMES.map((n) => this.parts[n].slice(HEAD + from * 4, HEAD + (from + many) * 4).arrayBuffer()));
        if (turn !== this.turn) return;
        const when = this.zero + this.ready, late = this.sound.currentTime - when;
        if (late > 0) this.zero += late + 0.15; // reading was slow: everything moves on together
        raw.forEach((bytes, i) => {
          const pcm = new Int16Array(bytes), b = this.sound.createBuffer(2, pcm.length / 2, RATE), l = b.getChannelData(0), r = b.getChannelData(1), s = this.sound.createBufferSource();
          for (let k = 0; k < l.length; k++) { l[k] = pcm[2 * k] / 32768; r[k] = pcm[2 * k + 1] / 32768; }
          s.buffer = b; s.connect(this.knobs[NAMES[i]]); s.start(this.zero + this.ready); this.sources.add(s); s.onended = () => this.sources.delete(s);
        });
        this.ready += many / RATE;
      }
    } finally { if (this.filling === turn) this.filling = 0; }
    if (this.playing && this.position() >= this.seconds - 0.02) { this.pause(); this.at = 0; this.change?.(); }
  }
  pause() {
    if (!this.playing) return;
    this.at = this.position(); this.playing = false; this.turn++;
    clearInterval(this.clock);
    for (const s of this.sources) { s.onended = null; s.stop(); } this.sources.clear();
    this.still.pause();
    this.change?.();
  }
  seek(at) { const on = this.playing; this.pause(); this.at = Math.max(0, Math.min(this.seconds, at)); if (on) this.play(); else this.change?.(); }
  close() { this.pause(); this.sound?.close(); if (this.still) URL.revokeObjectURL(this.still.src); }
  /** What's heard now, as one file. */
  async mix() {
    const use = NAMES.filter((n) => this.gain(n) > 0), samples = (this.parts.vocals.size - HEAD) / 4, out = [wav(samples)];
    if (use.length === 1 && this.gain(use[0]) === 1) return this.parts[use[0]];
    for (let from = 0; from < samples; from += RATE * 10) {
      const many = Math.min(RATE * 10, samples - from), sum = new Float32Array(many * 2);
      for (const n of use) { const pcm = new Int16Array(await this.parts[n].slice(HEAD + from * 4, HEAD + (from + many) * 4).arrayBuffer()), g = this.gain(n); for (let i = 0; i < sum.length; i++) sum[i] += pcm[i] * g; }
      out.push(new Blob([Int16Array.from(sum, (v) => Math.max(-32768, Math.min(32767, Math.round(v))))]));
    }
    return new Blob(out, { type: "audio/wav" });
  }
}
let mixer = null;
const hush = () => { if (mixer?.playing && isPlaying()) mixer.pause(); };
addEventListener("soundchange", hush); addEventListener("playerstart", () => mixer?.pause());
addEventListener("viewchange", () => { if (document.body.dataset.view !== "split" && mixer) { mixer.close(); mixer = null; } });

async function save(blob, name) {
  const file = new File([blob], name.replace(/[\\/:*?"<>|]/g, "_"), { type: "audio/wav" });
  const load = () => { const a = el("a", { href: URL.createObjectURL(file), download: file.name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
  if (!touch.matches || !navigator.canShare?.({ files: [file] })) return load();
  try { await navigator.share({ files: [file] }); } catch (e) { if (e.name === "NotAllowedError") toast("It's ready.", el("button", { type: "button", on: { click: () => navigator.share({ files: [file] }).catch((err) => { if (err.name !== "AbortError") load(); }) } }, "Save")); else if (e.name !== "AbortError") load(); }
}
const time = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, "0")}`;

// ---- its page ----
/** `files` offers find(id) and keep(file), so this file doesn't need to know how files are stored. */
export function showSplit(root, id, { back, files }) {
  const turn = (root.turn = Symbol()), on = () => root.turn === turn && document.body.dataset.view === "split";
  let found = null, stems = null, shown = "", bar = null;
  root.replaceChildren(backButton(back), el("p", { className: "soft" }, "Loading…"));
  root.redraw = async () => {
    if (!on()) return;
    const running = job?.id === id, state = running ? "running" : "rest";
    if (running && shown === "running") return bar();
    if (!running && !stems) { stems = await store("readonly", (s) => s.get(id)).catch(() => null); if (!on() || (job?.id === id)) return; }
    shown = state;
    const { song, blob } = found, title = el("div", { className: "splithead" }, el("h2", { className: "title", tabIndex: -1 }, song.title), el("p", { className: "soft" }, song.artist));
    root.replaceChildren(backButton(back), title, ...(running ? working() : stems ? mixing(song) : asking(song, blob)));
  };
  const asking = (song, blob) => [el("div", { className: "panel" }, el("h3", {}, "Split this song"), el("p", {}, "Listen can separate it into four tracks: vocals, drums, bass and the other instruments. You can then play them together, switch any of them off, and save them."),
    failures.has(id) ? el("p", { role: "alert" }, failures.get(id)) : "", button("Split it", () => start({ id, title: song.title, seconds: song.seconds }, blob)),
    el("p", { className: "soft small" }, "It happens on this device, so nothing is uploaded. The first time, Listen downloads the splitting tool, about 55 MB, so Wi-Fi is best. A song takes from half a minute on a fast computer to several minutes on a phone. Keep Listen open until it's done."))];
  function working() {
    const words = el("p", { role: "status" }), left = el("p", { className: "soft" }), fill = el("i"), line = el("span", { className: "meter splitmeter", role: "progressbar", "aria-label": "Progress", "aria-valuemin": 0, "aria-valuemax": 100 }, fill);
    bar = () => {
      const part = Math.round(job.part * 100), spent = (Date.now() - job.at) / 1000, more = job.part > 0.05 ? (spent / job.part) * (1 - job.part) : 0;
      if (words.textContent !== `${job.step}…`) words.textContent = `${job.step}…`;
      fill.style.width = `${part}%`; line.setAttribute("aria-valuenow", part);
      left.textContent = `${part}%${more > 90 ? `, about ${Math.round(more / 60)} minutes left` : more > 5 ? `, about ${Math.ceil(more / 10) * 10} seconds left` : ""}`;
    };
    bar();
    return [el("div", { className: "panel splitting" }, words, line, left, button("Stop", stop, "outline"), el("p", { className: "soft small" }, "You can look around in Listen meanwhile. Keep it open, and your phone unlocked."))];
  }
  function mixing(song) {
    mixer?.close();
    const m = (mixer = new Mixer(stems)), name = (what) => `${song.artist === "My files" ? "" : `${song.artist} - `}${song.title} (${what}).wav`;
    const play = el("button", { type: "button", className: "solid mixplay", on: { click: () => (m.playing ? m.pause() : m.play()) } });
    const seek = el("input", { type: "range", min: 0, max: m.seconds, step: 0.1, value: 0, "aria-label": "Place in the song", on: { input: () => { dragging = true; clock.textContent = time(Number(seek.value)); }, change: () => { dragging = false; m.seek(Number(seek.value)); } } });
    const clock = el("span", { className: "soft" });
    let dragging = false;
    const rows = Object.fromEntries(NAMES.map((n) => {
      const flip = el("button", { type: "button", className: "flip", role: "switch", "aria-label": PARTS[n], on: { click: () => { m.set(n, { on: !m.level[n].on }); draw(); } } }, el("i"), PARTS[n]);
      const volume = el("input", { type: "range", min: 0, max: 1, step: 0.01, value: 1, "aria-label": `${PARTS[n]} volume`, on: { input: () => { m.set(n, { volume: Number(volume.value), on: true }); draw(); } } });
      return [n, { flip, row: el("li", {}, flip, volume, el("button", { type: "button", className: "outline", "aria-label": `Save ${PARTS[n].toLowerCase()}`, on: { click: () => save(stems.parts[n], name(PARTS[n].toLowerCase())) } }, "Save")) }];
    }));
    const only = (some) => { for (const n of NAMES) m.set(n, { on: some.includes(n) }); draw(); };
    const heard = () => NAMES.filter((n) => m.gain(n) > 0), words = () => { const h = heard(); return h.length === 4 ? "mix" : h.length === 3 ? `without ${PARTS[NAMES.find((n) => !h.includes(n))].toLowerCase()}` : h.map((n) => PARTS[n].toLowerCase()).join(" and "); };
    const work = (then) => async (e) => { const b = e.currentTarget, old = b.textContent; if (!heard().length) return toast("Switch on at least one track first."); b.disabled = true; b.textContent = "One moment…"; try { await then(await m.mix(), name(words())); } catch { toast("That didn't work. There may not be enough free room."); } b.disabled = false; b.textContent = old; };
    function draw() {
      for (const n of NAMES) { rows[n].flip.setAttribute("aria-checked", m.level[n].on); rows[n].row.classList.toggle("off", !m.level[n].on); }
      play.replaceChildren(icon(m.playing ? "pause" : "play")); play.setAttribute("aria-label", m.playing ? "Pause" : "Play");
      tick();
    }
    const tick = () => { if (!dragging) { seek.value = m.position(); clock.textContent = `${time(m.position())} of ${time(m.seconds)}`; } };
    m.change = draw;
    const ticker = setInterval(() => { if (mixer !== m) return clearInterval(ticker); if (m.playing) tick(); }, 250);
    draw();
    return [el("div", { className: "panel mixer" }, el("div", { className: "mixbar" }, play, seek, clock),
      el("div", { className: "playbuttons" }, button("Everything", () => only(NAMES), "outline"), button("Without vocals", () => only(NAMES.slice(1)), "outline"), button("Only vocals", () => only(["vocals"]), "outline")),
      el("ul", { className: "stems" }, NAMES.map((n) => rows[n].row)),
      el("div", { className: "playbuttons" }, button("Save what you hear", work(save), "solid"), button("Add it to my files", work(async (blob, title) => { await files.keep(new File([blob], title, { type: "audio/wav" })); }), "outline")),
      el("p", { className: "soft small" }, `Instruments is everything that isn't vocals, drums or bass. Traces of one track in another are normal. The four tracks take ${Math.round(NAMES.reduce((n, k) => n + stems.parts[k].size, 0) / 1e6)} MB on this device. Saved files are WAV. Share them only if the song is yours or you're allowed to.`),
      button("Delete the four tracks", async () => { await forget(id).catch(() => {}); mixer?.close(); mixer = null; stems = null; shown = ""; root.redraw(); }, "quiet"))];
  }
  files.find(id).then((got) => {
    if (!on()) return;
    if ($("toast").querySelector(`[href="#split-${id}"]`)) $("toast").hidden = true;
    if (!got?.blob) return root.replaceChildren(backButton(back), el("p", { className: "panel" }, "This file isn't on this device."));
    found = got; arrive(); root.redraw();
  });
}

/** A place to drop a song, in the Library under Files. */
export function splitDrop(files) {
  const input = el("input", { type: "file", id: "split-file", accept: "video/*,audio/*,.mkv,.m4v,.mov,.mp3,.m4a,.flac", on: { change: () => take(input.files) } });
  async function take([file]) {
    if (!file) return;
    if (job) return toast(`"${job.title}" is being split. One at a time.`);
    const got = await files.add(file);
    input.value = "";
    if (!got) return;
    location.hash = `#split-${got.song.file}`;
    if (!(await store("readonly", (s) => s.getKey(got.song.file)).catch(() => null))) start({ id: got.song.file, title: got.song.title, seconds: got.song.seconds }, got.blob);
  }
  const box = el("label", { className: "drop splitdrop", htmlFor: "split-file", on: {
    dragover: (e) => { e.preventDefault(); box.classList.add("over"); }, dragleave: () => box.classList.remove("over"),
    drop: (e) => { e.preventDefault(); box.classList.remove("over"); take(e.dataTransfer.files); },
  } }, input, el("b", {}, "Split a song into tracks"), el("span", { className: "soft" }, touch.matches ? "Choose an MP4 or music file to get vocals, drums, bass and instruments" : "Drop an MP4 or music file here, or press to choose one. You get vocals, drums, bass and instruments."));
  return box;
}
