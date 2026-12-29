// The test page's recognizer: everything happens in this page, nothing is sent.
const wording = {
  humOff: "Humming can't run on this test page. It needs the full app and an ACRCloud key.",
  tips: { listen: "This test page only knows the songs in the list. Turn the music up, or add this song's file to the list." },
  mic: {
    denied: "The microphone isn't available here. If you just allowed it, press the big button again. In the Claude app, open this page in Chrome, Edge or Safari instead.",
    insecure: "This view can't use the microphone. Open this page in Chrome, Edge or Safari instead.",
  },
};

const passcode = { get: () => "", set() {} }; // the test page has no server to protect
let songs = [];
const loadConfig = async () => ({ name: "Listen", modes: { listen: { ready: true, seconds: 10 }, hum: { ready: false, seconds: 13 } } });

async function identify(clip) {
  const pcm = new Int16Array((await clip.arrayBuffer()).slice(44));
  return identifySamples(Float32Array.from(pcm, (v) => v / 32768), 16000);
}

async function identifySamples(samples, rate) {
  const loud = samples.map(Math.abs).sort()[Math.floor(samples.length * 0.99)];
  if (loud < 0.004) return { status: "no_match", reason: "silent" };
  await ready;
  const song = bestMatch(await landmarks(samples, rate), songs);
  if (!song) return { status: "no_match", reason: "unknown" };
  const q = encodeURIComponent(`${song.title} ${song.artist}`), search = (url) => ({ url, direct: false });
  return { status: "match", mode: "listen", candidates: [{
    title: song.title, artist: song.artist, album: null, year: null, art_url: null, score: null,
    links: {
      spotify: search(`https://open.spotify.com/search/${q}`),
      youtube: search(`https://www.youtube.com/results?search_query=${q}`),
      apple_music: search(`https://music.apple.com/us/search?term=${q}`),
    } }] };
}

// ---- the list of known songs ----

const SAMPLES = JSON.parse(document.getElementById("samples").textContent);
const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

// Added songs are kept as landmarks, not audio, so they survive a reload.
const store = (mode, use) => new Promise((resolve) => {
  try {
    const open = indexedDB.open("known-songs", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("songs", { keyPath: "id" });
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      const r = use(open.result.transaction("songs", mode).objectStore("songs"));
      r.onsuccess = () => resolve(r.result); r.onerror = () => resolve(null);
    };
  } catch { resolve(null); }
});

async function decode(buffer) {
  const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(buffer);
  const mono = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) audio.getChannelData(c).forEach((v, i) => (mono[i] += v / audio.numberOfChannels));
  return { samples: mono, rate: audio.sampleRate };
}

const player = new Audio();
let playing = null;
function listSongs(note = "") {
  document.getElementById("known-note").textContent = note;
  document.getElementById("known").replaceChildren(...songs.map((song) => {
    const li = document.createElement("li"), text = document.createElement("span"), b = document.createElement("b"), by = document.createElement("span"), act = document.createElement("button");
    b.textContent = song.title; by.textContent = song.artist; by.className = "soft"; text.append(b, by);
    act.type = "button"; act.className = "quiet";
    if (song.mp3) {
      act.textContent = playing === song ? "Stop" : "Play";
      act.setAttribute("aria-label", `${act.textContent} ${song.title}`);
      act.addEventListener("click", () => {
        player.pause();
        if (playing === song) playing = null;
        else { playing = song; player.src = `data:audio/mpeg;base64,${song.mp3}`; player.play().catch(() => { playing = null; listSongs("Your browser blocked playback. Press Play again."); }); }
        listSongs();
      });
    } else {
      act.textContent = "Remove";
      act.setAttribute("aria-label", `Remove ${song.title}`);
      act.addEventListener("click", async () => { songs = songs.filter((s) => s !== song); await store("readwrite", (s) => s.delete(song.id)); listSongs(); });
    }
    li.append(text, act);
    return li;
  }));
}
player.addEventListener("ended", () => { playing = null; listSongs(); });

const ready = (async () => {
  songs = [...SAMPLES.map((s) => ({ ...s, marks: new Int32Array(0) })), ...((await store("readonly", (s) => s.getAll())) ?? [])];
  listSongs();
  for (const song of songs.filter((s) => s.mp3)) {
    const { samples, rate } = await decode(bytes(song.mp3).buffer);
    song.marks = await landmarks(samples, rate);
  }
})();

document.getElementById("add").addEventListener("change", async (e) => {
  const files = [...e.target.files], failed = [];
  await ready;
  for (const [i, file] of files.entries()) {
    listSongs(`Learning ${i + 1} of ${files.length}: ${file.name}`);
    try {
      const { samples, rate } = await decode(await file.arrayBuffer());
      const [left, ...rest] = file.name.replace(/\.[^.]+$/, "").split(" - ");
      const song = { id: file.name, title: rest.join(" - ") || left, artist: rest.length ? left : "Your file", marks: await landmarks(samples, rate) };
      songs = [...songs.filter((s) => s.id !== song.id), song];
      await store("readwrite", (s) => s.put(song));
    } catch { failed.push(file.name); }
  }
  e.target.value = "";
  listSongs(failed.length ? `Couldn't read: ${failed.join(", ")}` : "Added. Play it out loud and press the big button.");
});

// For when there is no microphone: a sample with noise added, through the same matcher.
document.getElementById("simulate").addEventListener("click", async (e) => {
  if (state !== "idle") return;
  e.target.disabled = true;
  try {
    await ready;
    const { samples, rate } = await decode(bytes(SAMPLES[Math.floor(Math.random() * SAMPLES.length)].mp3).buffer);
    const from = Math.floor(Math.random() * (samples.length - 10 * rate)), part = samples.slice(from, from + 10 * rate);
    const level = Math.sqrt(part.reduce((s, v) => s + v * v, 0) / part.length);
    const body = await identifySamples(part.map((v) => v + (Math.random() - 0.5) * 1.5 * level), rate);
    if (body.status === "match") showMatch(body); else showNothing(body.reason);
  } finally { e.target.disabled = false; }
});
