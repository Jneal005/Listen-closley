// The page for bringing in a library from Spotify or Apple Music, with the steps for getting the file.
import { el, button, backButton, toast } from "./ui.js";
import { count } from "./playlists.js";
import { readFiles } from "./readfiles.js";
import * as store from "./store.js";

const site = (href, text) => el("a", { href, target: "_blank", rel: "noopener noreferrer" }, text);
const GUIDES = {
  spotify: { name: "Spotify", parts: [{ steps: [
    ["On a computer, open ", site("https://www.spotify.com/account/privacy/", "Spotify's privacy page"), " and log in."],
    ["Scroll to ", el("b", {}, "Download your data"), "."],
    ["Tick only ", el("b", {}, "Account data"), ", then press ", el("b", {}, "Request data"), "."],
    ["Spotify sends you an email. Open it and press the button to confirm. Nothing starts until you do."],
    ["Wait for the second email. It usually comes within 5 days."],
    ["Download the zip file from that email."],
    ["Come back to this page and choose that zip file below. You don't need to open it first."],
  ], note: "You get your liked songs and your playlists. This is free and works without Premium." }] },
  apple: { name: "Apple Music", parts: [
    { title: "From any device", steps: [
      ["Open ", site("https://privacy.apple.com/", "Apple's privacy page"), " and sign in."],
      ["Press ", el("b", {}, "Request a copy of your data"), "."],
      ["Tick only ", el("b", {}, "Apple Media Services information"), ", press ", el("b", {}, "Continue"), ", then finish the request."],
      ["Wait for Apple's email. It usually comes within 7 days."],
      ["Download the zip file. If there are two parts, get part 1."],
      ["Come back to this page and choose that zip file below. You don't need to open it first."],
    ], note: "Apple keeps the download ready for 14 days." },
    { title: "Faster, if you use iTunes or a Mac", steps: [
      ["Open iTunes on Windows, or the Music app on a Mac."],
      ["Press ", el("b", {}, "File"), ", then ", el("b", {}, "Library"), ", then ", el("b", {}, "Export Library"), "."],
      ["Save the file, then choose it below."],
    ], note: "The newer Apple Music app for Windows doesn't seem to have this button. Use the steps above instead." }] },
};
let guide = "spotify", busy = false;

export function showBring(root, { back, openPlaylist }) {
  const steps = el("div", { className: "guide" }), result = el("div", { "aria-live": "polite" });
  const drawGuide = () => steps.replaceChildren(...GUIDES[guide].parts.map((p) => el("section", { className: "panel" }, p.title && el("h3", {}, p.title),
    el("ol", { className: "steps" }, p.steps.map((s) => el("li", {}, el("span", {}, s)))), el("p", { className: "soft small" }, p.note))));
  const input = el("input", { type: "file", id: "library-file", multiple: true, accept: ".zip,.json,.xml,.csv,.txt", on: { change: () => take(input.files) } });
  const drop = el("label", { className: "drop", htmlFor: "library-file", on: {
    dragover: (e) => { e.preventDefault(); drop.classList.add("over"); }, dragleave: () => drop.classList.remove("over"),
    drop: (e) => { e.preventDefault(); drop.classList.remove("over"); take(e.dataTransfer.files); },
  } }, input, el("b", {}, "Choose your file"), el("span", { className: "soft" }, "or drop it here"));

  async function take(files) {
    if (!files.length || busy) return;
    busy = true;
    result.replaceChildren(el("p", { className: "panel" }, "Reading your file…"));
    try { offer(await readFiles([...files])); }
    catch (e) { result.replaceChildren(el("div", { className: "panel" }, el("h3", {}, "That didn't work"), el("p", {}, e.name === "Error" ? e.message : "The file couldn't be read. Download it again, then try once more."))); }
    busy = false;
    input.value = "";
    result.scrollIntoView({ block: "nearest" });
  }

  const left = (skipped) => skipped.length > 0 && el("details", {}, el("summary", {}, `${count(skipped.length).replace(/songs?/, skipped.length === 1 ? "item" : "items")} left out`),
    el("ul", { className: "leftout" }, skipped.slice(0, 500).map((s) => el("li", {}, el("b", {}, s.name), el("span", { className: "soft" }, s.why)))),
    skipped.length > 500 && el("p", { className: "soft" }, `And ${skipped.length - 500} more.`));

  // Shows what's in the file before anything is added.
  function offer({ songs, playlists, skipped }) {
    const picks = playlists.map((p) => ({ p, box: el("input", { type: "checkbox", checked: true, on: { change: () => name() } }) }));
    const lib = songs.length > 0 && el("input", { type: "checkbox", checked: true, on: { change: () => name() } });
    const add = el("button", { type: "button", className: "solid", on: { click: () => {
      const done = store.bringIn(lib?.checked ? songs : [], picks.filter((x) => x.box.checked).map((x) => x.p));
      if (!done) return toast("That's more than this browser can keep. Untick some playlists and try again.");
      finished(done, skipped);
    } } });
    const name = () => { const lists = picks.filter((x) => x.box.checked).length; add.disabled = !lib?.checked && !lists; add.textContent = [lib?.checked && count(songs.length), lists && `${lists} ${lists === 1 ? "playlist" : "playlists"}`].filter(Boolean).join(" and ").replace(/^/, "Add ").trim(); };
    const all = (on) => { for (const x of picks) x.box.checked = on; name(); };
    const row = (box, title, note) => el("label", { className: "check" }, el("span", {}, el("b", {}, title), el("span", { className: "soft" }, note)), box);
    result.replaceChildren(el("div", { className: "panel offer" }, el("h3", {}, "Here's what's in your file"),
      lib && row(lib, "Library songs", count(songs.length)),
      picks.map(({ p, box }) => row(box, p.name, count(p.songs.length))),
      picks.length > 3 && el("div", { className: "row" }, button("Untick all playlists", () => all(false), "quiet"), button("Tick all playlists", () => all(true), "quiet")),
      left(skipped), add));
    if (!songs.length && !playlists.length) result.replaceChildren(el("div", { className: "panel" }, el("h3", {}, "Nothing to add"), el("p", {}, "The file has no songs or playlists that can be added."), left(skipped)));
    name();
  }
  function finished(done, skipped) {
    const lines = [done.added > 0 && `${count(done.added)} added to your library.`, done.known > 0 && `${count(done.known)} ${done.known === 1 ? "was" : "were"} already there.`,
      done.over > 0 && `${count(done.over)} didn't fit. The library holds ${store.LIMIT.toLocaleString()}.`, done.lists.length > 0 && `${done.lists.length} ${done.lists.length === 1 ? "playlist" : "playlists"} ready to play.`].filter(Boolean);
    result.replaceChildren(el("div", { className: "panel" }, el("h3", {}, "Your music is in"), lines.map((l) => el("p", {}, l)),
      el("p", { className: "soft" }, "Covers fill in as you scroll past the songs."), left(skipped),
      el("div", { className: "playbuttons" }, el("a", { href: "#library", className: "solid" }, "Open library"), done.lists.length === 1 && button("Open playlist", () => openPlaylist(done.lists[0]), "outline"),
        button("Undo", () => { done.undo(); result.replaceChildren(); toast("The import was undone."); }, "outline"))));
  }
  root.replaceChildren(backButton(back), el("h2", { className: "title" }, "Bring in your music"),
    el("p", { className: "lead" }, "Spotify and Apple Music let you download a copy of your library. Choose that file here, and Listen adds the songs and playlists."),
    el("div", { className: "switch tabs", role: "radiogroup", "aria-label": "Where is your music?" }, Object.entries(GUIDES).map(([value, g]) =>
      el("label", {}, el("input", { type: "radio", name: "guide", value, checked: guide === value, on: { change: () => { guide = value; drawGuide(); } } }), el("span", {}, g.name)))),
    steps, drop, el("p", { className: "soft small" }, "The file is read in your browser and isn't uploaded. Files from iTunes and song lists saved as CSV work too."), result);
  drawGuide();
}
