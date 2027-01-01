// The full page for one song.
import { el, icon, playArt, backButton, shelf, toast, undoable, queueButton } from "./ui.js";
import { playSongs } from "./player.js";
import { addToPlaylist } from "./playlists.js";
import { instrumentalButton } from "./instrumental.js";
import { thumbs } from "./ratings.js";
import { shareSheet } from "./people.js";
import { me } from "./sync.js";
import * as store from "./store.js";
import { songDetails } from "./api.js";

const SERVICES = { spotify: "Spotify", youtube: "YouTube", apple_music: "Apple Music" };
const player = new Audio();
export const stopPreview = () => player.pause();

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function showSong(root, song, { open, back, openArtist, openAlbum }) {
  song.links = store.links(song);
  let cover = null, shown = null, rest = [];
  const draw = (more = [], loading = false) => {
    const entry = store.find(song), first = store.settings.service in SERVICES ? store.settings.service : "spotify";
    const link = (key, main) => el("a", { href: song.links[key].url, target: "_blank", rel: "noopener noreferrer", className: main ? "solid" : "outline" },
      `${song.links[key].direct ? "Open in" : "Search"} ${SERVICES[key]}`);
    const web = (text, url) => el("a", { href: url + encodeURIComponent(`${song.title} ${song.artist}`), target: "_blank", rel: "noopener noreferrer" }, text);
    const facts = [["Album", song.album && song.album_id ? el("button", { type: "button", className: "textlink", on: { click: () => openAlbum({ id: song.album_id }) } }, song.album) : song.album], ["Released", song.year], ["Genre", song.genre], ["Length", song.seconds && clock(song.seconds)],
      ["Clip matched at", song.heard_at], ["Times found", entry?.times > 1 && String(entry.times)]].filter(([, v]) => v);

    const fav = el("button", { type: "button", className: "round", "aria-pressed": String(!!entry?.fav), "aria-label": "Favorite", on: { click: () => {
      store.like(song);
      draw(more, loading);
      root.querySelector("[aria-label=Favorite]").focus();
    } } }, icon("heart"));
    const share = el("button", { type: "button", className: "round", "aria-label": "Share", on: { click: () => (me.id ? shareSheet({ song }, () => shareSong(song)) : shareSong(song)) } }, icon("share"));
    const del = entry && el("button", { type: "button", className: "round", "aria-label": "Delete from library", on: { click: () => {
      const before = store.all();
      store.remove(song); draw(more, loading);
      undoable("Removed from your library.", () => { store.save(before); draw(more, loading); });
    } } }, icon("trash"));

    rest = more;
    root.redraw = () => draw(more, loading);
    if (!cover || shown !== song.art_url) { shown = song.art_url; cover = playArt(song, { click: () => dispatchEvent(new CustomEvent("playfrom", { detail: { song, list: [song, ...rest] } })) }); Object.assign(cover, { song, label: `${song.title} by ${song.artist}` }); }
    root.replaceChildren(
      backButton(back),
      el("article", { className: "songpage" },
        el("div", { className: "cover" }, cover),
        el("div", { className: "about" },
          el("h2", { tabIndex: -1 }, song.title),
          el("button", { type: "button", className: "artist", "aria-label": `${song.artist}, see artist`, on: { click: () => openArtist(song.artist_id ? { id: song.artist_id } : { name: song.artist }) } }, song.artist, el("small", {}, "See artist")),
          el("div", { className: "tools" }, fav, el("button", { type: "button", className: "round", "aria-label": "Add to a playlist", on: { click: () => addToPlaylist([song]) } }, icon("plus")), queueButton(song), thumbs(song), share, del),
          el("div", { className: "playbuttons" }, el("button", { type: "button", className: "solid", on: { click: () => playSongs([song, ...more]) } }, icon("play"), "Play song"), instrumentalButton(song)),
          song.preview_url ? preview(song) : loading ? el("p", { className: "soft" }, "Loading details…") : null,
          el("div", { className: "links" }, link(first), Object.keys(SERVICES).filter((k) => k !== first).map((k) => link(k))),
          facts.length > 0 && el("dl", {}, facts.map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, v)))),
          el("p", { className: "web" }, web("Find lyrics", "https://genius.com/search?q="),
            el("a", { href: `https://www.songkick.com/search?query=${encodeURIComponent(song.artist)}`, target: "_blank", rel: "noopener noreferrer" }, "Find concerts")))),
      more.length ? shelf(`More by ${song.artist}`, more, open) : "");
  };

  draw([], true);
  root.querySelector("h2").focus({ preventScroll: true });
  // An instrumental would get the details and preview of the song with vocals.
  if (song.instrumental) return draw();
  songDetails(song).then(({ song: found, more }) => {
    if (found) {
      // Keep what the recognizer said and fill in what it didn't.
      const known = Object.fromEntries(Object.entries(song).filter(([, v]) => v != null));
      const links = Object.fromEntries(Object.keys(SERVICES).map((k) => [k, song.links[k]?.direct ? song.links[k] : found.links[k]]));
      Object.assign(song, found, known, { links });
      store.change(song, () => ({ song }));
    }
    return more;
  }).catch(() => []).then((more) => { if (root.dataset.song === key(song)) draw(more); });
}
export const key = (song) => `${song.title}\n${song.artist}`;

// 30 seconds from Apple, drawn as bars that fill as it plays.
function preview(song) {
  const bars = el("span", { className: "bars", "aria-hidden": "true" }, Array.from({ length: 36 }, (_, i) => {
    const b = el("i"); b.style.height = `${28 + 70 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.6))}%`; return b;
  }));
  const label = el("span", {}, "Play preview"), face = el("span", { className: "face" }, icon("play"));
  const mine = () => player.src === song.preview_url;
  const paint = () => {
    const on = mine() && !player.paused, done = mine() && player.duration ? (player.currentTime / player.duration) * bars.children.length : 0;
    face.replaceChildren(icon(on ? "stop" : "play"));
    label.textContent = on ? "Stop preview" : "Play preview";
    [...bars.children].forEach((b, i) => b.classList.toggle("on", on && i < done));
  };
  const b = el("button", { type: "button", className: "preview", on: { click: () => {
    if (mine() && !player.paused) return player.pause();
    player.src = song.preview_url;
    store.addPlayed(song);
    dispatchEvent(new Event("previewstart"));
    player.play().catch((e) => { if (e.name !== "AbortError") toast("The preview couldn't be played."); });
  } } }, face, label, bars);
  player.onplay = player.onpause = player.onended = player.ontimeupdate = paint;
  return el("div", {}, b, el("p", { className: "soft small" }, "Preview provided courtesy of iTunes"));
}

export async function shareSong(song) {
  const links = store.links(song), url = (["apple_music", "spotify", "youtube"].map((k) => links[k]).find((l) => l.direct) ?? links.youtube).url;
  const text = `${song.title} by ${song.artist}`;
  try {
    if (navigator.share) await navigator.share({ title: song.title, text, url });
    else { await navigator.clipboard.writeText(`${text} ${url}`); toast("Link copied."); }
  } catch (e) { if (e.name !== "AbortError") toast("Sharing isn't available in this browser."); }
}
