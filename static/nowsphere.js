// The picture of the song that's playing, inside the glass sphere, with the sound waves round it.
import { $, el } from "./ui.js";
import { drawSphere } from "./sphere.js";
import { current, isPlaying, position, toggle } from "./player.js";
import { hear, loudness } from "./hear.js";

const still = matchMedia("(prefers-reduced-motion: reduce)");
const levels = new Array(17).fill(0);
let canvas = null, back = null, picture = null, shown = null, url = null;
let moved = 0, clock = 0, last = 0, calm = 0, running = false;

export function nowSphere() {
  canvas = el("canvas", { "aria-hidden": "true" });
  back = el("img", { className: "back", alt: "", hidden: true, referrerPolicy: "no-referrer" });
  // The play button below does the same, so this one is only for pressing the picture.
  const ball = el("button", { type: "button", className: "ball", tabIndex: -1, "aria-hidden": "true", on: { click: toggle } }, canvas);
  for (const type of ["playerchange", "soundchange"]) addEventListener(type, change);
  for (const type of ["resize", "themechange"]) addEventListener(type, () => wake());
  document.addEventListener("visibilitychange", () => wake());
  new ResizeObserver(() => wake()).observe(ball);
  return el("div", { id: "show" }, back, ball);
}
function change() {
  const song = current();
  if (!song) { shown = null; return; }
  if (song !== shown) { shown = song; clock = 0; }
  if (song.art_url !== url) {
    url = song.art_url; picture = null; back.hidden = true;
    if (url) {
      const mine = new Image();
      mine.referrerPolicy = "no-referrer";
      mine.onload = () => { if (url === song.art_url) { picture = mine; back.src = mine.src; back.hidden = false; wake(); } };
      mine.src = url;
    }
  }
  wake();
}
function wake() { calm = 0; if (!running) { running = true; last = performance.now(); requestAnimationFrame(step); } }
function step(now) {
  if (!shown || document.hidden || !canvas.clientWidth) { running = false; return; }
  if (now - last >= 15 || still.matches) {
    const passed = Math.max(0, Math.min(now - last, 100)) / 1000, { how, time } = position(), playing = isPlaying();
    last = now;
    if (playing) clock += passed;
    calm = playing ? 0 : calm + passed;
    // The sound at the front is the newest; it takes about half a second to travel round to the back.
    const steps = playing ? hear(shown) : null, at = how === "preview" ? time : clock;
    for (let i = 0; i < 17; i++) levels[i] = playing && !still.matches ? loudness(shown, steps, at - (16 - i) * 0.035) : 0;
    if (!still.matches) moved += passed * (playing ? 1 : Math.max(0, 1 - calm / 2));
    drawSphere(canvas, { mode: "listen", state: "recording", levels, time: moved, ease: still.matches ? 1 : 0.45, cover: { image: picture, letter: (shown.title.match(/[\p{L}\p{N}]/u) ?? ["?"])[0].toUpperCase() } });
  }
  if (still.matches || calm > 2.5) { running = false; return; } // at rest: nothing more to draw
  requestAnimationFrame(step);
}
