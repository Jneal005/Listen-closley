// Keeps the library in step between a person's devices, once they've signed in. Without an
// account nothing here runs. Everything is still kept in the browser first, so the app works offline.
import * as store from "./store.js";
import { account } from "./api.js";

const { synced, syncState } = store;
const KINDS = Object.keys(synced);
const NOBODY = { name: "", email: null, id: null, owner: false, profile: null, unseen: 0, invites: [], groups: 0, messages: 0, asks: 0 };
export const me = { ...NOBODY, known: false, state: "out", at: 0, problem: "" }; // state: out, in, busy, again (signed out by the server). known: the server has been asked
const tell = () => dispatchEvent(new Event("accountchange"));

// A short fingerprint, to see what changed since the last time without keeping two copies.
function print(text) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}
// The same thing gives the same fingerprint, whatever order its parts are in.
const steady = (v) => (Array.isArray(v) ? v.map(steady) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, steady(v[k])])) : v);
const mark = (value) => print(JSON.stringify(steady(value)));
const local = (kind) => new Map(synced[kind].read().map(([key, value]) => [print(key), value]));

// Changed on two devices at once: keep what both did where that's possible, otherwise the newest.
function merge(kind, mine, theirs, first) {
  if (kind === "song") return { ...theirs, ...mine, song: { ...theirs.song, ...mine.song }, fav: first ? mine.fav || theirs.fav : mine.fav, times: Math.max(mine.times ?? 1, theirs.times ?? 1), at: Math.max(mine.at, theirs.at) };
  return (theirs.at ?? 0) > (mine.at ?? 0) ? theirs : mine;
}

function takeIn(news, state) {
  const by = new Map();
  for (const n of news) by.set(n.kind, [...(by.get(n.kind) ?? []), n]);
  for (const [kind, list] of by) {
    if (!synced[kind]) continue;
    const items = local(kind), added = new Map();
    for (const { key, value } of list) {
      const id = `${kind} ${key}`, mine = items.get(key), old = state.seen[id], dirty = mine && mark(mine) !== old;
      if (value) {
        const next = dirty ? merge(kind, mine, value, !old) : value;
        if (mine) items.set(key, next); else added.set(key, next);
        state.seen[id] = mark(value);
      } else {
        if (!dirty) items.delete(key); // changed here since, so it stays and goes back up
        delete state.seen[id];
      }
    }
    if (!synced[kind].write([...added.values(), ...items.values()])) throw new Error("This browser has no room left for your whole library.");
    // What didn't fit here isn't deleted online.
    const kept = local(kind);
    for (const { key } of list) if (!kept.has(key)) delete state.seen[`${kind} ${key}`];
  }
}
function changes(state) {
  const out = [], seen = new Set();
  for (const kind of KINDS) for (const [key, value] of local(kind)) {
    const id = `${kind} ${key}`, now = mark(value);
    seen.add(id);
    if (state.seen[id] !== now) out.push({ kind, key, value, now });
  }
  for (const id of Object.keys(state.seen)) if (!seen.has(id)) { const [kind, key] = id.split(" "); out.push({ kind, key, value: null }); }
  return out;
}

const hear = (got) => { for (const k of ["unseen", "invites", "groups", "messages", "asks"]) if (got[k] != null) me[k] = got[k]; };
let again = false, running = null;
/** Resolves to true once everything here is also in the account. */
export function syncNow() {
  if (running) { again = true; return running; }
  return (running = run().finally(() => { running = null; if (again) { again = false; soon(); } }));
}
async function run() {
  if (!me.id) return false;
  me.state = "busy"; tell();
  const work = async () => {
    let fresh = false;
    for (let round = 0; round < 200; round++) {
      const state = syncState.get();
      if (!state || state.id !== me.id) return false; // signed out in another tab
      const batch = [];
      let size = 0;
      for (const c of changes(state)) {
        const long = JSON.stringify(c.value).length;
        if (batch.length === 500 || (batch.length && size + long > 1e6)) break;
        batch.push(c); size += long;
      }
      const got = await account.sync(state.cursor, batch.map(({ kind, key, value }) => ({ kind, key, value })));
      const now = syncState.get(); // nothing else writes it while we hold the lock, except things dropped for room
      if (!now || now.id !== me.id) return false;
      if (got.news.length) { takeIn(got.news, now); fresh = true; }
      if (got.saved) for (const { kind, key, now: print } of batch) { if (print) now.seen[`${kind} ${key}`] = print; else delete now.seen[`${kind} ${key}`]; }
      now.cursor = got.cursor;
      hear(got);
      if (!syncState.set(now)) throw new Error("This browser has no room left for your whole library.");
      if (got.saved && !batch.length) break;
    }
    if (fresh) for (const type of ["librarychange", "playlistschange", "historychange", "ratingchange", "syncedin"]) dispatchEvent(new Event(type));
    return true;
  };
  try {
    const done = navigator.locks ? await navigator.locks.request("listen-sync", work) : await work();
    if (done) Object.assign(me, { state: "in", at: Date.now(), problem: "" }); else me.state = me.id ? "in" : "out";
    tell();
    return done;
  } catch (e) {
    if (e.code === "signed_out") Object.assign(me, { ...NOBODY, state: "again" }); else Object.assign(me, { state: "in", problem: e instanceof TypeError || e.name === "TimeoutError" ? "You're offline. Changes are kept here and saved later." : e.message });
    tell();
    return false;
  }
}

let timer = 0;
function soon() { clearTimeout(timer); if (me.id) timer = setTimeout(syncNow, 4000); }
const WATCHED = new Set(["found-songs", "playlists", "ratings", "history", "words", "videos", "shows"]);
addEventListener("stored", (e) => { if (WATCHED.has(e.detail)) soon(); });
addEventListener("trimmed", (e) => {
  const state = syncState.get();
  if (!state) return;
  for (const [at, k] of e.detail) delete state.seen[`play ${print(`${at} ${k}`)}`];
  syncState.set(state);
});
document.addEventListener("visibilitychange", () => { if (me.id && (document.hidden ? timer : Date.now() - me.at > 15000)) { clearTimeout(timer); timer = 0; syncNow(); } });
addEventListener("viewchange", () => { if (me.id && document.body.dataset.view === "library" && Date.now() - me.at > 15000) syncNow(); });
addEventListener("online", soon);

/** Asks what's new from other people: every minute while someone with a profile is using the app. */
export async function look() {
  if (!me.id || !me.profile) return;
  const { id } = me, was = JSON.stringify([me.unseen, me.invites, me.groups, me.messages, me.asks]);
  try { const got = await account.news(); if (me.id === id) hear(got); } catch { return; }
  if (JSON.stringify([me.unseen, me.invites, me.groups, me.messages, me.asks]) !== was) tell();
}
let used = Date.now();
for (const type of ["pointerdown", "keydown", "scroll"]) addEventListener(type, () => { used = Date.now(); }, { passive: true });
setInterval(() => { if (!document.hidden && Date.now() - used < 600000) look(); }, 60000); // easy on the free server

/** Called when the app opens or comes back, and right after signing in. A phone can finish signing in in
 *  another window, so the server is asked whether this browser has a session. */
let starting = null;
export const begin = (justNow = false) => (starting ??= enter(justNow).finally(() => { starting = null; }));
async function enter(justNow) {
  const state = syncState.get();
  if (!state && !justNow && !(await account.here().catch(() => ({}))).here) return;
  try {
    const { id, name, email, owner, profile = null, unseen = 0, invites = [], groups = 0, messages = 0, asks = 0 } = await account.who();
    if (state && state.id !== id) { store.clearAll(); for (const type of ["librarychange", "playlistschange", "historychange"]) dispatchEvent(new Event(type)); } // the last person's things don't end up in this account
    if (!state || state.id !== id) syncState.set({ id, cursor: 0, seen: {} });
    Object.assign(me, { id, name, email, owner, profile, unseen, invites, groups, messages, asks, state: "in" });
    tell();
    await syncNow();
  } catch (e) {
    Object.assign(me, e.code === "signed_out" ? { state: state ? "again" : "out" } : { state: "away", problem: "Your account can't be reached right now. Your music is still in this browser." });
    tell();
  }
}
/** False if something here isn't saved online yet; pass true to sign out anyway. */
export async function signOut(anyway = false) {
  if (!anyway && !(await syncNow())) return false;
  await account.signOut();
  clearTimeout(timer);
  store.clearAll();
  Object.assign(me, { ...NOBODY, state: "out", problem: "" });
  tell();
  return true;
}
export async function deleteAccount() {
  await account.remove();
  clearTimeout(timer);
  syncState.forget();
  Object.assign(me, { ...NOBODY, state: "out", problem: "" });
  tell();
}
