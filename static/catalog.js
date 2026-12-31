// Artist pages, album pages and search results.
import { playButtons, playSongs } from "./player.js";
import { addToPlaylist } from "./playlists.js";
import { el, art, playArt, arrive, button, songButtons, songRow, tapPlays, albumGrid, failed, backButton } from "./ui.js";
import { search, artistPage, albumPage } from "./api.js";

// Shows "loading", then the result, unless the person has moved on meanwhile.
export async function load(root, before, get, draw) {
  const turn = (root.turn = Symbol());
  root.replaceChildren(...before, el("p", { className: "soft" }, "Loading…"));
  try {
    const data = await get();
    if (root.turn === turn) { arrive(); root.replaceChildren(...before, ...draw(data).filter(Boolean)); }
    return data;
  } catch (e) {
    if (root.turn === turn) root.replaceChildren(...before, failed(e, () => load(root, before, get, draw)));
  }
}

const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const KINDS = [["album", "Albums"], ["ep", "EPs"], ["single", "Singles"]];

export const showArtist = (root, who, { back, openSong, openAlbum }) => load(root, [backButton(back)], () => artistPage(who), (a) => {
  const covers = a.albums.filter((x) => x.art_url).slice(0, 4);
  return [
    el("div", { className: "artisthead" },
      el("div", { className: `mosaic of${covers.length < 4 ? 1 : 4}`, "aria-hidden": "true" }, (covers.length < 4 ? covers.slice(0, 1) : covers).map((x) => art(x)), !covers.length && art({ title: a.name })),
      el("div", {}, el("h2", { tabIndex: -1 }, a.name),
        el("p", { className: "soft" }, [a.genre, ...KINDS.map(([k, name]) => { const n = a.albums.filter((x) => x.kind === k).length; return n && `${n} ${n === 1 ? name.slice(0, -1) : name}`.replace(/[AS](?=lbum|ingle)/, (c) => c.toLowerCase()); })].filter(Boolean).join(", ")))),
    a.songs.length > 0 && el("section", { className: "part" }, el("div", { className: "parthead" }, el("h3", {}, "Popular songs"), playButtons(a.songs)), el("ul", { className: "rows wide" }, a.songs.slice(0, 12).map((s) => songRow(s, openSong, { note: s.year })))),
    ...KINDS.map(([kind, name]) => {
      const list = a.albums.filter((x) => x.kind === kind);
      return list.length > 0 && el("section", { className: "part" }, el("h3", {}, name), albumGrid(list, openAlbum));
    }),
  ];
});

export const showAlbum = (root, id, { back, openSong, openArtist }) => load(root, [backButton(back)], () => albumPage(id), (a) => {
  const total = a.songs.reduce((n, s) => n + (s.seconds ?? 0), 0);
  return [el("div", { className: "albumpage" },
    el("div", { className: "cover" }, a.songs.length ? playArt(a, { click: () => playSongs(a.songs) }) : art(a)),
    el("div", { className: "about" },
      el("h2", { tabIndex: -1 }, a.title),
      el("button", { type: "button", className: "artist", "aria-label": `${a.artist}, see artist`, on: { click: () => openArtist(a.artist_id ? { id: a.artist_id } : { name: a.artist }) } }, a.artist, el("small", {}, "See artist")),
      el("p", { className: "soft" }, [a.year, a.genre, a.songs.length && `${a.songs.length} ${a.songs.length === 1 ? "song" : "songs"}`, total >= 60 && `${Math.round(total / 60)} minutes`].filter(Boolean).join(", ")),
      el("div", { className: "playbuttons" }, a.songs.length > 0 && [...playButtons(a.songs).children, button("Add to a playlist", () => addToPlaylist(a.songs), "outline")], a.url && el("a", { href: a.url, target: "_blank", rel: "noopener noreferrer", className: "outline" }, "Open in Apple Music")),
      a.songs.length ? el("ol", { className: "rows tracks" }, a.songs.map((s, i) => el("li", {}, el("span", { className: "rank" }, String(i + 1)),
        el("button", { type: "button", className: "open", on: { click: () => (tapPlays() ? playSongs(a.songs.map((x) => ({ ...x, art_url: x.art_url ?? a.art_url })), i) : openSong(s)) } }, el("span", {}, el("b", {}, s.title), s.artist !== a.artist && el("span", { className: "soft" }, s.artist)), s.seconds && el("span", { className: "soft" }, clock(s.seconds))), ...songButtons({ ...s, art_url: s.art_url ?? a.art_url }))))
        : el("p", {}, "Apple doesn't list the songs on this album."))) ];
});

export const showSearchResults = (root, q, kind, { openSong, openArtist, openAlbum }) => load(root, [], () => search(q, kind), (found) => {
  const list = found[kind];
  if (!list.length) return [el("p", {}, "Nothing found. Check the spelling or use fewer words.")];
  if (kind === "albums") return [albumGrid(list, openAlbum, true)];
  if (kind === "songs") return [el("ul", { className: "rows wide" }, list.map((s) => songRow(s, openSong, { note: s.year })))];
  return [el("ul", { className: "rows wide" }, list.map((a) => songRow({ title: a.name, artist: a.genre ?? "" }, () => openArtist({ id: a.id }), { extra: false })))];
});
