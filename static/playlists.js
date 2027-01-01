// Playlists: the wall of them, one playlist's page, and the menu on every song.
import { $, el, art, playArt, icon, button, backButton, songRow, queueButton, songButtons, tapPlays, toast, undoable, failed } from "./ui.js";
import * as store from "./store.js";
import { episodeMenu } from "./podcasts.js";
import { fileMenu } from "./files.js";
import { rate } from "./ratings.js";
import { canStrip, playInstrumental } from "./instrumental.js";
import { suggestBox } from "./suggest.js";
import { search } from "./api.js";
import { isLink, songFromLink } from "./links.js";
import { playSongs, playButtons, queueSong } from "./player.js";
import { sharedSection, shareSheet } from "./people.js";
import { groupSection, groupChoices } from "./groups.js";
import { shareSong } from "./song.js";
import { me } from "./sync.js";

export const count = (n) => `${n} ${n === 1 ? "song" : "songs"}`;
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
export function length(songs) {
  const minutes = Math.round(songs.reduce((n, s) => n + (s.seconds ?? 0), 0) / 60), h = Math.floor(minutes / 60);
  return minutes && [h && `${h} ${h === 1 ? "hour" : "hours"}`, minutes % 60 && `${minutes % 60} minutes`].filter(Boolean).join(" ");
}
export function covers(list) {
  const arts = [...new Map(list.songs.filter((s) => s.art_url).map((s) => [s.art_url, s])).values()], shown = arts.length < 4 ? arts.slice(0, 1) : arts.slice(0, 4);
  return el("div", { className: `mosaic of${shown.length === 4 ? 4 : 1}`, "aria-hidden": "true" }, shown.length ? shown.map((s) => art(s)) : art({ title: list.name }));
}

export function playlistWall(root, { openPlaylist, ...links }) {
  root.replaceChildren(el("ul", { className: "covers" },
    el("li", {}, el("button", { type: "button", on: { click: () => sheet("New playlist", nameForm([], openPlaylist)) } }, el("div", { className: "art newlist" }, icon("plus")), el("b", {}, "New playlist"))),
    store.playlists().map((p) => el("li", {}, p.songs.length ? playArt({ title: p.name }, { label: p.name, cover: covers(p), click: () => playSongs(p.songs) }) : covers(p), el("button", { type: "button", className: "open", on: { click: () => openPlaylist(p.id) } }, el("b", {}, p.name), el("span", { className: "soft" }, count(p.songs.length)))))),
    ...(document.body.dataset.accounts ? [groupSection(links), sharedSection(links)] : []));
}

// The rows of a playlist: song, artist, album and time on laptops.
export const trackList = (songs, { openSong, editing = false, extra = songButtons }) => el("div", {},
  el("div", { className: "tracklist heads", "aria-hidden": "true" }, el("span", {}, "Song"), el("span", {}, "Artist"), el("span", {}, "Album"), el("span", {}, "Time")),
  el("ol", { className: "tracklist rows" }, songs.map((s, i) => el("li", {}, playArt(s),
    el("button", { type: "button", className: "open", "aria-label": `${s.title} by ${s.artist}, ${tapPlays() ? "play" : "see song page"}`, disabled: editing, on: { click: () => openSong(s) } },
      el("span", { className: "song" }, el("b", {}, s.title), el("span", { className: "soft" }, s.artist)),
      el("span", { className: "soft col" }, s.artist), el("span", { className: "soft col" }, s.album ?? ""), el("span", { className: "soft time" }, s.seconds ? clock(s.seconds) : "")),
    ...[extra(s, i)].flat()))));

// ---- one playlist ----
export function showPlaylist(root, id, { back, openSong }) {
  let editing = false, words = "", found = null;
  const list = () => store.playlist(id);
  const change = (edit) => { if (!store.changePlaylist(id, edit)) toast("This browser is out of space for playlists."); draw(); };
  const move = (i, by) => { change((p) => { const [s] = p.songs.splice(i, 1); p.songs.splice(i + by, 0, s); }); root.querySelectorAll(".tracklist li")[i + by]?.querySelector(by < 0 ? "[data-up]" : "[data-down]")?.focus(); };
  const take = (i) => { const before = list().songs; change((p) => p.songs.splice(i, 1)); undoable("Removed from the playlist.", () => change((p) => { p.songs = before; })); };

  function rows(p) {
    if (!p.songs.length) return el("p", { className: "panel" }, "This playlist is empty. Search or paste a YouTube link below, or press the three dots next to any song in the app.");
    return trackList(p.songs, { openSong, editing, extra: (s, i) => (editing ? el("div", { className: "moves" },
      el("button", { type: "button", className: "round", "data-up": "", "aria-label": `Move ${s.title} up`, disabled: i === 0, on: { click: () => move(i, -1) } }, icon("up")),
      el("button", { type: "button", className: "round", "data-down": "", "aria-label": `Move ${s.title} down`, disabled: i === p.songs.length - 1, on: { click: () => move(i, 1) } }, icon("down")),
      el("button", { type: "button", className: "round", "aria-label": `Remove ${s.title}`, on: { click: () => take(i) } }, icon("trash")))
      : [queueButton(s), el("button", { type: "button", className: "round", "aria-label": `More for ${s.title}`, on: { click: () => songMenu([s], { openSong, remove: () => take(i) }) } }, icon("more"))]) });
  }

  const results = el("div", { "aria-live": "polite" });
  function drawResults() {
    const have = new Set(list().songs.map(store.songKey));
    const from = found ?? store.all().map((e) => e.song).filter((s) => !have.has(store.songKey(s))).slice(0, 12);
    results.replaceChildren(from.length ? el("div", {}, !found && el("h4", {}, "From your library"), el("ul", { className: "rows wide" }, from.map((s) => {
      const inside = have.has(store.songKey(s));
      return songRow(s, openSong, { extra: el("button", { type: "button", className: "round", disabled: inside, "aria-label": inside ? `${s.title} is in this playlist` : `Add ${s.title}`, on: { click: () => change((p) => p.songs.push(store.keep(s))) } }, icon(inside ? "check" : "plus")) });
    }))) : found ? el("p", {}, "Nothing found. Check the spelling or use fewer words.") : "");
  }
  async function look() {
    if (!words) { found = null; return drawResults(); }
    results.replaceChildren(el("p", { className: "soft" }, "Searching…"));
    const asked = words;
    if (isLink(words)) {
      try {
        const song = await songFromLink(words);
        if (asked !== words) return;
        words = input.value = ""; found = null;
        if (list().songs.some((s) => store.songKey(s) === store.songKey(song))) toast(`"${song.title}" is already in this playlist. It now plays this video.`);
        else { change((p) => p.songs.push(store.keep(song))); toast(`Added "${song.title}" by ${song.artist}.`); }
        drawResults();
      } catch (e) { results.replaceChildren(failed(e, look)); }
      return;
    }
    try { const { songs } = await search(words, "songs"); if (asked === words) { found = songs; drawResults(); } } catch (e) { results.replaceChildren(failed(e, look)); }
  }
  const input = el("input", { type: "search", id: "add-words", placeholder: "Song, artist or YouTube link", "aria-label": "Search for songs to add", maxLength: 500 });
  const field = suggestBox(input, { country: store.settings.country || "us", skip: isLink,
    pick: (item) => { words = input.value = item.song ? `${item.text} ${item.song.artist}` : item.text; look(); } });
  const adder = el("section", { className: "part" }, el("h3", {}, "Add songs"), el("p", { className: "soft" }, "Search by name, or paste a YouTube link."),
    el("form", { className: "bar", role: "search", on: { submit: (e) => { e.preventDefault(); words = input.value.trim(); look(); } } }, field, el("button", { className: "solid" }, "Search")), results);
  const page = el("div");

  function draw() {
    const p = list();
    if (!p) return root.replaceChildren(backButton(back), el("p", { className: "panel" }, "This playlist was deleted, or it was made in another browser."));
    const name = editing && el("input", { type: "text", className: "nameinput", value: p.name, maxLength: 80, "aria-label": "Playlist name", on: { change: (e) => { const v = e.target.value.trim(); if (v) store.changePlaylist(id, (x) => { x.name = v; }); else e.target.value = list().name; } } });
    const note = editing ? el("input", { type: "text", value: p.note ?? "", maxLength: 200, placeholder: "Description (optional)", "aria-label": "Description", on: { change: (e) => store.changePlaylist(id, (x) => { x.note = e.target.value.trim(); }) } }) : p.note && el("p", {}, p.note);
    page.replaceChildren(
      el("div", { className: "playlisthead" }, p.songs.length ? playArt({ title: p.name }, { label: p.name, cover: covers(p), click: () => playSongs(p.songs) }) : covers(p), el("div", { className: "about" },
        name || el("h2", { tabIndex: -1 }, p.name), note || "",
        el("p", { className: "soft" }, [count(p.songs.length), length(p.songs), `updated ${new Date(p.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`].filter(Boolean).join(", ")),
        el("div", { className: "playbuttons" }, p.songs.length > 0 && !editing && [...playButtons(p.songs).children],
          button(editing ? "Done" : "Edit", () => { editing = !editing; draw(); }, editing ? "solid" : "outline"),
          !editing && p.songs.length > 0 && document.body.dataset.accounts && el("button", { type: "button", className: "outline", on: { click: () => shareSheet(list()) } }, icon("share"), "Share"),
          editing && button("Delete playlist", () => { const all = store.playlists(); store.savePlaylists(all.filter((x) => x.id !== p.id)); back(); undoable(`"${p.name}" deleted.`, () => { store.savePlaylists([...store.playlists(), p]); dispatchEvent(new Event("popstate")); }); }, "quiet")))),
      rows(p));
    drawResults();
  }
  root.replaceChildren(backButton(back), page, adder);
  draw();
  root.redraw = () => { if (!editing) draw(); };
}

// ---- menus ----
// Stays off to the side of the player, because nothing may cover YouTube's video.
export function sheet(title, ...parts) {
  const box = $("sheet");
  box.replaceChildren(el("div", { className: "sheethead" }, el("h2", {}, title), el("button", { type: "button", className: "round", "aria-label": "Close", on: { click: () => box.close() } }, icon("close"))), ...parts.filter(Boolean));
  if (!box.open) box.showModal();
}
export const item = (name, text, click) => el("button", { type: "button", className: "item", on: { click } }, icon(name), text);

export function songMenu(songs, { openSong, remove } = {}) {
  if (songs[0].file) return fileMenu(songs[0]);
  if (songs[0].episode) return episodeMenu(songs[0]);
  const [song] = songs, done = (fn) => () => { $("sheet").close(); fn(); };
  sheet(song.title, el("p", { className: "soft" }, song.artist),
    item("play", "Play", done(() => playSongs(songs))),
    item("next", "Play next", done(() => queueSong(song, true))),
    item("queue", "Add to queue", done(() => queueSong(song, false))),
    item("plus", "Add to a playlist", () => addToPlaylist(songs)),
    !store.find(song) && item("library", "Add to library", done(() => { if (store.add(store.keep(song), "saved")) toast(`"${song.title}" is in your library.`); else toast("This browser won't save the song. Private browsing may be on."); })),
    me.id && item("share", "Share", () => shareSheet({ song }, () => shareSong(song))),
    canStrip(song) && item("note", "Play an instrumental", done(() => playInstrumental(song))),
    item("thumbup", store.rating(song) > 0 ? "Take back thumbs up" : "More like this", done(() => rate(song, 1))),
    item("thumbdown", store.rating(song) < 0 ? "Take back thumbs down" : "Less like this", done(() => rate(song, -1))),
    openSong && item("note", "See song page", done(() => openSong(song))),
    remove && item("trash", "Remove from this playlist", done(remove)));
}

export function addToPlaylist(songs) {
  const add = (p) => {
    const have = new Set(p.songs.map(store.songKey)), fresh = songs.filter((s) => !have.has(store.songKey(s)));
    if (fresh.length && !store.changePlaylist(p.id, (x) => x.songs.push(...fresh.map(store.keep)))) return toast("This browser is out of space for playlists.");
    $("sheet").close();
    toast(fresh.length ? `Added to "${p.name}".` : `Already in "${p.name}".`);
    dispatchEvent(new Event("playlistschange"));
  };
  const lists = store.playlists();
  sheet(songs.length > 1 ? `Add ${count(songs.length)}` : `Add "${songs[0].title}"`,
    lists.length > 0 && el("div", { className: "lists" }, lists.map((p) => el("button", { type: "button", className: "item", on: { click: () => add(p) } }, covers(p), el("span", {}, el("b", {}, p.name), el("span", { className: "soft" }, count(p.songs.length)))))),
    lists.length > 0 && el("h3", {}, "New playlist"),
    nameForm(songs, null), groupChoices(songs));
}
function nameForm(songs, then) {
  const input = el("input", { type: "text", id: "playlist-name", placeholder: "Playlist name", "aria-label": "Playlist name", required: true, maxLength: 80, autocomplete: "off" });
  const create = el("button", { className: "solid" }, "Create");
  const picked = [...songs], links = then && linkAdder(picked); // links are for a new, empty playlist
  return el("form", { className: "bar", on: { submit: async (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name || create.disabled) return;
    if (links) { // a link that's still in the box counts too
      create.disabled = true;
      const fine = await links.take();
      create.disabled = false;
      if (!fine || !input.isConnected || !$("sheet").open) return;
    }
    const id = store.makePlaylist(name, picked);
    if (!id) return toast("This browser won't save the playlist. Private browsing may be on.");
    $("sheet").close();
    toast(songs.length ? `Added to "${name}".` : picked.length ? `"${name}" created with ${count(picked.length)}.` : `"${name}" created.`);
    dispatchEvent(new Event("playlistschange"));
    then?.(id);
  } } }, input, links ? "" : create, links?.box ?? "", links ? create : "");
}
/** Songs from YouTube links, collected in `picked` while a playlist is being made. */
function linkAdder(picked) {
  const input = el("input", { type: "text", inputMode: "url", id: "playlist-link", placeholder: "Paste a YouTube link", "aria-label": "YouTube link of a song to add", maxLength: 500, autocomplete: "off",
    on: { paste: () => setTimeout(() => { if (isLink(input.value)) take(); }), keydown: (e) => { if (e.key === "Enter") { e.preventDefault(); take(); } } } });
  const add = button("Add", () => take(), "outline"), note = el("p", { className: "linknote", role: "alert", hidden: true }), list = el("ul", { className: "rows", "aria-label": "Songs in the new playlist" });
  const draw = () => list.replaceChildren(...picked.map((s, i) => el("li", {}, art(s), el("span", {}, el("b", {}, s.title), el("span", { className: "soft" }, s.artist)),
    el("button", { type: "button", className: "round", "aria-label": `Remove ${s.title}`, on: { click: () => { picked.splice(i, 1); draw(); } } }, icon("close")))));
  let busy = null;
  const take = () => (busy ??= look().finally(() => { busy = null; }));
  async function look() { // false: the link didn't work, and the note says why
    const text = input.value.trim();
    note.hidden = true;
    if (!text) return true;
    add.disabled = true; add.textContent = "Adding…";
    try {
      const song = await songFromLink(text);
      if (!picked.some((s) => store.songKey(s) === store.songKey(song))) picked.push(song);
      if (input.value.trim() === text) input.value = "";
      draw();
      return true;
    } catch (e) {
      note.textContent = e.name === "TimeoutError" || e instanceof TypeError ? "Couldn't reach the server. Check your connection." : e.message; note.hidden = false;
      return false;
    } finally { add.disabled = false; add.textContent = "Add"; }
  }
  return { take, box: el("div", { className: "linkadder" }, el("label", { htmlFor: "playlist-link" }, "Add songs from YouTube (optional)"), el("div", { className: "mailrow" }, input, add), note, list) };
}
