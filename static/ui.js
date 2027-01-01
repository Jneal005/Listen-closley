// Small building blocks shared by every screen. Text from services is always set
// as text, never as markup.
export const $ = (id) => document.getElementById(id);

export function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "on") for (const [type, fn] of Object.entries(v)) node.addEventListener(type, fn);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...kids.flat().filter((k) => k != null && k !== false));
  return node;
}
export const button = (text, click, className = "solid") => el("button", { type: "button", className, on: { click } }, text);

const THUMB = "M7 10.500 11 3.500a2.300 2.300 0 0 1 2.300 2.300V9.500h5a2 2 0 0 1 2 2.400l-1.300 6.500a2 2 0 0 1-2 1.600H7ZM3.500 10.500H7V20H3.500Z";
const PATHS = {
  listen: "M4 10v4M8 6v12M12 9v6M16 4v16M20 10v4",
  discover: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M15.500 8.500l-2 5-5 2 2-5Z",
  library: "M5 4v16M10 4v16M15 4.5l4.500 15",
  charts: "M5 20v-6M12 20V4M19 20v-10",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M16.200 16.200 21 21",
  lyrics: "M5 6h14M5 11h9M5 16h12M5 21h6",
  chat: "M4 5h16v11H11l-5 4v-4H4Z",
  settings: "M4 7h9M19 7h1M4 17h1M11 17h9M16 4.500v5M8 14.500v5",
  heart: "M12 20C5 15 3 12 3 8.500A4.500 4.500 0 0 1 12 7a4.500 4.500 0 0 1 9 1.500C21 12 19 15 12 20Z",
  share: "M12 15V3M8 6.500 12 3l4 3.500M5 12v8h14v-8",
  trash: "M4 7h16M9 7V4h6v3M6.500 7l1 13h9l1-13",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400",
  moon: "M20 14.500A8.500 8.500 0 0 1 9.500 4 8.500 8.500 0 1 0 20 14.500Z",
  person: "M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8M4.500 20.500c.8-4 3.600-6 7.500-6s6.700 2 7.500 6",
  split: "M4 12h4M8 12c4 0 3-7 8-7h4M8 12c4 0 3 7 8 7h4M8 12h12",
  smile: "M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 0 0 0-17M8.500 14c.8 1.500 2 2.200 3.500 2.200s2.700-.7 3.500-2.200M9 9.500v.6M15 9.500v.6",
  people: "M9 5a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7M2.500 20c.6-3.700 3-5.500 6.500-5.500s5.900 1.800 6.500 5.500M15.500 5.300a3.500 3.500 0 0 1 0 6.400M17.500 14.900c2.300.7 3.600 2.400 4 5.100",
  back: "M15 5l-7 7 7 7",
  plus: "M12 5v14M5 12h14", check: "M5 12.500l4.500 4.500L19 7.500", close: "M6 6l12 12M18 6L6 18", more: "M5 12h.01M12 12h.01M19 12h.01",
  thumbup: THUMB, thumbdown: THUMB,
  queue: "M4 6h16M4 12h9M4 18h6M17.500 13.500v7M14 17h7", up: "M6 15l6-6 6 6", down: "M6 9l6 6 6-6", list: "M4 6h16M4 12h16M4 18h9", note: "M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0M20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  pause: "M8 5v14M16 5v14", next: "M5 5l10 7-10 7ZM19 5v14", previous: "M19 5L9 12l10 7ZM5 5v14",
  shuffle: "M3 7h4l9 10h5M3 17h4l3-3.300M13 10.300L16 7h5M18.500 4.500L21 7l-2.500 2.500M18.500 14.500L21 17l-2.500 2.500", repeat: "M4 12V9a3 3 0 0 1 3-3h12M16 3l3 3-3 3M20 12v3a3 3 0 0 1-3 3H5M8 21l-3-3 3-3",
  play: "M8 5l11 7-11 7Z", stop: "M7 7h10v10H7Z",
};
export function icon(name) {
  const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg"), path = document.createElementNS(NS, "path");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("class", `icon icon-${name}`); svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", PATHS[name]); svg.append(path);
  return svg;
}

export function art(song) {
  const box = el("div", { className: "art" }), letter = (song.title.match(/[\p{L}\p{N}]/u) ?? ["?"])[0].toUpperCase();
  if (!song.art_url) { box.textContent = letter; return box; }
  box.append(el("img", { src: song.art_url, alt: "", loading: "lazy", referrerPolicy: "no-referrer", className: "fresh", on: { load: (e) => e.target.classList.remove("fresh"), error: () => { box.textContent = letter; } } }));
  return box;
}

// A cover you press to play. In a list, the songs after it follow.
export function playArt(song, { label = `${song.title} by ${song.artist}`, click, cover } = {}) {
  const b = el("button", { type: "button", className: "play", "aria-label": `Play ${label}`, on: { click: click ?? (() => {
    const list = b.closest("li") ? [...b.closest("li").parentNode.querySelectorAll(".play")].map((x) => x.song).filter(Boolean) : [];
    dispatchEvent(new CustomEvent("playfrom", { detail: { song, list: list.includes(song) ? list : [song] } }));
  }) } }, cover ?? art(song), el("span", { className: "glyph", "aria-hidden": "true" }, icon("play"), el("span", { className: "eq" }, el("i"), el("i"), el("i"))));
  if (!click) Object.assign(b, { song, label });
  return b;
}

// New content drifts in for a moment after a page opens or loads.
let settled;
export function arrive() {
  document.body.classList.add("arriving");
  clearTimeout(settled);
  settled = setTimeout(() => document.body.classList.remove("arriving"), 1300);
}

// A row of covers that scrolls sideways.
export function shelf(title, songs, open) {
  return el("section", { className: "shelf" }, el("h2", {}, title),
    el("ul", {}, songs.map((song) => el("li", {}, playArt(song), el("button", { type: "button", className: "open", on: { click: () => open(song) } },
      el("b", {}, song.title), el("span", { className: "soft" }, song.artist))))));
}

// Opens the menu for a song: play it, queue it or add it to a playlist.
export const moreButton = (song) => el("button", { type: "button", className: "round", "aria-label": `More for ${song.title}`, on: { click: () => dispatchEvent(new CustomEvent("songmenu", { detail: song })) } }, icon("more"));

export const queueButton = (song) => el("button", { type: "button", className: "round", title: "Add to queue", "aria-label": `Add ${song.title} to the queue`, on: { click: () => dispatchEvent(new CustomEvent("queuesong", { detail: song })) } }, icon("queue"));
export const songButtons = (song) => [queueButton(song), moreButton(song)];

/** On phones and tablets held upright, pressing a song plays it. With a mouse, its name opens its page. */
const touch = matchMedia("(max-width: 59.99rem) and (pointer: coarse)");
export const tapPlays = () => touch.matches;

export function songRow(song, open, { rank, when, note, extra } = {}) {
  const plain = extra === false; // not a song, such as an artist
  return el("li", {}, rank && el("span", { className: "rank" }, String(rank)),
    !plain && playArt(song),
    el("button", { type: "button", className: plain ? "open whole" : "open", on: { click: () => open(song) } }, plain && art(song),
      el("span", {}, el("b", {}, song.title), el("span", { className: "soft" }, [when, song.artist, note].filter(Boolean).join(", ")))),
    ...(extra === undefined ? songButtons(song) : [extra]));
}

// A wall of album covers.
export const albumGrid = (albums, open, withArtist) => el("ul", { className: "covers" }, albums.map((a) => el("li", {},
  playArt(a, { click: () => dispatchEvent(new CustomEvent("playalbum", { detail: a })) }), el("button", { type: "button", className: "open", on: { click: () => open(a) } }, el("b", {}, a.title),
    el("span", { className: "soft" }, [withArtist && a.artist, a.year].filter(Boolean).join(", "))))));

export const failed = (e, retry) => el("div", { className: "panel" },
  el("p", {}, e.name === "TimeoutError" || e instanceof TypeError ? "Couldn't reach the server. Check your connection." : e.message), button("Try again", retry));
export const backButton = (back) => el("button", { type: "button", className: "back", on: { click: back } }, icon("back"), "Back");

let toastTimer;
export function toast(message, ...extra) {
  $("toast").replaceChildren(message, ...extra);
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 6000);
}
export function undoable(message, undo) {
  toast(message, el("button", { type: "button", on: { click: () => { undo(); $("toast").hidden = true; } } }, "Undo"));
}
