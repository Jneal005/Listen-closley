// Playlists that friends make together. There's one list, kept online, and everyone in it adds songs.
import { $, el, icon, button, backButton, playArt, songRow, songButtons, arrive, toast, failed } from "./ui.js";
import { playSongs, playButtons } from "./player.js";
import { sheet, covers, count, length } from "./playlists.js";
import { avatar, card, closed, peoplePicker, toSettings } from "./people.js";
import { suggestBox } from "./suggest.js";
import { isLink, songFromLink } from "./links.js";
import { me } from "./sync.js";
import { groups, search } from "./api.js";
import * as store from "./store.js";

const said = (e) => (e instanceof TypeError || e.name === "TimeoutError" ? "Couldn't reach the server. Check your connection." : e.message);
let mine = null, asked = 0; // the lists I'm in, kept for a minute
async function lists(now) {
  if (now || !mine || me.groups || Date.now() - asked > 60000) { mine = (await groups.list()).list; asked = Date.now(); }
  if (me.groups) groups.told().then(() => { me.groups = 0; dispatchEvent(new Event("accountchange")); }, () => {});
  return mine;
}
let whose = null;
addEventListener("accountchange", () => { if (whose !== me.id) { whose = me.id; mine = null; } });
const songsOf = async (id) => ({ songs: (await groups.one(id)).songs.map((s) => s.song) });

// ---- in the Library, under Playlists ----
export function groupSection({ openGroup }) {
  const body = el("div", {}, el("p", { className: "soft" }, "Loading…")), root = el("section", { className: "part grouped" }, el("h3", {}, "Made together"), body);
  const draw = (all) => body.replaceChildren(el("ul", { className: "covers" },
    el("li", {}, el("button", { type: "button", on: { click: () => startOne([], openGroup) } }, el("div", { className: "art newlist" }, icon("people")), el("b", {}, "New one with friends"))),
    all.map((g) => card({ ...g, from: null }, () => openGroup(g.id), () => songsOf(g.id), [el("span", { className: "soft by" }, g.people > 1 ? `${g.people} people` : "Only you so far")]))));
  if (!me.profile) { root.hidden = true; return root; } // the section below it says what to do
  if (mine) draw(mine);
  lists().then(draw, (e) => { if (!mine) body.replaceChildren(failed(e, () => root.replaceWith(groupSection({ openGroup })))); });
  return root;
}
function startOne(songs, then) {
  const input = el("input", { type: "text", id: "group-name", placeholder: "Playlist name", "aria-label": "Playlist name", required: true, maxLength: 80, autocomplete: "off" }), go = el("button", { className: "solid" }, "Create");
  sheet("New playlist with friends", el("p", { className: "soft" }, "You and your friends all add songs to this one list. You pick who's in it next."),
    el("form", { className: "bar", on: { submit: async (e) => {
      e.preventDefault();
      if (!input.value.trim() || go.disabled) return;
      go.disabled = true;
      try { const { id } = await groups.make(input.value.trim(), songs.map(store.keep)); mine = null; $("sheet").close(); then(id); } catch (err) { go.disabled = false; toast(said(err)); }
    } } }, input, go));
}
/** For "Add to a playlist": the lists made with friends. */
export function groupChoices(songs) {
  const box = el("div");
  if (me.profile) lists().then((all) => { if (all.length) box.replaceChildren(el("h3", {}, "Made together"), el("div", { className: "lists" }, all.map((g) => el("button", { type: "button", className: "item", on: { click: async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { const { added } = await groups.add(g.id, songs.map(store.keep)); mine = null; $("sheet").close(); toast(added ? `Added to "${g.name}". Everyone in it sees it.` : `Already in "${g.name}".`); } catch (err) { b.disabled = false; toast(said(err)); }
  } } }, covers(g), el("span", {}, el("b", {}, g.name), el("span", { className: "soft" }, `${count(g.count)}, ${g.people} ${g.people === 1 ? "person" : "people"}`)))))); }, () => {});
  return box;
}

// ---- one of them ----
export async function showGroup(root, id, { back, openSong }) {
  const turn = (root.turn = Symbol()), here = () => root.turn === turn && !root.hidden;
  const out = closed("Sign in to see this playlist");
  if (out) return root.replaceChildren(backButton(back), out);
  if (!me.profile) return root.replaceChildren(backButton(back), el("div", { className: "panel" }, el("p", {}, "Pick a username first, so others know who's there."), toSettings("Pick a username")));
  root.replaceChildren(backButton(back), el("p", { className: "soft" }, "Loading…"));
  let p = null, editing = false, words = "", found = null, timer = 0;
  const list = el("div"), results = el("div", { "aria-live": "polite" }), people = el("div");
  async function load(quiet) {
    clearTimeout(timer);
    try {
      const got = await groups.one(id, p?.rev);
      if (root.turn !== turn) return;
      if (!got.same) { const first = !p; p = got; mine = null; if (first) build(); else if (!editing) draw(); }
    } catch (e) {
      if (root.turn !== turn) return;
      if (e.code === "gone") return root.replaceChildren(backButton(back), el("p", { className: "panel" }, e.message));
      if (!quiet) { if (p) toast(said(e)); else return root.replaceChildren(backButton(back), failed(e, () => load())); }
    }
    timer = setTimeout(function again() { if (!here()) return; if (document.hidden) timer = setTimeout(again, 20000); else load(true); }, 20000); // so what friends add shows up
  }
  const change = async (job) => { try { await job(); await load(); return true; } catch (e) { toast(said(e)); return false; } };
  const put = async (song) => { if (await change(() => groups.add(id, [store.keep(song)]))) drawResults(); };

  function draw() {
    const songs = p.songs.map((s) => s.song), named = { name: p.name, songs }, title = editing ? el("input", { type: "text", className: "nameinput", value: p.name, maxLength: 80, "aria-label": "Playlist name", on: { change: (e) => { const v = e.target.value.trim(); if (v) change(() => groups.rename(id, v)); } } }) : el("h2", { tabIndex: -1 }, p.name);
    list.replaceChildren(el("div", { className: "playlisthead" }, songs.length ? playArt({ title: p.name }, { label: p.name, cover: covers(named), click: () => playSongs(songs) }) : covers(named), el("div", { className: "about" }, title,
      el("p", { className: "soft" }, ["Made together", count(songs.length), length(songs)].filter(Boolean).join(", ")),
      el("div", { className: "playbuttons" }, songs.length > 0 && [...playButtons(songs).children],
        p.yours && button(editing ? "Done" : "Edit", () => { editing = !editing; draw(); }, editing ? "solid" : "outline"),
        button(p.yours ? "Delete" : "Leave", leave, "quiet")))),
      songs.length ? el("ol", { className: "rows wide" }, p.songs.map((s) => songRow(s.song, openSong, { note: s.by ? `added by @${s.by}` : null, extra: el("div", { className: "moves" }, songButtons(s.song),
        s.yours && el("button", { type: "button", className: "round", "aria-label": `Take ${s.song.title} out`, on: { click: () => change(() => groups.takeOut(id, s.id)) } }, icon("close"))) })))
        : el("p", { className: "panel" }, "No songs yet. Search below, or use Add to a playlist on any song in the app."));
    people.replaceChildren(el("h3", {}, "Who's in it"), el("ul", { className: "faces" }, p.people.map((x) => el("li", {}, avatar(x), el("a", { href: `#person-${x.username}` }, `@${x.username}`),
      p.yours && !x.made && el("button", { type: "button", className: "round", "aria-label": `Take ${x.username} out`, on: { click: () => change(() => groups.person(id, x.username, false)) } }, icon("close"))))));
    drawResults();
  }
  function leave() {
    sheet(p.yours ? `Delete "${p.name}"?` : `Leave "${p.name}"?`, el("p", {}, p.yours ? "It disappears for everyone in it, and it can't be brought back." : "You won't see it any more. The songs you added stay."),
      el("div", { className: "playbuttons" }, button("Keep it", () => $("sheet").close()), button(p.yours ? "Delete for everyone" : "Leave", async () => { try { await groups.leave(id); mine = null; root.turn = null; $("sheet").close(); back(); } catch (e) { toast(said(e)); } }, "outline")));
  }
  function drawResults() {
    if (!found) return results.replaceChildren();
    const have = new Set(p.songs.map((s) => store.songKey(s.song)));
    results.replaceChildren(found.length ? el("ul", { className: "rows wide" }, found.map((s) => { const inside = have.has(store.songKey(s)); return songRow(s, openSong, { extra: el("button", { type: "button", className: "round", disabled: inside, "aria-label": inside ? `${s.title} is in this playlist` : `Add ${s.title}`, on: { click: (e) => { e.currentTarget.disabled = true; put(s); } } }, icon(inside ? "check" : "plus")) }); })) : el("p", {}, "Nothing found. Check the spelling or use fewer words."));
  }
  const input = el("input", { type: "search", id: "group-words", placeholder: "Song, artist or YouTube link", "aria-label": "Search for songs to add", maxLength: 500 });
  async function look() {
    words = input.value.trim();
    if (!words) { found = null; return drawResults(); }
    const now = words;
    results.replaceChildren(el("p", { className: "soft" }, "Searching…"));
    try {
      if (isLink(now)) { const song = await songFromLink(now); if (now !== words) return; input.value = ""; found = null; if (await change(() => groups.add(id, [store.keep(song)]))) toast(`Added "${song.title}" by ${song.artist}.`); return drawResults(); }
      const { songs } = await search(now, "songs");
      if (now === words) { found = songs; drawResults(); }
    } catch (e) { if (now === words) results.replaceChildren(failed(e, look)); }
  }
  function build() {
    arrive();
    const field = suggestBox(input, { country: store.settings.country || "us", skip: isLink, pick: (x) => { input.value = x.song ? `${x.text} ${x.song.artist}` : x.text; look(); } });
    draw();
    root.replaceChildren(backButton(back), list,
      el("section", { className: "part" }, el("h3", {}, "Add songs"), el("form", { className: "bar", role: "search", on: { submit: (e) => { e.preventDefault(); look(); } } }, field, el("button", { className: "solid" }, "Search")), results),
      el("section", { className: "part" }, people, p.yours && el("div", { className: "groupforms" }, el("div", { className: "panel" }, el("h3", {}, "Add a friend"), el("p", { className: "soft" }, "Friends are people who follow you and who you follow back."),
        peoplePicker("Add", async (x) => { await groups.person(id, x.username, true); toast(`@${x.username} can now add songs.`); load(true); }, "Added", true)))));
  }
  load();
}
