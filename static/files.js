// A person's own video and music files. They're kept in this browser only: nothing about them, not even
// their names, goes to the server, into the account or to other people.
import { $, el, icon, button, songRow, songButtons, toast } from "./ui.js";
import { playSongs, playButtons, queueSong } from "./player.js";
import { sheet, item } from "./playlists.js";
import { splitDrop } from "./stems.js";

const store = (mode, job) => open().then((db) => new Promise((done, fail) => {
  const t = db.transaction("files", mode), ask = job(t.objectStore("files"));
  t.oncomplete = () => done(ask.result); t.onabort = t.onerror = () => fail(t.error ?? new Error());
}));
let base = null;
const open = () => (base ??= new Promise((done, fail) => {
  const ask = indexedDB.open("listen-files", 1);
  ask.onupgradeneeded = () => ask.result.createObjectStore("files", { keyPath: "id" });
  ask.onsuccess = () => done(ask.result); ask.onerror = () => { base = null; fail(ask.error); };
}));
const blobs = new Map(); // id: what's in the file. Ready before a press, because a phone only lets sound start during one.
let list = null; // without what's in the files, newest first
async function load() {
  if (!list) { const all = await store("readonly", (s) => s.getAll()); list = all.sort((a, b) => b.at - a.at).map(({ blob, ...rest }) => { blobs.set(rest.id, blob); return rest; }); }
  return list;
}
export const blobOf = (song) => blobs.get(song.file) ?? null;
/** For splitting a file into tracks: one file with what's in it, and ways to add one. */
export const ownFiles = {
  async find(id) { const f = (await load().catch(() => [])).find((x) => x.id === id); return f ? { song: songOf(f), blob: blobs.get(id) } : null; },
  async add(file) { await takeIn([file]); const f = list?.find((x) => x.name === file.name && x.size === file.size); return f ? { song: songOf(f), blob: blobs.get(f.id) } : null; },
  keep: (file) => takeIn([file]),
};
const songOf = (f) => ({ title: f.title, artist: f.artist, file: f.id, video: f.video, seconds: f.seconds, art_url: f.art });

// ---- adding ----
/** What the browser can tell about a file: how long it is, whether it has a picture, and a small still from it. Null if it can't play it. */
function inspect(blob) {
  return new Promise((done) => {
    const v = el("video", { muted: true, playsInline: true, preload: "metadata" }), url = URL.createObjectURL(blob);
    let about = null;
    const end = (out) => { clearTimeout(limit); v.onerror = v.onseeked = v.onloadedmetadata = null; v.removeAttribute("src"); v.load(); URL.revokeObjectURL(url); done(out); };
    const limit = setTimeout(() => end(about ?? { seconds: 0, video: blob.type.startsWith("video/"), art: null }), 8000); // slow, but it may still play
    v.onerror = () => end(about);
    v.onloadedmetadata = () => {
      about = { seconds: Number.isFinite(v.duration) ? Math.round(v.duration) : 0, video: v.videoWidth > 0, art: null };
      if (!about.video) return end(about); // music, or a video whose picture this browser can't show
      v.onseeked = () => {
        try {
          const side = Math.min(v.videoWidth, v.videoHeight), c = el("canvas", { width: 240, height: 240 });
          c.getContext("2d").drawImage(v, (v.videoWidth - side) / 2, (v.videoHeight - side) / 2, side, side, 0, 0, 240, 240);
          about.art = c.toDataURL("image/jpeg", 0.75);
        } catch { /* a letter stands in */ }
        end(about);
      };
      v.currentTime = Math.min(2, (v.duration || 0) / 4);
    };
    v.src = url;
  });
}
// "Artist - Title.mp4" is how most people name them.
function named(file) {
  const name = file.name.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/_/g, " ").trim() || "Untitled", [, artist, title] = name.match(/^(.+?)\s+[-–]\s+(.+)$/) ?? [];
  return { title: (title ?? name).slice(0, 200), artist: (artist ?? "My files").slice(0, 200) };
}
const size = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${Math.round(bytes / 1e6)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`);

export async function addFiles(files, tell = () => {}) {
  const wrong = [], full = [];
  let added = 0, twice = 0;
  try { await load(); } catch { toast("This browser won't keep files. Private browsing may be on."); return 0; }
  navigator.storage?.persist?.().catch(() => {}); // asks the browser not to clear them by itself
  for (const [i, file] of [...files].entries()) {
    tell(`Adding ${i + 1} of ${files.length}: ${file.name}`);
    if (list.some((f) => f.name === file.name && f.size === file.size)) { twice++; continue; }
    const room = await navigator.storage?.estimate?.().catch(() => null);
    if (room?.quota && file.size > room.quota - room.usage) { full.push(file.name); continue; }
    const about = await inspect(file);
    if (!about) { wrong.push(file.name); continue; }
    const entry = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, at: Date.now() + i, name: file.name, size: file.size, ...named(file), ...about };
    try { await store("readwrite", (s) => s.put({ ...entry, blob: file })); } catch { full.push(file.name); continue; }
    // From now on the kept copy is used, not the one in the person's folder, which they may move.
    blobs.set(entry.id, (await store("readonly", (s) => s.get(entry.id)).catch(() => null))?.blob ?? file);
    list.unshift(entry);
    added++;
  }
  tell("");
  const names = (some) => (some.length === 1 ? `"${some[0]}"` : `${some.length} files`);
  toast([added && `Added ${added === 1 ? `"${list[0].title}"` : `${added} files`}.`, twice && `${twice === 1 ? "One file was" : `${twice} files were`} here already.`, wrong.length && `This browser can't play ${names(wrong)}. MP4 videos and MP3 music work best.`, full.length && `There isn't enough room on this device for ${names(full)}.`].filter(Boolean).join(" "));
  return added;
}
/** A button that opens the device's file picker. */
export function filePicker(text, then, className = "outline") {
  return el("label", { className: `${className} filebutton` }, el("input", { type: "file", accept: "video/*,audio/*,.mkv,.m4v,.mov,.mp3,.m4a,.flac", multiple: true, on: { change: async (e) => { const input = e.target, files = [...input.files]; input.value = ""; if (files.length) then(files); } } }), icon("plus"), text);
}

// ---- the Files part of the Library ----
let note = "", drawAgain = null, words = "";
/** Adds them and shows how far it is. */
export async function takeIn(files) { await addFiles(files, (t) => { note = t; drawAgain?.(); }); note = ""; drawAgain?.(); }

export function showFiles(root) {
  const turn = (root.turn = Symbol()), body = el("div");
  const draw = () => {
    if (!body.isConnected) { if (drawAgain === draw) drawAgain = null; return; }
    const busy = note && el("p", { className: "panel", role: "status" }, note);
    if (!list.length) return body.replaceChildren(...[busy, drop, el("div", { className: "panel" }, el("h3", {}, "Your own videos and music"), el("p", {}, "Add video or music files from this device and play them here, with the same player and queue as everything else."),
      filePicker("Add files", takeIn, "solid"), about())].filter(Boolean));
    const found = list.filter((f) => `${f.title} ${f.artist}`.toLowerCase().includes(words.trim().toLowerCase())), songs = found.map(songOf);
    rows.replaceChildren(found.length ? el("ul", { className: "rows wide" }, found.map((f, i) => songRow(songs[i], () => playSongs(songs, i), { note: [f.video ? "video" : "music", f.seconds && time(f.seconds), size(f.size)].filter(Boolean).join(", "), extra: el("div", { className: "moves" }, songButtons(songs[i])) }))) : el("p", { className: "soft" }, "No files match."));
    if (!rows.isConnected) body.replaceChildren(drop, top, rows, foot);
    top.replaceChildren(...[busy, el("p", { className: "soft" }, `${list.length} ${list.length === 1 ? "file" : "files"}, ${size(list.reduce((n, f) => n + f.size, 0))} on this device.`)].filter(Boolean));
    if (!bar.isConnected) top.after(bar);
    const play = playButtons(songs); buttons.replaceWith(play); buttons = play;
  };
  const drop = splitDrop(ownFiles), rows = el("div"), top = el("div"), foot = about();
  const input = el("input", { type: "search", id: "file-words", placeholder: "Search your files", "aria-label": "Search your files", value: words, on: { input: () => { words = input.value; draw(); } } });
  let buttons = el("div");
  const bar = el("div", { className: "bar" }, input, buttons);
  root.replaceChildren(body);
  body.replaceChildren(el("p", { className: "soft" }, "Loading…"));
  drawAgain = draw;
  load().then(() => { if (root.turn === turn) draw(); }, () => body.replaceChildren(el("p", { className: "panel" }, "This browser won't keep files. Private browsing may be on.")));
}
const time = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}` : Math.floor(s / 60)) + `:${String(s % 60).padStart(2, "0")}`;
const about = () => el("p", { className: "soft small" }, "Files stay on this device, also when you sign out. They aren't uploaded, they don't show up on your other devices, and nobody else can see them. If you clear this browser's data they're gone here, so keep your originals.");

/** The three dots of a file. */
export function fileMenu(song) {
  const done = (fn) => () => { $("sheet").close(); fn(); };
  sheet(song.title, el("p", { className: "soft" }, song.artist),
    item("play", "Play", done(() => playSongs([song]))), item("next", "Play next", done(() => queueSong(song, true))), item("queue", "Add to queue", done(() => queueSong(song, false))),
    item("split", "Split into tracks", done(() => { location.hash = `#split-${song.file}`; })),
    item("list", "Change the name", () => rename(song)),
    item("trash", "Remove from Listen", () => sheet(`Remove "${song.title}"?`, el("p", {}, "This removes Listen's copy. The original on your device isn't touched."),
      el("div", { className: "playbuttons" }, button("Keep it", () => $("sheet").close()), button("Remove", async () => {
        try { await store("readwrite", (s) => s.delete(song.file)); } catch { return toast("It couldn't be removed. Try again."); }
        list = list?.filter((f) => f.id !== song.file); blobs.delete(song.file); dispatchEvent(new CustomEvent("fileremoved", { detail: song.file }));
        $("sheet").close(); drawAgain?.(); toast("Removed.");
      }, "outline")))));
}
function rename(song) {
  const title = el("input", { type: "text", id: "file-title", value: song.title, required: true, maxLength: 200 }), artist = el("input", { type: "text", id: "file-artist", value: song.artist, maxLength: 200 });
  sheet("Change the name", el("form", { className: "mailform", on: { submit: async (e) => {
    e.preventDefault();
    const now = { title: title.value.trim(), artist: artist.value.trim() || "My files" };
    if (!now.title) return;
    try { const old = await store("readonly", (s) => s.get(song.file)); await store("readwrite", (s) => s.put({ ...old, ...now })); } catch { return toast("The name couldn't be saved."); }
    Object.assign(list?.find((f) => f.id === song.file) ?? {}, now);
    $("sheet").close(); drawAgain?.();
  } } }, el("label", { htmlFor: "file-title" }, "Title"), title, el("label", { htmlFor: "file-artist" }, "Artist"), artist, el("button", { className: "solid" }, "Save")));
}
