// The words of the song that's playing, moving in time with it.
import { el, button, backButton, toast, undoable } from "./ui.js";
import { current, isPlaying, position, restart, seek, lyricVideo, videoId, canFind } from "./player.js";
import { findWords, readWords, guessTimes } from "./words.js";
import * as store from "./store.js";

const STYLES = { flow: "Flow", karaoke: "Karaoke", rise: "Rise", wave: "Wave", tilt: "Tilt" };
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let root = null, back = null, shown = null, typing = false, turn = 0;
let stage = null; // what's moving now: { song, lines, times, exact, shift, list, box, at, tapped }

export function showLyrics(where, links) { root = where; back = links.back; typing = false; draw(); }
const visible = () => root && document.body.dataset.view === "lyrics";
addEventListener("playerchange", () => { if (visible() && !typing && (current() !== shown || !stage)) draw(); });

async function draw(changing = false) {
  const song = (shown = current()), mine = ++turn;
  stage = null; typing = false;
  if (!song) return root.replaceChildren(backButton(back), el("h2", { className: "title" }, "Lyrics"),
    el("div", { className: "panel" }, el("h3", {}, "Nothing is playing"), el("p", {}, "Play a song, and its words show up here."), el("a", { href: "#charts", className: "solid" }, "Find a song")));
  const words = await findWords(song);
  if (mine !== turn) return;
  if (!words || changing) return askForWords(song, words);
  const { lines, times } = readWords(words.text), exact = words.times ?? times;
  const box = el("div", { className: "lyricstage" }), list = el("ol", { className: "words", tabIndex: -1 });
  list.append(...lines.map((l, i) => el("li", { className: l.gap ? "gap" : "" }, el("button", { type: "button", on: { click: () => stage?.tapped ? null : lineUp(i) } },
    el("span", { className: "ink" }, (l.text || "♪").split(" ").flatMap((w, n) => { const s = el("span", { className: "w" }, w); s.style.setProperty("--i", n); return n ? [" ", s] : [s]; }))))));
  if (song.art_url) box.append(el("img", { className: "glow", src: song.art_url, alt: "", referrerPolicy: "no-referrer" }));
  box.append(list);
  stage = { song, lines, exact, words, list, box, at: -2, touched: 0, times: null, shift: {} };
  stage.shift = { ...words.shift };
  for (const type of ["wheel", "touchmove", "pointerdown"]) list.addEventListener(type, () => { if (stage) stage.touched = performance.now(); }, { passive: true });
  dress();
  root.replaceChildren(head(song), box, tools());
  tick();
}
const head = (song) => el("div", { className: "lyrichead" }, backButton(back), el("div", {}, el("h2", {}, song.title), el("p", { className: "soft" }, song.artist)));
const style = () => (store.settings.lyricStyle in STYLES ? store.settings.lyricStyle : "flow");
function dress() {
  stage.box.dataset.style = stage.tapped ? "flow" : style();
  stage.at = -2;
}

function tools() {
  const how = position().how, clip = how === "preview";
  const note = stage.song.lyrics ? "This is the lyric video. Its timing can differ from the song's."
    : how === "apple" ? "Apple Music's player doesn't share where the song is. Press each line as you hear it."
    : clip ? "This preview is 30 seconds from inside the song. Press the line you hear, and the words follow from there."
    : stage.exact ? "Out of step? Press the line you hear, and the words line up."
    : "The timing is a guess so far. Press the line you hear and the words follow from there, or set it exactly by tapping along.";
  return el("div", { className: "lyrictools" },
    el("div", { className: "switch", role: "radiogroup", "aria-label": "Animation" }, Object.entries(STYLES).map(([value, text]) =>
      el("label", {}, el("input", { type: "radio", name: "lyricstyle", value, checked: style() === value, on: { change: () => { store.set("lyricStyle", value); dress(); } } }), el("span", {}, text)))),
    el("p", { className: "soft small" }, note),
    el("div", { className: "playbuttons" },
      how !== "apple" && button("Words earlier", () => nudge(0.5), "outline"), how !== "apple" && button("Words later", () => nudge(-0.5), "outline"),
      button("Tap along", tapAlong, "outline"), button("Change words", () => draw(true), "outline")));
}

// ---- keeping time ----
const slot = () => position().how ?? "youtube"; // a preview and a video each have their own start
function timesNow() {
  const { length, how } = position(), long = stage.song.seconds || (how === "youtube" ? length : 0) || 0;
  if (stage.exact) return stage.exact;
  if (!stage.times || Math.abs(stage.long - long) > 1) { stage.long = long; stage.times = guessTimes(stage.lines, long); }
  return stage.times;
}
const keepShift = () => store.saveWords(stage.song, { ...stage.words, shift: stage.shift });
function lineUp(i) {
  const { time } = position();
  stage.touched = 0;
  if (time == null) { stage.hand = i; return; }
  stage.shift[slot()] = timesNow()[i] + 0.05 - time;
  keepShift();
}
function nudge(by) {
  stage.shift[slot()] = (stage.shift[slot()] ?? 0) + by;
  keepShift();
  toast(by > 0 ? "Words come half a second earlier." : "Words come half a second later.");
}

let ticking = 0; // only the newest loop runs
function tick() { const mine = ++ticking; requestAnimationFrame(() => step(mine)); }
function step(mine) {
  if (mine !== ticking || !stage?.list.isConnected || !visible()) return;
  const { list, box, lines } = stage, { time } = position(), times = timesNow();
  let i, part = 0;
  if (stage.tapped) i = stage.tapped.length - 1;
  else if (time == null) i = stage.hand ?? -1;
  else {
    const t = time + (stage.shift[slot()] ?? 0);
    i = times.findLastIndex((x) => x <= t);
    if (i >= 0) { const natural = 0.9 + 0.42 * lines[i].text.split(" ").length, room = (times[i + 1] ?? t + natural) - times[i]; part = Math.min(1, (t - times[i]) / Math.max(0.2, stage.exact ? Math.min(room, natural * 1.6) : room)); }
  }
  if (i !== stage.at) {
    [...list.children].forEach((li, n) => { li.className = [lines[n].gap && "gap", n === i ? "now" : n === i + 1 ? "next" : n < i ? "past" : ""].filter(Boolean).join(" "); });
    list.children[stage.at]?.firstChild.removeAttribute("aria-current");
    list.children[i]?.firstChild.setAttribute("aria-current", "true");
    if (stage.at === -2) stage.jump = true;
    stage.at = i;
  }
  box.classList.toggle("moving", isPlaying());
  list.children[i]?.firstChild.style.setProperty("--p", `${part * 100}%`);
  // The line being sung glides to the middle, unless someone is scrolling.
  const row = list.children[Math.max(0, i)];
  if (row && performance.now() - stage.touched > 3500 && list.scrollHeight > list.clientHeight) {
    const goal = Math.max(0, Math.min(row.offsetTop + row.offsetHeight / 2 - list.clientHeight * 0.45, list.scrollHeight - list.clientHeight)), way = goal - (stage.y ?? list.scrollTop);
    stage.y = stage.jump || calm.matches || Math.abs(way) < 0.5 ? goal : (stage.y ?? list.scrollTop) + way * 0.09;
    list.scrollTop = stage.y;
  } else stage.y = null;
  stage.jump = false;
  requestAnimationFrame(() => step(mine));
}

// ---- tapping along ----
function tapAlong() {
  if (position().how !== "youtube") return toast(position().how === "preview" ? "Tapping along needs the full song. Choose YouTube in the player first." : "Tapping along works with YouTube. Choose it in the player first.");
  stage.tapped = [];
  stage.touched = 0;
  dress();
  const line = el("strong"), done = () => { stage.tapped = null; draw(); };
  const label = () => { line.textContent = stage.lines[stage.tapped.length]?.text || "♪"; };
  const tap = (e) => {
    e.preventDefault();
    if (!stage?.tapped) return;
    stage.tapped.push(Math.max(0, (position().time ?? 0) - 0.12)); // a finger is a little late
    if (stage.tapped.length < stage.lines.length) return label();
    const text = stage.lines.map((l, i) => (l.gap && i ? "\n" : "") + l.text).join("\n");
    if (!store.saveWords(stage.song, { text, times: stage.tapped, shift: {} })) toast("This browser has no room left for the timing.");
    else toast("Timing saved for this song.");
    done();
  };
  const big = el("button", { type: "button", className: "solid tap", on: { pointerdown: tap, keydown: (e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) tap(e); } } }, el("span", {}, "Tap when you hear"), line);
  label();
  root.querySelector(".lyrictools").replaceWith(el("div", { className: "lyrictools" }, big,
    el("p", { className: "soft small" }, "The song starts from the beginning. Tap, or press the space bar, each time a new line starts."),
    el("div", { className: "playbuttons" }, button("Go back a line", () => { if (!stage.tapped.length) return; const t = stage.tapped.pop(); seek(Math.max(0, t - 3)); label(); big.focus(); }, "outline"), button("Stop", done, "outline"))));
  restart();
  big.focus({ preventScroll: true });
}

// ---- adding words ----
function askForWords(song, old) {
  typing = false;
  const timed = old?.times?.map((t, i) => `[${String(Math.floor(t / 60)).padStart(2, "0")}:${(t % 60).toFixed(2).padStart(5, "0")}]${readWords(old.text).lines[i]?.text ?? ""}`).join("\n");
  const field = el("textarea", { id: "song-words", rows: 9, value: timed ?? old?.text ?? "", placeholder: "Paste the words here, one line under the other", "aria-label": `Words of ${song.title}`, required: true, maxLength: 20000, on: { input: () => { typing = !!field.value.trim(); } } });
  const file = el("input", { type: "file", accept: ".lrc,.txt,text/plain", hidden: true, on: { change: async () => { const f = file.files[0]; if (!f) return; if (f.size > 200000) return toast("That file is too big to be a song's words."); field.value = await f.text(); typing = true; } } });
  root.replaceChildren(head(song), el("form", { className: "panel wordsform", on: { submit: (e) => {
    e.preventDefault();
    if (!readWords(field.value).lines.length) return toast("There are no words in there yet.");
    // Lining up by hand only still holds if the lines start when they did before.
    const same = old && JSON.stringify(old.times ?? readWords(old.text).times) === JSON.stringify(readWords(field.value).times);
    if (!store.saveWords(song, { text: field.value, shift: same ? old.shift : undefined })) return toast("This browser has no room left for these words.");
    draw();
  } } },
    el("h3", {}, old ? "Change the words" : "Add the words once"),
    el("p", {}, old ? "Times in square brackets say when a line starts." : "They're kept in this browser and move with the song every time you play it. A YouTube transcript or a file with timed words (.lrc) keeps time by itself."),
    field, file,
    el("div", { className: "playbuttons" }, el("button", { className: "solid" }, "Show the words"), button("Choose a file", () => file.click(), "outline"),
      old && button("Cancel", () => draw(), "outline"),
      old && button("Remove words", () => { store.saveWords(song, null); draw(); undoable("Words removed.", () => { store.saveWords(song, old); if (visible()) draw(); }); }, "quiet")),
    el("p", { className: "web" }, el("a", { href: `https://genius.com/search?q=${encodeURIComponent(`${song.title} ${song.artist}`)}`, target: "_blank", rel: "noopener noreferrer" }, "Find the words on Genius"),
      !old && canFind() && !song.instrumental && el("button", { type: "button", className: "textlink", on: { click: lyricVideo } }, song.lyrics ? "Back to the usual video" : "Play a lyric video instead"))), transcriptSteps(song));
}
function transcriptSteps(song) {
  const id = videoId(), link = id ? `https://www.youtube.com/watch?v=${id}` : `https://www.youtube.com/results?search_query=${encodeURIComponent(`${song.title} ${song.artist}`)}`;
  return el("section", { className: "panel wordsform" }, el("h3", {}, "Get the words from YouTube"),
    el("ol", { className: "steps" }, [
      [el("a", { href: link, target: "_blank", rel: "noopener noreferrer" }, id ? "Open this video on YouTube" : "Find the song on YouTube"), ", on a computer. YouTube's phone app may not let you copy."],
      ["Under the video, press \"...more\", scroll down and press \"Show transcript\"."],
      ["Drag over the lines from top to bottom to select them, then copy. Leave the times on."],
      ["Paste them in the box above and press \"Show the words\". The words then follow the song, with no tapping."],
    ].map((parts) => el("li", {}, el("span", {}, ...parts)))),
    el("p", { className: "soft small" }, "Not every video has a transcript, and YouTube's automatic ones can mishear words. You can correct them with \"Change words\". The times fit that video, so another version may need lining up: press the line you hear."));
}
