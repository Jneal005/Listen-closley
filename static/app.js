import { record, MicError } from "./recorder.js";
import { mountLogo, playLogo, feedLogo } from "./logo.js";
import * as history from "./history.js";
import { loadConfig, identify, passcode, wording } from "./api.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter((k) => k != null));
  return node;
};

const TEXT = {
  listen: { label: "Tap to listen", hint: "Play the song near your device, then press the button.", busy: "Finding the song…" },
  hum: { label: "Tap to hum", hint: "Hum, sing or whistle the main tune for about 13 seconds.", busy: "Comparing tunes…" },
};
const TIPS = {
  listen: "Move closer to the speaker or turn the music up, then try again.",
  hum: "Hum the most recognisable part, steadily, for 10 to 15 seconds. A quiet room helps.",
};

let config = { name: "", modes: { listen: { ready: true, seconds: 10 }, hum: { ready: true, seconds: 13 } } };
let mode = "listen", state = "idle", abort = null;
const levels = new Array(17).fill(0);

// ---- finder ----

function setState(next) {
  state = document.body.dataset.state = next;
  const t = TEXT[mode], ready = config.modes[mode].ready;
  $("label").textContent = { idle: t.label, opening: "Starting…", recording: String(config.modes[mode].seconds), sending: t.busy }[next];
  $("hint").textContent =
    !ready ? (mode === "hum" ? (wording.humOff ?? "Humming isn't switched on yet. It needs an ACRCloud key on the server.") : "No song service is set up on the server.")
    : next === "recording" ? "Listening. Press again to cancel."
    : next === "sending" ? "The microphone is off." : t.hint;
  $("listen").disabled = !ready || next === "sending";
  document.querySelectorAll("[name=mode]").forEach((r) => (r.disabled = next !== "idle"));
  if (next !== "recording") { levels.fill(0); feedLogo(null); }
  draw();
}

async function start() {
  if (abort) return abort.abort();
  if (config.locked && !passcode.get()) return askPasscode();
  abort = new AbortController();
  $("result").hidden = true;
  setState("opening");
  try {
    const clip = await record({
      seconds: config.modes[mode].seconds,
      signal: abort.signal,
      onStart: () => setState("recording"),
      onLevel: (rms, left) => {
        levels.push(Math.min(1, Math.max(0, (20 * Math.log10(rms + 1e-6) + 60) / 48)));
        levels.shift();
        $("label").textContent = String(Math.max(1, Math.ceil(left)));
        draw();
        feedLogo(levels);
      },
    });
    if (!clip) return;
    setState("sending");
    const body = await identify(clip, mode);
    if (body.error?.code === "passcode") { passcode.set(""); askPasscode(body.error.message); }
    else if (body.error) showProblem(body.error.message);
    else if (body.status === "match") showMatch(body);
    else showNothing(body.reason);
  } catch (err) {
    showProblem(err instanceof MicError ? (wording.mic?.[err.code] ?? err.message) : "Couldn't reach the server. Check that it's running and that you're online, then try again.");
  } finally {
    abort = null;
    setState("idle");
  }
}

// Playing songs show as bars; humming shows as one tune line.
function draw() {
  const c = $("level"), dpr = window.devicePixelRatio || 1;
  const w = (c.width = c.clientWidth * dpr), h = (c.height = c.clientHeight * dpr), g = c.getContext("2d");
  g.strokeStyle = getComputedStyle(document.body).getPropertyValue("--on");
  g.lineCap = g.lineJoin = "round";
  const live = state === "recording", n = levels.length, step = w / n;
  const value = (i) => (live ? levels[i] : mode === "hum" ? 0.5 + 0.35 * Math.sin(i * 0.95) : 0.25 + 0.5 * Math.abs(Math.sin(i * 1.3) * Math.cos(i * 0.4)));
  g.beginPath();
  if (mode === "listen") {
    g.lineWidth = step * 0.5;
    for (let i = 0; i < n; i++) {
      const x = step * (i + 0.5), half = Math.max(0.5, (value(i) * (h - step)) / 2);
      g.moveTo(x, h / 2 - half); g.lineTo(x, h / 2 + half);
    }
  } else {
    g.lineWidth = step * 0.5;
    const y = (i) => h - step / 2 - value(i) * (h - step);
    g.moveTo(step / 2, y(0));
    for (let i = 1; i < n; i++) {
      const x0 = step * (i - 0.5), x1 = step * (i + 0.5), mid = (x0 + x1) / 2;
      g.bezierCurveTo(mid, y(i - 1), mid, y(i), x1, y(i));
    }
  }
  g.stroke();
}

// ---- results ----

function show(...kids) {
  $("result").replaceChildren(...kids);
  $("result").hidden = false;
  $("result").focus({ preventScroll: true });
  $("result").scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

function art(song) {
  const box = el("div", { className: "art" }), letter = (song.title.match(/[\p{L}\p{N}]/u) ?? ["?"])[0].toUpperCase();
  if (!song.art_url) { box.textContent = letter; return box; }
  const img = el("img", { src: song.art_url, alt: "", loading: "lazy", referrerPolicy: "no-referrer" });
  img.addEventListener("error", () => { box.textContent = letter; });
  box.append(img);
  return box;
}

function songCard(song) {
  const link = (key, name) => el("a", { href: song.links[key].url, target: "_blank", rel: "noopener noreferrer" },
    name, song.links[key].direct ? null : el("small", { textContent: "search" }));
  return el("article", { className: "song" },
    art(song),
    el("div", {},
      el("h2", { textContent: song.title }),
      el("p", { textContent: song.artist }),
      el("p", { className: "meta", textContent: [song.album, song.year].filter(Boolean).join(", ") })),
    el("div", { className: "links" }, link("spotify", "Spotify"), link("youtube", "YouTube"), link("apple_music", "Apple Music")));
}

function keep(song, from) {
  if (!history.add(song, from)) toast("This browser won't save the song. Private browsing may be on.");
  showHistory();
}

function showMatch({ candidates, mode: from }) {
  setTimeout(playLogo, 50); // after the button is back at rest
  if (from === "listen") { show(songCard(candidates[0])); keep(candidates[0], from); }
  else showGuesses(candidates);
}

function showGuesses(songs) {
  const rows = songs.map((song) => {
    const fill = el("i");
    fill.style.width = `${song.score ?? 0}%`;
    const b = el("button", { type: "button" },
      el("b", { textContent: song.title }),
      el("span", { className: "score", textContent: song.score == null ? "" : `${song.score}%` }),
      el("span", { className: "soft", textContent: [song.artist, song.year].filter(Boolean).join(", ") }),
      el("span", { className: "bar" }, fill));
    b.addEventListener("click", () => {
      const back = el("button", { type: "button", className: "quiet", textContent: "Back to the guesses" });
      back.addEventListener("click", () => showGuesses(songs));
      show(songCard(song), back);
      keep(song, "hum");
    });
    return el("li", {}, b);
  });
  show(el("h2", { textContent: songs.length > 1 ? "Which one is it?" : "Is it this one?" }),
    el("p", { className: "soft", textContent: "These are guesses from your tune, best first. Pick one to open it." }),
    el("ol", { className: "guess" }, ...rows));
}

function retry() {
  const b = el("button", { type: "button", className: "solid", textContent: "Try again" });
  b.addEventListener("click", start);
  return b;
}
function showNothing(reason) {
  const silent = reason === "silent";
  show(el("h2", { textContent: silent ? "No sound came through" : "No match" }),
    el("p", { textContent: silent ? "Check that the right microphone is selected and isn't muted, then try again." : (wording.tips?.[mode] ?? TIPS[mode]) }), retry());
}
function showProblem(message) { show(el("h2", { textContent: "That didn't work" }), el("p", { textContent: message }), retry()); }

function askPasscode(problem) {
  const input = el("input", { id: "passcode", type: "password", autocomplete: "current-password", required: true });
  const form = el("form", {},
    el("h2", { textContent: "Enter the passcode" }),
    el("p", { textContent: problem ?? "This keeps strangers from using up the song lookups. You only type it once on this device." }),
    el("label", { htmlFor: "passcode", textContent: "Passcode" }), input,
    el("button", { type: "submit", className: "solid", textContent: "Save" }));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    passcode.set(input.value.trim());
    show(el("h2", { textContent: "Passcode saved" }), el("p", { textContent: "Press the big button when the music is playing." }));
  });
  show(form);
  input.focus();
}

// ---- history ----

function showHistory() {
  const list = history.all();
  $("empty").hidden = list.length > 0;
  $("clear").hidden = list.length === 0;
  $("history").replaceChildren(...list.map((entry) => {
    const { song, at } = entry;
    const day = new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    const open = el("button", { type: "button", className: "open" }, art(song),
      el("span", {}, el("b", { textContent: song.title }), el("span", { className: "soft", textContent: `${song.artist}, ${day}` })));
    open.addEventListener("click", () => { if (state === "idle") show(songCard(song)); });
    const del = el("button", { type: "button", className: "quiet", textContent: "Delete" });
    del.setAttribute("aria-label", `Delete ${song.title}`);
    del.addEventListener("click", () => { history.remove(entry.id); undoable("Song deleted.", list); });
    return el("li", {}, open, del);
  }));
}

function undoable(message, before) {
  showHistory();
  const undo = el("button", { type: "button", textContent: "Undo" });
  undo.addEventListener("click", () => { history.save(before); showHistory(); $("toast").hidden = true; });
  toast(message, undo);
}

let toastTimer;
function toast(message, ...extra) {
  $("toast").replaceChildren(message, ...extra);
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 7000);
}

// ---- start up ----

$("listen").addEventListener("click", start);
$("clear").addEventListener("click", () => { const before = history.all(); history.save([]); undoable("All songs deleted.", before); });
document.querySelectorAll("[name=mode]").forEach((r) => r.addEventListener("change", () => {
  mode = document.body.dataset.mode = r.value;
  $("result").hidden = true;
  setState("idle");
}));
addEventListener("resize", draw);
document.querySelector("[name=mode][value=listen]").checked = true;
showHistory();
setState("idle");
try {
  config = await loadConfig();
  document.title = config.name;
  mountLogo($("name"), config.name);
  if (state === "idle") setState("idle");
} catch {
  showProblem("Couldn't reach the server. Check that it's running, then reload the page.");
}
