// The only file that talks to the server.
const KEY = "passcode";
let typed = "";
export const passcode = { // only used if the server has one set
  get() { try { return localStorage.getItem(KEY) ?? typed; } catch { return typed; } },
  set(value) { typed = value; try { localStorage.setItem(KEY, value); } catch { /* kept until reload */ } },
};

async function get(path, params) {
  const res = await fetch(params ? `${path}?${new URLSearchParams(params)}` : path, { signal: AbortSignal.timeout(20000) });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error?.message ?? "Something went wrong on the server. Try again.");
  return body;
}
// Accounts. The extra header is something other websites can't send.
async function mine(path, method = "GET", body) {
  const res = await fetch(`/api/account${path}`, { method, headers: { "X-Listen": "1", ...(body && { "Content-Type": "application/json" }) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  const got = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(got.error?.message ?? "Something went wrong on the server. Try again."), { code: got.error?.code });
  return got;
}
export const account = { here: () => mine("/here"), who: () => mine(""), news: () => mine("/news"), signOut: () => mine("/signout", "POST"), remove: () => mine("", "DELETE"), sendCode: (email) => mine("/code", "POST", { email }), checkCode: (code) => mine("/code/check", "POST", { code }), suggest: (text, website) => mine("/suggestions", "POST", { text, website }), suggestions: () => mine("/suggestions"), suggestionDone: (id, done) => mine(`/suggestions/${id}`, "POST", { done }), sync: (cursor, changes) => mine("/sync", "POST", { cursor, changes }) };
const at = (name) => `/people/${encodeURIComponent(name)}`;
export const people = { save: (username, hidden) => mine("/profile", "POST", { username, private: hidden }), leave: () => mine("/profile", "DELETE"), picture: (picture) => mine("/picture", "POST", { picture }), find: (q) => mine(`/people?q=${encodeURIComponent(q)}`),
  person: (name, start = 0) => mine(`${at(name)}?start=${start}`), playlist: (name, key) => mine(`${at(name)}/playlists/${encodeURIComponent(key)}`), block: (name, blocked) => mine(`${at(name)}/block`, "POST", { blocked }), report: (name, why) => mine(`${at(name)}/report`, "POST", { why }), blocked: () => mine("/blocked"), follow: (name, follow) => mine(`${at(name)}/follow`, "POST", { follow }), friend: (name, step) => mine(`${at(name)}/friend`, "POST", { do: step }), friends: (faces = true) => mine(`/friends${faces ? "" : "?faces=false"}`), lately: () => mine("/friends/songs"), match: (name) => mine(`${at(name)}/match`),
  give: (what) => mine("/shares", "POST", what), shares: () => mine("/shares"), share: (id) => mine(`/shares/${id}`), sharesSeen: () => mine("/shares/seen", "POST"), unshare: (id) => mine(`/shares/${id}`, "DELETE") };
export const groups = { list: () => mine("/groups"), told: () => mine("/groups/told", "POST"), make: (name, songs) => mine("/groups", "POST", { name, songs }), one: (id, rev = 0) => mine(`/groups/${id}?rev=${rev}`), rename: (id, name) => mine(`/groups/${id}/name`, "POST", { name }), leave: (id) => mine(`/groups/${id}`, "DELETE"),
  add: (id, songs) => mine(`/groups/${id}/songs`, "POST", { songs }), takeOut: (id, song) => mine(`/groups/${id}/songs/${song}`, "DELETE"), person: (id, username, member) => mine(`/groups/${id}/people`, "POST", { username, member }) };
const talk = (name) => `/chats/${encodeURIComponent(name)}`;
export const chats = { list: (faces = true) => mine(`/chats${faces ? "" : "?faces=false"}`), one: (name, after = 0) => mine(`${talk(name)}?after=${after}`), older: (name, before) => mine(`${talk(name)}?before=${before}`), send: (name, what) => mine(talk(name), "POST", what),
  answer: (name, how) => mine(`${talk(name)}/${how}`, "POST"), react: (name, id, emoji) => mine(`${talk(name)}/${id}/react`, "POST", { emoji }), takeBack: (name, id) => mine(`${talk(name)}/${id}`, "DELETE") };
export const push = { key: () => mine("/push"), on: (device) => mine("/push", "POST", device), off: () => mine("/push", "DELETE"), test: () => mine("/push/test", "POST") };
export const session = { start: (state) => mine("/together", "POST", state), look: (code) => mine(`/together/${code}`), open: (code, open) => mine(`/together/${code}/open`, "POST", { open }), react: (code, emoji) => mine(`/together/${code}/react`, "POST", { emoji }), here: (code, queue_rev, faces, heard = 0) => mine(`/together/${code}/here`, "POST", { queue_rev, faces, heard }), change: (code, state) => mine(`/together/${code}/change`, "POST", state),
  leave: (code) => mine(`/together/${code}/leave`, "POST"), invite: (code, to) => mine(`/together/${code}/invite`, "POST", { to }) };
export const loadConfig = () => get("/api/config");
export const songDetails = ({ title, artist }) => get("/api/song", { title: title.slice(0, 200), artist: artist.slice(0, 200) });
export const songCover = ({ title, artist }) => get("/api/song", { title: title.slice(0, 200), artist: artist.slice(0, 200), brief: true });
export const search = (q, kind) => get("/api/search", { q, kind });
export const suggest = (q) => get("/api/suggest", { q: q.slice(0, 200) });
export const artistPage = (who) => get("/api/artist", who); // { id } or { name }
export const albumPage = (id) => get("/api/album", { id });
export const youtubeVideos = ({ title, artist }) => get("/api/youtube", { title: title.slice(0, 200), artist: artist.slice(0, 200) });
export const instrumentals = ({ title, artist }) => get("/api/instrumental", { title: title.slice(0, 200), artist: artist.slice(0, 200) });
export const lyricVideos = ({ title, artist }) => get("/api/lyric-video", { title: title.slice(0, 200), artist: artist.slice(0, 200) });
export const songFromVideo = (id) => get("/api/youtube/song", { id });
let names = null;
export const artistNames = () => (names ??= get("/names.json").catch((e) => { names = null; throw e; })); // about 2,500 well known artists, best known first
let mixes = null;
export const mixList = () => (mixes ??= get("/mixes.json").catch((e) => { mixes = null; throw e; }));
export const mixSongs = (key, country) => get("/api/mix", { key, country });
export const topSongs = (country, genre) => get("/api/charts", genre ? { country, genre } : { country });

export const podcastTop = (country, genre) => get("/api/podcasts", genre ? { country, genre } : { country });
export const podcastSearch = (q, country) => get("/api/podcasts", { q, country });
export const podcast = (id, country) => get("/api/podcast", { id, country });

export async function identify(clip, mode) {
  const res = await fetch(`/api/identify?mode=${mode}`, {
    method: "POST", headers: { "Content-Type": "audio/wav", "X-Passcode": encodeURIComponent(passcode.get()) },
    body: clip, signal: AbortSignal.timeout(45000),
  });
  const body = await res.json();
  return res.ok || body.error ? body : { error: { message: "Something went wrong on the server. Try again." } };
}
