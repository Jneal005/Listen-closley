// Listening together. Every device plays for itself: YouTube's or Apple's preview, never sound from someone
// else. The server keeps which song, where in it and since when; this file makes the player here follow that,
// and tells the server when someone here plays, pauses, skips or changes the list. Anyone in it can do that.
import { $, el, icon, button, backButton, art, arrive, toast, failed } from "./ui.js";
import { steer, current, isPlaying, position, videoId, drawAll } from "./player.js";
import { avatar, peoplePicker, closed, toSettings, copy } from "./people.js";
import { me } from "./sync.js";
import { session } from "./api.js";
import * as store from "./store.js";

const MOST = 500, device = Array.from({ length: 8 }, () => Math.floor(Math.random() * 36).toString(36)).join("");
const said = (e) => (e instanceof TypeError || e.name === "TimeoutError" ? "Couldn't reach the server. Check your connection." : e.message);
const keeper = { get: () => { try { return sessionStorage.getItem("together"); } catch { return null; } }, set: (v) => { try { v ? sessionStorage.setItem("together", v) : sessionStorage.removeItem("together"); } catch { /* only for coming back after a reload */ } } };

let on = null; // the session: { code, host, rev, queue_rev, media, position, playing, stamp, leader, people, since }
let waiting = null, sending = false; // a change on its way to the server
let held = false, stuck = false; // quiet on this device only; the browser wants a press first
let moved = 0, jumps = 0, lead = 0, checkLead = false, resumed = 0, rested = 0, trouble = false;
let heard = 0, own = new Set(); // reactions
let signature = "", timer = 0, ticker = 0;

// ---- the shared clock ----
let samples = [];
const now = () => Date.now() + (samples[0]?.off ?? 0);
function clock(s, left, back) { // the quickest answers tell the time best
  const travel = Math.max(0, back - left - s.waited);
  samples = [{ off: s.now + travel / 2 - back, travel }, ...samples].slice(0, 12).sort((a, b) => a.travel - b.travel);
}
async function ask(call) {
  const left = Date.now(), s = await call();
  clock(s, left, Date.now());
  return s;
}
const where = () => on.position + (on.playing ? Math.max(0, now() - on.stamp) / 1000 : 0);
const sign = () => steer.list().songs.map(store.songKey).join("\n\n");

// ---- telling the others ----
function say(patch) {
  if (!on) return;
  steer.trim(MOST);
  const fresh = sign() !== signature;
  if (fresh) signature = sign();
  if ("playing" in patch || "media" in patch) { held = false; rested = patch.playing === false ? Date.now() : 0; }
  const state = { media: on.media, playing: on.playing, position: where(), ...patch };
  Object.assign(on, state, { stamp: now(), leader: "media" in patch ? device : on.leader });
  waiting = { ...state, at: Date.now(), songs: fresh || waiting?.songs };
  send();
}
async function send() {
  if (sending || !waiting || !on) return;
  const { at, songs, ...state } = waiting, { code } = on, { spot } = steer.list();
  waiting = null; sending = true;
  let s = null;
  try {
    s = await ask(() => session.change(code, { ...state, rev: on.rev, queue_rev: on.queue_rev, device: on.leader, spot, age: Math.min(10, (Date.now() - at) / 1000), ...(songs && { songs: steer.list().songs.map(store.keep) }) }));
  } catch (e) { if (on?.code === code) problem(e); } finally { sending = false; }
  if (!s || on?.code !== code) return;
  if (s.stale) { waiting = null; take(s); return poll(); } // someone else was first
  Object.assign(on, { rev: s.rev, queue_rev: s.queue_rev });
  if (waiting) send(); else on.stamp = s.stamp;
}
function problem(e) {
  if (["gone", "signed_out", "full", "no_username"].includes(e.code)) { end(); return toast(e.code === "gone" ? "The session has ended. Your music carries on." : said(e)); }
  trouble = true;
}

// ---- following the others ----
function take(s) {
  const old = on, song = current();
  on = { ...old, code: s.code, host: s.host, rev: s.rev, queue_rev: s.queue_rev, media: s.media, position: s.position, playing: s.playing, stamp: s.stamp, leader: s.device, open: s.open, yours: s.yours, people: s.people ? s.people.map((p) => ({ ...old.people?.find((x) => x.username === p.username), ...p })) : old.people };
  if (s.queue_rev !== old.queue_rev && !s.songs) { on.rev = 0; on.queue_rev = 0; return; } // the list comes with the next answer
  const { songs, spot } = steer.list();
  if (s.songs || spot !== s.spot) { steerQuietly(s.songs ?? songs, s.spot); }
  const same = s.media && song && current() && store.songKey(song) === store.songKey(current()) && old.media === s.media && old.rev;
  if (!same) { on.since = Date.now(); held = false; rested = 0; jumps = 0; checkLead = false; steer.play(s.spot, s.media); }
  tick();
}
function steerQuietly(songs, spot) { signature = songs.map(store.songKey).join("\n\n"); steer.setList(songs, spot); }

// Once a second: is the player here where it should be?
function tick() {
  if (!on || !on.rev || waiting || sending || held) return;
  const t = Date.now();
  if (!on.media) { // the device that picked the song finds out what plays it. If that takes too long, this one does.
    if (on.playing && on.leader !== device && t - on.since > 10000) { on.since = t; steer.play(steer.list().spot); }
    return;
  }
  const here = position(), want = where(), off = here.time - want, preview = here.how === "preview";
  if (on.playing && here.length > 0 && want > here.length + 4 && t - on.since > 4000) { on.since = t; return steer.next(); }
  if (!on.playing) {
    if (isPlaying()) return steer.stop();
    if (here.length && Math.abs(off) > 0.2 && t - moved > 2000) { moved = t; steer.move(want); }
    return;
  }
  if (!isPlaying()) { if (!stuck && here.length && want < here.length - 1 && t - resumed > 4000 && t - rested > 1500) { resumed = t; steer.resume(); } return; }
  if (!here.length || want > here.length - 1 || t - moved < 2500) return;
  if (checkLead && !preview) { lead = Math.min(2, Math.max(0, lead - off * 0.7)); checkLead = false; } // jumping takes the player a moment, so aim that much further next time
  if (Math.abs(off) > (preview ? 0.2 : jumps < 3 ? 0.4 : 1)) { // on a slow connection, close enough has to do
    moved = t; jumps++; checkLead = true;
    steer.move(Math.min(here.length - 0.5, want + (preview ? 0 : lead)));
  }
}

async function poll() {
  clearTimeout(timer);
  if (!on) return;
  const { code } = on;
  try {
    const known = on.people?.every((p) => "picture" in p), s = await ask(() => session.here(code, on.queue_rev, !known, heard));
    if (on?.code !== code) return;
    trouble = false;
    for (const r of s.reactions ?? []) { heard = Math.max(heard, r.id); if (!own.has(r.id)) float(r.emoji, r.from); }
    const people = on.people?.map((p) => p.username).join();
    if (!sending && !waiting) { if (s.rev !== on.rev) take(s); else Object.assign(on, { stamp: s.stamp, position: s.position, playing: s.playing, open: s.open, yours: s.yours, people: s.people.map((p) => ({ ...on.people?.find((x) => x.username === p.username), ...p })) }); }
    if (on.people?.map((p) => p.username).join() !== people) changed();
  } catch (e) { if (on?.code === code) problem(e); }
  if (!on) return;
  if (on.playing) on.quiet = 0; else on.quiet ||= Date.now();
  const still = on.quiet ? Date.now() - on.quiet : 0;
  if (still > 3600000) { leave(); return toast("The session was quiet for an hour, so you left it."); }
  clearTimeout(timer);
  timer = setTimeout(poll, still > 300000 ? 15000 : on.people?.length < 2 ? 5000 : 3000); // easy on the free server
}
document.addEventListener("visibilitychange", () => { if (on && !document.hidden) poll(); });

/** What the player tells this file while a session is on. */
const party = {
  say, tick, reactions: () => reactionBar(),
  leading: () => on.leader === device,
  look() { if (on.rev && sign() !== signature) say({}); }, // the list was changed here
  words: () => { const n = (on.people?.length ?? 1) - 1; return n > 0 ? `Together with ${n === 1 ? `@${on.people.find((p) => p.username !== me.profile?.username)?.username}` : `${n} others`}` : "Together: nobody else yet"; },
  started(media) { stuck = false; if (this.leading() && !on.media) say({ media, position: position().time || 0 }); else tick(); },
  blocked() { stuck = true; },
  hold() { if (isPlaying()) held = true; },
  toggle() {
    if (isPlaying()) { const { time } = position(); steer.stop(); return say({ playing: false, position: time || 0 }); }
    stuck = false; resumed = Date.now();
    if (!on.playing) say({ playing: true, position: position().time || 0 }); // everyone goes on
    held = false; // or only this device catches up
    if (!steer.resume()) steer.play(steer.list().spot, on.media ?? undefined);
  },
  /** Play or pause in YouTube's own player. Its state also changes when it loads, or when a phone goes to sleep. */
  pressed(playing) {
    if (held || stuck && !playing) return;
    const song = current(), t = Date.now();
    if (playing) { if (on.playing) return; if (rested && t - rested > 800) say({ playing: true, position: position().time }); else steer.stop(); return; }
    rested = t;
    if (!on.playing || document.hidden) return;
    setTimeout(() => {
      const here = position();
      if (on?.playing && !isPlaying() && !held && !document.hidden && current() === song && here.how === "youtube" && Date.now() - t < 2000 && here.time < here.length - 1.5) say({ playing: false, position: here.time });
    }, 600);
  },
  left: leave,
};

// ---- starting, joining and leaving ----
function begin(s, songs) {
  clearInterval(ticker);
  on = { code: s.code, rev: 0, queue_rev: 0, media: null, people: [], since: Date.now() };
  heard = 0; own = new Set();
  waiting = null; sending = false; held = false; stuck = false; rested = 0; moved = 0;
  keeper.set(s.code);
  if (songs) { // started here: what's on stays on
    signature = sign();
    Object.assign(on, { host: s.host, rev: s.rev, queue_rev: s.queue_rev, media: s.media, position: s.position, playing: s.playing, stamp: s.stamp, leader: s.device, open: s.open, yours: s.yours, people: s.people });
  }
  steer.attach(party);
  if (!songs) take({ songs: [], ...s });
  ticker = setInterval(tick, 1000);
  timer = setTimeout(poll, 3000);
  changed();
}
export const inSession = () => on?.code ?? null;
/** The code of the session that's on, or of a new one with what's playing. */
export async function offer() { if (!on) await start(); return on.code; }
async function start() {
  if (current()?.file || current()?.episode) throw new Error(`${current().file ? "Your own files" : "Podcasts"} can't be heard together. Play a song first.`);
  steer.dropFiles();
  steer.trim(MOST);
  const { songs, spot } = steer.list(), here = position(), playing = isPlaying();
  const media = here.how === "youtube" ? videoId() : here.how === "preview" && here.length ? "preview" : null;
  const s = await ask(() => session.start({ device, songs: songs.map(store.keep), spot, media, position: here.time || 0, playing, open: store.settings.openSession }));
  begin(s, true);
  if (!media) steer.play(spot); // Apple Music's player, or nothing loaded yet: start the song in a way that can be shared
}
export async function join(code) {
  steer.prime(); // while the press still counts
  if (on) await leave();
  const s = await ask(() => session.here(code, 0, true));
  begin(s);
}
function end() {
  clearTimeout(timer); clearInterval(ticker);
  on = null; waiting = null;
  keeper.set(null);
  steer.attach(null);
  changed();
}
async function leave() {
  if (!on) return;
  const { code } = on;
  end();
  try { await session.leave(code); } catch { /* the others see it in a moment anyway */ }
}

// ---- reactions: a quick emoji everyone in the session sees for a moment ----
const EMOJI = ["❤️", "🔥", "😂", "😍", "👏", "🎉", "😢", "👎"], NAMES = ["Love it", "Fire", "Funny", "Wow", "Applause", "Party", "Sad", "Not for me"];
function float(emoji, from) {
  const bubble = el("span", {}, el("i", { "aria-hidden": "true" }, emoji), el("span", { className: "by" }, `@${from}`), el("span", { className: "unseen" }, `: ${NAMES[EMOJI.indexOf(emoji)]}`));
  bubble.style.setProperty("--x", `${Math.round(Math.random() * 40)}px`);
  $("reactions").append(bubble);
  setTimeout(() => bubble.remove(), 3200);
}
export const reactionBar = () => el("div", { className: "reactionbar", role: "group", "aria-label": "React" }, EMOJI.map((emoji, i) => el("button", { type: "button", "aria-label": NAMES[i], title: NAMES[i], on: { click: async () => {
  if (!on) return;
  float(emoji, me.profile.username);
  try { own.add((await session.react(on.code, emoji)).id); } catch (e) { toast(said(e)); }
} } }, emoji)));
const openSwitch = (now, change) => el("label", { className: "check" }, el("span", {}, el("b", {}, "Show it to my friends"), el("span", { className: "soft" }, "They see what's on and can join, in Chat under Friends. Nobody else does.")),
  el("input", { type: "checkbox", checked: now, on: { change: (e) => change(e.target.checked, e.target) } }));

// ---- the screen ----
function changed() { if (document.body.dataset.view === "together") $("view-together").redraw?.(); if (current()) drawAll(); invite(); }
export function showTogether(root, code, { back }) {
  const act = (job, busy) => async (e) => { const b = e.currentTarget, text = b.textContent; b.disabled = true; b.textContent = busy; try { await job(); } catch (err) { b.disabled = false; b.textContent = text; toast(said(err)); } };
  const head = (...parts) => [backButton(back), el("h2", { className: "title", tabIndex: -1 }, "Listen together"), ...parts];
  const draw = async () => {
    const turn = (root.turn = Symbol()), out = closed("Sign in to listen together");
    if (code && me.known && !me.profile) store.openLink(code); // to come back to after signing in
    if (out) return root.replaceChildren(...head(out));
    if (!me.profile) return root.replaceChildren(...head(el("div", { className: "panel" }, el("p", {}, "Pick a username first, so others know who's there."), toSettings("Pick a username"))));
    if (on && (!code || code === on.code)) return root.replaceChildren(...head(...inside()));
    if (code) {
      root.replaceChildren(...head(el("p", { className: "soft" }, "Loading…")));
      try {
        const s = await session.look(code);
        if (root.turn !== turn) return;
        arrive();
        return root.replaceChildren(...head(el("div", { className: "panel joinpanel" }, el("h3", {}, `@${s.host}'s session`), el("div", { className: "songline" }, art(s.song), el("span", {}, el("b", {}, s.song.title), el("span", { className: "soft" }, s.song.artist))),
          faces(s.people), el("p", { className: "soft" }, on ? "You leave the session you're in." : "The music starts on this device, at the same spot as theirs."), button("Join", act(() => join(code), "Joining…")))));
      } catch (e) { if (root.turn === turn) root.replaceChildren(...head(e.code === "gone" ? el("p", { className: "panel" }, e.message) : failed(e, draw))); return; }
    }
    const song = current(), last = keeper.get();
    root.replaceChildren(...head(
      el("p", { className: "lead" }, "You and up to 9 others hear the same music at the same moment, each on your own device. It works with one song, an album or a playlist, and anyone in it can pause, skip or change what's playing."),
      me.invites.map((i) => el("div", { className: "panel" }, el("h3", {}, `@${i.from} is listening and asked you to join`), button("Join", act(() => join(i.code), "Joining…")))),
      last && el("div", { className: "panel" }, el("h3", {}, "You were in a session"), button("Go back in", act(async () => { try { await join(last); } catch (e) { if (e.code === "gone") { keeper.set(null); draw(); } throw e; } }, "Joining…"), "outline")),
      el("div", { className: "panel" }, el("h3", {}, "Start one"), song ? el("div", { className: "songline" }, art(song), el("span", {}, el("b", {}, song.title), el("span", { className: "soft" }, song.artist))) : el("p", {}, "Play a song, an album or a playlist first, then come back here."),
        song && openSwitch(store.settings.openSession, (v) => store.set("openSession", v)),
        song && button("Start with what's playing", act(start, "Starting…")))).flat().filter(Boolean));
  };
  const inside = () => [el("div", { className: "panel joinpanel" }, el("h3", {}, on.host === me.profile.username ? "Your session is on" : `@${on.host}'s session`), faces(on.people),
    el("p", { className: "soft" }, "Play, pause, skip or pick something else anywhere in the app, and it happens for everyone within a few seconds."),
    reactionBar(),
    on.yours && openSwitch(on.open, async (v, box) => { try { on.open = (await session.open(on.code, v)).open; store.set("openSession", v); } catch (e) { box.checked = !v; toast(said(e)); } }),
    el("div", { className: "playbuttons" }, button("Copy the link", () => copy(`${location.origin}/#together-${on.code}`)), button("Leave", () => leave(), "outline"))),
    el("div", { className: "panel joinpanel" }, el("h3", {}, "Ask someone to join"), el("p", { className: "soft" }, "They see it when they open Listen. A message with the link is quicker."),
      (root.picker ??= peoplePicker("Invite", async (p) => { await session.invite(on.code, p.username); toast(`@${p.username} sees your invitation in Listen.`); }, "Invited"))),
    el("p", { className: "soft small" }, "YouTube can show an ad to one person and not another. Their player catches up afterwards. To be quiet only here, turn your device's volume down.")];
  root.picker = null;
  root.redraw = draw;
  draw();
}
const faces = (people) => el("ul", { className: "faces" }, (people ?? []).map((p) => el("li", {}, avatar(p), el("span", {}, `@${p.username}`))));

// The button on the Listen screen, and invitations.
const told = new Set();
function invite() {
  const asked = me.invites.filter((i) => i.code !== on?.code);
  $("jointogether").replaceChildren(document.body.dataset.accounts ? el("a", { href: "#together", className: "outline" }, icon("people"), on ? "You're listening together" : asked.length ? `Listen with @${asked[0].from}` : "Listen together") : "");
  for (const i of asked) if (!told.has(i.code)) { told.add(i.code); if (!on) toast(`@${i.from} asked you to listen together.`, el("a", { href: `#together-${i.code}` }, "See")); }
}
addEventListener("accountchange", () => { if (on && me.known && !me.id && me.state !== "away") end(); invite(); });
/** After signing in and picking a username: on to the session whose link was opened before that. */
export function openTogether() {
  if (!me.profile) return;
  const code = store.takeLink();
  if (code && !on) location.hash = `#together-${code}`;
}
