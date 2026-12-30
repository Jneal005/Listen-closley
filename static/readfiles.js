// Reads what Spotify, Apple Music and iTunes let you download, right here in the
// browser: nothing is uploaded. Gives songs, playlists and a list of what couldn't be read.
const MOST = 60e6; // bytes of one list; real ones are far smaller

// ---- zip files, also zips inside zips ----
async function* unzip(blob) {
  const tail = new DataView(await blob.slice(-65557).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("This zip file isn't complete. Download it again.");
  const size = tail.getUint32(end + 12, true), start = tail.getUint32(end + 16, true);
  if (start === 0xffffffff) throw new Error("This zip file is too big to open here. Extract it first, then choose the files inside.");
  const list = new DataView(await blob.slice(start, start + size).arrayBuffer());
  for (let i = 0; i + 46 <= list.byteLength && list.getUint32(i, true) === 0x02014b50;) {
    const packed = list.getUint16(i + 10, true), length = list.getUint32(i + 20, true), full = list.getUint32(i + 24, true), n = list.getUint16(i + 28, true), at = list.getUint32(i + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(list.buffer, i + 46, n));
    i += 46 + n + list.getUint16(i + 30, true) + list.getUint16(i + 32, true);
    yield { name, size: full, async blob() {
      const head = new DataView(await blob.slice(at, at + 30).arrayBuffer()), from = at + 30 + head.getUint16(26, true) + head.getUint16(28, true), body = blob.slice(from, from + length);
      if (packed === 0) return body;
      if (packed !== 8) throw new Error("This zip file is packed in a way the browser can't open. Extract it first, then choose the files inside.");
      return new Response(body.stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob();
    } };
  }
}
const base = (path) => path.split(/[\\/]/).pop();
const LISTS = /^(playlist\d*|yourlibrary|.*library.*(tracks|playlists).*)\.json$/i; // the rest of the download is about you, and isn't opened
async function* texts(name, blob, inside = false) {
  if (new Uint8Array(await blob.slice(0, 2).arrayBuffer()).join() === "80,75") {
    for await (const f of unzip(blob)) {
      const file = base(f.name);
      if (f.name.includes("__MACOSX")) continue;
      if (/\.zip$/i.test(file) ? /media.?services|apple music|library|playlist/i.test(f.name) : LISTS.test(file) || /\.xml$/i.test(file) || (/\.(csv|txt)$/i.test(file) && !/apple|activity|read.?me/i.test(f.name) && f.size < 5e6)) yield* texts(file, await f.blob(), true);
    }
    return;
  }
  if (blob.size > MOST) throw new Error(`"${name}" is too big to be a list of songs.`);
  const bytes = new Uint8Array(await blob.arrayBuffer()), wide = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes.length > 3 && bytes[1] === 0 && bytes[3] === 0); // iTunes writes text this way
  yield { name, inside, text: new TextDecoder(wide ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8").decode(bytes).replace(/^\ufeff/, "") };
}

// ---- one song, whatever it came from ----
const text = (v) => (typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, 300) : "");
const time = (v) => { const t = Date.parse(v); return t > 0 && t < Date.now() ? t : undefined; };
function make(title, artist, { album, genre, year, seconds, uri, at, fav } = {}) {
  const song = { title: text(title), artist: text(artist) };
  if (!song.title || !song.artist) return null;
  if (text(album)) song.album = text(album);
  if (text(genre)) song.genre = text(genre);
  if (/^\d{4}/.test(text(year))) song.year = text(year).slice(0, 4);
  if (seconds > 0 && seconds < 36000) song.seconds = Math.round(seconds);
  const id = text(uri).match(/^spotify:track:(\w{10,30})$/)?.[1];
  if (id) song.links = { spotify: { url: `https://open.spotify.com/track/${id}`, direct: true } };
  return { song, at: time(at), fav: !!fav };
}

// ---- each kind of file ----
const readers = {
  spotifyPlaylists(data, out) {
    for (const p of data.playlists) {
      const songs = [];
      for (const i of p.items ?? []) {
        const t = i.track ?? {}, s = make(t.trackName, t.artistName, { album: t.albumName, uri: t.trackUri });
        if (s) songs.push(s.song);
        else if (i.episode) out.skip(i.episode.episodeName ?? "A podcast episode", "podcast");
        else if (i.localTrack) out.skip(typeof i.localTrack === "string" ? i.localTrack : i.localTrack.uri ? decodeURIComponent(i.localTrack.uri.split(":").slice(2, 5).filter(Boolean).join(", ").replace(/\+/g, " ").replace(/%(?![\da-f]{2})/gi, "")) : "A file from your own computer", "a file from your own computer");
        else out.skip(t.trackName || `A song in "${p.name}"`, "no title or artist in the file");
      }
      out.playlist("spotify", p.name, songs, p.description);
    }
  },
  spotifyLibrary(data, out) {
    for (const t of data.tracks) out.song(make(t.track, t.artist, { album: t.album, uri: t.uri, fav: true }), t.track); // in Spotify these are the liked songs
  },
  appleTracks(data, out) {
    for (const t of data) {
      const s = make(t.Title ?? t.Name, t.Artist ?? t["Album Artist"], { album: t.Album, genre: t.Genre, year: t["Track Year"], seconds: t["Track Duration"] / 1000, at: t["Date Added To Library"] ?? t["Date Added"],
        fav: Object.entries(t).some(([k, v]) => /like|love|favou?rite/i.test(k) && /^(true|liked?|loved?|favou?rited?)$/i.test(String(v))) });
      for (const k of ["Track Identifier", "Purchased Track Identifier", "Apple Music Track Identifier", "Tag Matched Track Identifier"]) if (s && t[k]) out.byId.set(String(t[k]), s.song);
      if (!/video|podcast|book|movie|show/i.test(t["Content Type"] ?? "")) out.song(s, t.Title ?? t.Name);
    }
  },
  applePlaylists(data, out) { // these only hold song numbers, so they wait until all files are read
    out.later.push(() => {
      for (const p of data) {
        const ids = p["Playlist Item Identifiers"] ?? [];
        if (!ids.length) continue;
        const songs = ids.map((id) => out.byId.get(String(id))).filter(Boolean), name = p.Title ?? p.Name;
        if (songs.length < ids.length) out.skip(`${ids.length - songs.length} of the ${ids.length} songs in "${name}"`, "not in the list of library songs");
        out.playlist("apple", name, songs, p.Description);
      }
    });
  },
  itunes(xml, out) {
    const doc = new DOMParser().parseFromString(xml, "text/xml"), top = doc.querySelector("plist > dict");
    if (doc.querySelector("parsererror") || !top) throw new Error("This library file is damaged. Export it again.");
    const value = (n) => (n.tagName === "dict" ? dict(n) : n.tagName === "array" ? [...n.children].map(value) : n.tagName === "true" ? true : n.tagName === "false" ? false : n.tagName === "integer" ? Number(n.textContent) : n.textContent);
    const dict = (d) => { const o = new Map(), kids = d.children; for (let i = 0; i + 1 < kids.length; i += 2) o.set(kids[i].textContent, value(kids[i + 1])); return o; };
    const all = dict(top), byId = new Map(), lists = (all.get("Playlists") ?? []).filter((p) => !p.has("Master") && !p.has("Distinguished Kind") && !p.has("Folder") && p.get("Visible") !== false);
    const whole = (all.get("Playlists") ?? []).some((p) => p.has("Master")); // one exported playlist isn't a whole library
    for (const [id, t] of all.get("Tracks") ?? []) {
      if (["Podcast", "Movie", "TV Show", "Has Video", "Audiobooks"].some((k) => t.get(k))) continue;
      const s = make(t.get("Name"), t.get("Artist") ?? t.get("Album Artist"), { album: t.get("Album"), genre: t.get("Genre"), year: t.get("Year"), seconds: t.get("Total Time") / 1000, at: t.get("Date Added"), fav: t.get("Loved") || t.get("Favorited") });
      if (s) byId.set(id, s.song);
      if (whole || !s) out.song(s, t.get("Name"));
    }
    for (const p of lists) out.playlist("apple", p.get("Name"), (p.get("Playlist Items") ?? []).map((i) => byId.get(String(i.get("Track ID")))).filter(Boolean));
  },
  table(raw, out, name) {
    const first = raw.slice(0, raw.search(/[\r\n]|$/)), mark = ["\t", ",", ";"].map((c) => [first.split(c).length, c]).sort((a, b) => b[0] - a[0])[0][1];
    const [head, ...rows] = cells(raw, mark), names = head.map((h) => h.trim().toLowerCase());
    const column = (...options) => { const i = options.map((o) => names.indexOf(o)).find((x) => x >= 0); return (row) => (i == null ? undefined : row[i]); };
    const title = column("track name", "title", "song", "song name", "track", "name"), artist = column("artist name(s)", "artist name", "artists", "artist");
    if (title(head) == null || artist(head) == null) return false;
    const album = column("album name", "album"), genre = column("genre"), year = column("year", "release date", "album release date"), list = column("playlist name", "playlist"), type = column("type");
    const ms = column("track duration (ms)", "duration (ms)"), long = column("time"), uri = column("track uri", "spotify uri"), fav = column("favorite"), own = names.includes("found on"), lists = new Map();
    for (const row of rows) {
      if (row.length < 2) continue;
      const clean = (v) => (own ? v?.replace(/^'(?=[=+\-@])/, "") : v);
      const s = make(clean(title(row)), clean(artist(row))?.replace(/;/g, ", "), { album: clean(album(row)), genre: genre(row), year: year(row), seconds: ms(row) ? ms(row) / 1000 : Number(long(row)), uri: uri(row), fav: own ? fav(row) === "yes" : /fav|like/i.test(type(row) ?? "") });
      if (own || /fav|like/i.test(type(row) ?? "")) out.song(s, title(row));
      else if (!s) out.skip(title(row) || "A line without a title", "no title or artist in the file");
      else { const where = text(list(row)) || base(name).replace(/\.\w+$/, "").replace(/_/g, " "); lists.set(where, [...(lists.get(where) ?? []), s.song]); }
    }
    for (const [where, songs] of lists) out.playlist("file", where, songs);
  },
};
function cells(raw, mark) {
  const rows = [[]];
  let cell = "", quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quoted) { if (c !== '"') cell += c; else if (raw[i + 1] === '"') { cell += c; i++; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === mark) { rows.at(-1).push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && raw[i + 1] === "\n") i++; rows.at(-1).push(cell); cell = ""; rows.push([]); }
    else cell += c;
  }
  rows.at(-1).push(cell);
  return rows;
}

function open({ name, text: raw, inside }, out) {
  if (/^\s*[[{]/.test(raw)) {
    let data;
    try { data = JSON.parse(raw); } catch { throw new Error(`"${name}" is damaged. Download it again.`); }
    const has = (key) => Array.isArray(data) && data.some((x) => x && key in x);
    if (Array.isArray(data?.playlists)) return readers.spotifyPlaylists(data, out);
    if (Array.isArray(data?.tracks) && (!data.tracks.length || "track" in data.tracks[0])) return readers.spotifyLibrary(data, out);
    if (has("Playlist Item Identifiers")) return readers.applePlaylists(data, out);
    if (has("Track Identifier") || (has("Title") && has("Artist"))) return readers.appleTracks(data, out);
    return false;
  }
  if (/^\s*<\?xml|^\s*<plist/.test(raw) && raw.includes("<plist")) return readers.itunes(raw, out);
  return /\.(csv|txt|tsv)$/i.test(name) && readers.table(raw, out, name);
}

/** { songs: [{ song, at, fav }], playlists: [{ from, name, note, songs }], skipped: [{ name, why }] } */
export async function readFiles(files) {
  const songs = [], playlists = [], skipped = [], used = new Map();
  const out = {
    byId: new Map(), later: [],
    song: (s, name) => (s ? songs.push(s) : out.skip(name || "A song without a title", "no title or artist in the file")),
    skip: (name, why) => skipped.push({ name: text(name) || "Something without a name", why }),
    playlist: (kind, name, list, note) => {
      name = (text(name) || "Playlist").slice(0, 80);
      const n = (used.get(name) ?? 0) + 1; // two playlists may share a name
      used.set(name, n);
      if (list.length) playlists.push({ from: `import:${kind}:${name}${n > 1 ? `:${n}` : ""}`, name, note: text(note).slice(0, 200) || undefined, songs: list });
    },
  };
  let known = 0;
  for (const file of files) for await (const part of texts(file.name, file)) if (open(part, out) !== false) known++;
  out.later.forEach((fn) => fn());
  if (!known) throw new Error("There are no songs or playlists in here that Listen can read. Check that it's the file from the steps on this page.");
  return { songs, playlists, skipped };
}
