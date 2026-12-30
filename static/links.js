// Songs added by pasting a YouTube link.
import { el, arrive, button, failed, songRow, toast, undoable } from "./ui.js";
import { songFromVideo } from "./api.js";
import * as store from "./store.js";

const VIDEO = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})(?![\w-])/;
export const videoIn = (text) => (/youtu\.?be/i.test(text) ? text.match(VIDEO)?.[1] : undefined);
export const isLink = (text) => /^\s*(https?:\/\/|www\.|(m\.|music\.)?youtu\.?be)/i.test(text);
const notVideo = (text) => (/[?&]list=/.test(text) ? "That's a link to a whole YouTube playlist. Open one song in it and copy that link." : "That isn't a link to a YouTube video.");

// The song behind a link. From then on it plays that exact video.
export async function songFromLink(text) {
  const id = videoIn(text);
  if (!id) throw new Error(notVideo(text));
  const { song } = await songFromVideo(id);
  store.saveVideos(song, [id], true);
  return song;
}

/** Puts the song in the library. A song that's there already only gets this video. */
function addToLibrary(song, changed) {
  const before = store.all(), old = store.find(song);
  if (old) { store.change(song, () => ({ song: { ...old.song, links: song.links } })); toast(`"${song.title}" is already in your library. It now plays this video.`); }
  else if (!store.add(song, "saved")) toast("This browser won't save the song. Private browsing may be on.");
  else undoable(`Added "${song.title}" by ${song.artist}.`, () => { store.save(before); changed(); });
  changed();
}

let seen = { text: null, song: null }; // so coming back to Search doesn't look the same link up again
/** What Search shows for a pasted link: the song, to play or keep. */
export async function showLink(root, text, { openSong }) {
  const asked = (root.asked = Symbol());
  root.replaceChildren(el("p", { className: "soft" }, "Finding the song behind this link…"));
  try {
    if (seen.text !== text) seen = { text, song: await songFromLink(text) };
  } catch (e) {
    if (root.asked !== asked) return;
    return root.replaceChildren(videoIn(text) ? failed(e, () => showLink(root, text, { openSong })) : el("p", { className: "panel" }, e.message));
  }
  if (root.asked !== asked) return;
  const { song } = seen;
  const draw = () => {
    const mine = !!store.find(song);
    root.replaceChildren(el("div", { className: "panel fromlink" }, el("h3", {}, "From your YouTube link"), el("ol", { className: "rows" }, songRow(song, openSong)),
      el("div", { className: "playbuttons" },
        button("Play", () => dispatchEvent(new CustomEvent("playfrom", { detail: { song, list: [song] } })), "solid"),
        mine ? el("a", { className: "outline", href: "#library" }, "In your library") : button("Add to library", () => addToLibrary(song, draw), "outline"),
        button("Add to playlist", () => dispatchEvent(new CustomEvent("addsong", { detail: { ...song } })), "outline"))));
  };
  arrive();
  draw();
}

export function linkForm(added) {
  const input = el("input", { type: "text", inputMode: "url", id: "add-link", placeholder: "Paste a YouTube link", "aria-label": "YouTube link of a song to add", required: true, autocomplete: "off" });
  const send = el("button", { className: "solid" }, "Add song"), note = el("p", { className: "linknote", role: "alert", hidden: true });
  return el("form", { className: "bar", on: { submit: async (e) => {
    e.preventDefault();
    send.disabled = true; send.textContent = "Adding…"; note.hidden = true;
    try {
      const song = await songFromLink(input.value);
      input.value = "";
      addToLibrary(song, added);
    } catch (err) { note.textContent = err.name === "TimeoutError" || err instanceof TypeError ? "Couldn't reach the server. Check your connection." : err.message; note.hidden = false; }
    send.disabled = false; send.textContent = "Add song";
  } } }, input, send, note);
}
