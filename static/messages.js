// One-to-one chats: words, songs and invitations to listen together. The list of them is in Chat, under Friends.
import { $, el, icon, button, backButton, art, songRow, arrive, toast, failed } from "./ui.js";
import { playSongs, current } from "./player.js";
import { sheet } from "./playlists.js";
import { avatar, closed, toSettings, keepAway } from "./people.js";
import { join, offer, inSession } from "./together.js";
import { me, look } from "./sync.js";
import { EMOJI, NAMES } from "./emoji.js";
import { seen } from "./notify.js";
import { chats, search } from "./api.js";
import * as store from "./store.js";

const said = (e) => (e instanceof TypeError || e.name === "TimeoutError" ? "Couldn't reach the server. Check your connection." : e.message);
const clock = (at) => {
  const d = new Date(at * 1000), today = new Date(), time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === today.toDateString() ? time : `${d.toLocaleDateString([], { day: "numeric", month: "short", ...(d.getFullYear() !== today.getFullYear() && { year: "numeric" }) })}, ${time}`;
};
const brief = (m) => (m.mine ? "You: " : "") + (m.kind === "song" ? `${m.song.title} by ${m.song.artist}` : m.kind === "session" ? "Listen together" : m.text);
const drafts = new Map(); // words typed but not sent, until the page is closed
addEventListener("accountchange", () => { if (!me.id) drafts.clear(); });

// ---- the list ----
export async function showChats(root) {
  const turn = (root.turn = Symbol()), faces = new Map();
  clearInterval(root.again);
  if (!me.id || !me.profile) return root.replaceChildren(); // the friends list below says what to do
  let was = "";
  const fill = async () => {
    try {
      const { list } = await chats.list(!faces.size), now = JSON.stringify(list.map((c) => [c.username, c.unread, c.request, c.last]));
      if (root.turn !== turn) return;
      for (const c of list) if (c.picture) faces.set(c.username, c.picture);
      if (now === was) return;
      was = now;
      const part = (title, some) => some.length > 0 && el("section", { className: "part" }, el("h3", {}, title), el("ul", { className: "peoplelist chats" }, some.map((c) => el("li", { className: c.unread ? "unread" : "" }, avatar({ ...c, picture: faces.get(c.username) }),
        el("a", { href: `#message-${c.username}` }, el("b", {}, `@${c.username}`), el("span", { className: "soft" }, brief(c.last))), el("span", { className: "side" }, el("span", { className: "soft small" }, clock(c.last.at)), c.unread > 0 && el("i", { className: "new" }, `${c.unread} new`))))));
      const held = root.contains(document.activeElement) && document.activeElement.hash;
      root.replaceChildren(...[part("Requests", list.filter((c) => c.request)), part("Chats", list.filter((c) => !c.request))].filter(Boolean));
      if (held) root.querySelector(`a[href="${held}"]`)?.focus({ preventScroll: true });
    } catch (e) { if (root.turn === turn && !was) root.replaceChildren(failed(e, () => showChats(root))); }
  };
  root.again = setInterval(() => {
    if (!root.isConnected || root.turn !== turn) return clearInterval(root.again);
    if (!document.hidden && !root.closest("[hidden]")) fill();
  }, 30000);
  await fill();
}

// ---- one of them ----
export function showMessages(root, name, { back, openSong }) {
  const turn = (root.turn = Symbol()), here = () => root.turn === turn && !root.hidden && root.isConnected;
  const out = closed("Sign in to chat with people");
  if (out) return root.replaceChildren(backButton(back), out);
  if (!me.profile) return root.replaceChildren(backButton(back), el("div", { className: "panel" }, el("p", {}, "Pick a username first, so they know who it's from."), toSettings("Pick a username")));
  root.replaceChildren(backButton(back), el("p", { className: "soft" }, "Loading…"));
  let chat = null, list = [], more = false, busy = false, picking = 0, timer = 0, lastNew = Date.now(), loading = null, drawn = "";
  const log = el("div", { className: "talk messages", role: "log", "aria-live": "polite", "aria-label": `Chat with ${name}` }), top = el("div"), ask = el("div"), older = el("div");

  // Only what's new is asked for. If something in between was missed, everything is.
  const load = () => (loading ??= fetchNew().finally(() => { loading = null; }));
  async function fetchNew() {
    const after = list.at(-1)?.id ?? 0, got = await chats.one(name, after);
    if (root.turn !== turn) return;
    const bottom = innerHeight + scrollY > document.documentElement.scrollHeight - 160, first = !chat;
    if (after) {
      const kept = new Set(got.kept), low = got.kept.length ? Math.min(...got.kept) : 0, have = new Set([...list, ...got.messages].map((m) => m.id));
      if (got.more || got.kept.some((id) => !have.has(id) && id > list[0].id)) { list = []; return fetchNew(); }
      const full = got.kept.length >= 50, live = new Set(got.live);
      list = [...list.filter((m) => kept.has(m.id) || (full && m.id < low)), ...got.messages];
      for (const m of list) if (!full || m.id >= low) { if (m.kind === "session") m.live = live.has(m.id); m.reactions = got.reactions[m.id] ?? []; }
    } else { list = got.messages; more = got.more; }
    seen(got.username).catch(() => {});
    chat = { ...got, picture: after ? chat.picture : got.picture };
    if (first) build();
    if (got.messages.length) { lastNew = Date.now(); if (me.messages) look(); }
    draw(first || (got.messages.length > 0 && (bottom || got.messages.at(-1).mine)));
  }
  // Every 4 seconds while people write, then slower, and not at all while nobody is at the page.
  function wait() {
    clearTimeout(timer);
    const quiet = Date.now() - Math.max(lastNew, touched);
    timer = setTimeout(async () => {
      if (!here()) return;
      if (!document.hidden && quiet < 1800000) try { await load(); } catch (e) { if (gone(e)) return; }
      wait();
    }, quiet < 120000 ? 4000 : quiet < 600000 ? 10000 : 30000);
  }
  let touched = Date.now();
  const touch = () => { const long = Date.now() - touched > 30000; touched = Date.now(); if (long && here()) { load().catch(() => {}); wait(); } };
  root.onpointerdown = root.onkeydown = touch;
  const woke = () => { if (root.turn !== turn) return document.removeEventListener("visibilitychange", woke); if (!document.hidden && here()) { touched = 0; touch(); } };
  document.addEventListener("visibilitychange", woke);
  const pushed = () => { if (root.turn !== turn) return removeEventListener("pushed", pushed); if (here() && !document.hidden) load().catch(() => {}); };
  addEventListener("pushed", pushed);
  const gone = (e) => { if (e.code !== "nobody" || root.turn !== turn) return false; root.turn = null; root.replaceChildren(backButton(back), el("p", { className: "panel" }, e.message)); return true; };

  async function send(what) {
    if (busy) return false;
    busy = true; go.disabled = true;
    try { await chats.send(name, what); await (loading ?? 0); await load().catch(() => {}); return true; } catch (e) { toast(said(e)); return false; } finally { busy = false; go.disabled = false; }
  }
  function bubble(m) {
    const body = m.kind === "song" ? el("ul", { className: "rows" }, songRow(m.song, openSong)) : m.kind === "session" ? [el("p", {}, m.mine ? "You asked to listen together." : `@${chat.username} wants to listen together.`),
      inSession() === m.code ? el("a", { href: "#together", className: "outline" }, "You're listening together") : m.live ? button("Join", async (e) => { const b = e.currentTarget; b.disabled = true; try { await join(m.code); draw(); } catch (err) { b.disabled = false; toast(said(err)); } }) : el("p", { className: "soft" }, "That session has ended.")] : el("p", {}, m.text);
    const face = chat.state === "open" && el("button", { type: "button", className: "round", title: "React", "aria-label": `React to: ${m.mine ? brief(m).slice(5) : brief(m)}`, "aria-expanded": picking === m.id, on: { click: () => { picking = picking === m.id ? 0 : m.id; draw(); } } }, icon("smile"));
    return el("div", { className: `message ${m.mine ? "mine" : ""}` }, m.mine && el("button", { type: "button", className: "round", title: "Take back", "aria-label": `Take back: ${brief(m).slice(5)}`, on: { click: () => takeBack(m) } }, icon("close")), m.mine && face,
      el("div", { className: `said ${m.mine ? "mine" : ""} ${m.kind}` }, body), !m.mine && face);
  }
  // Under a message: the emoji on it, and the ones to pick from after pressing the face.
  function reactions(m) {
    const own = m.reactions.find((r) => r.mine)?.emoji, name = (emoji) => NAMES[EMOJI.indexOf(emoji)];
    const given = [...new Set(m.reactions.map((r) => r.emoji))].map((emoji) => { const by = m.reactions.filter((r) => r.emoji === emoji), who = by.map((r) => (r.mine ? "you" : `@${chat.username}`)).join(" and ");
      return el("button", { type: "button", className: `chip ${emoji === own ? "own" : ""}`, title: who, "aria-label": `${name(emoji)}, from ${who}`, on: { click: () => react(m, emoji === own ? null : emoji) } }, emoji, by.length > 1 && el("span", {}, by.length)); });
    return [given.length > 0 && el("div", { className: `reactions ${m.mine ? "mine" : ""}` }, given),
      picking === m.id && el("div", { className: `reactionbar pick ${m.mine ? "mine" : ""}`, role: "group", "aria-label": "React" }, EMOJI.map((emoji) => el("button", { type: "button", title: name(emoji), "aria-label": name(emoji), "aria-pressed": emoji === own, on: { click: () => react(m, emoji === own ? null : emoji) } }, emoji)))];
  }
  async function react(m, emoji) {
    const old = m.reactions;
    picking = 0;
    m.reactions = [...old.filter((r) => !r.mine), ...(emoji ? [{ emoji, mine: true }] : [])];
    draw();
    try { await chats.react(name, m.id, emoji); } catch (e) { m.reactions = old; draw(); toast(said(e)); }
  }
  function takeBack(m) {
    sheet("Take this back?", el("p", {}, "It disappears for both of you."), el("div", { className: "playbuttons" }, button("Keep it", () => $("sheet").close()),
      button("Take it back", async () => { try { await chats.takeBack(name, m.id); list = list.filter((x) => x.id !== m.id); $("sheet").close(); draw(); } catch (e) { toast(said(e)); } }, "outline")));
  }
  function draw(follow) {
    const now = JSON.stringify([list, more, chat.state, inSession(), picking]);
    if (now !== drawn) {
      drawn = now;
      let before = 0;
      log.replaceChildren(...list.flatMap((m) => { const gap = m.at - before > 900; before = m.at; return [gap && el("p", { className: "soft small when" }, clock(m.at)), bubble(m), ...reactions(m)]; }).filter(Boolean),
        ...(list.length ? [] : [el("p", { className: "soft when" }, chat.state === "closed" ? `Follow @${chat.username} on their page, then you can write to them.` : "Nothing here yet. Say hi, or send a song.")]));
      older.replaceChildren(more ? button("Show older messages", async (e) => {
        e.currentTarget.disabled = true;
        try { const got = await chats.older(name, list[0].id), tall = document.documentElement.scrollHeight; list = [...got.messages, ...list]; more = got.more; draw(); scrollBy(0, document.documentElement.scrollHeight - tall); } catch (err) { toast(said(err)); draw(); }
      }, "outline") : "");
      ask.replaceChildren(chat.state === "request" ? el("div", { className: "panel" }, el("h3", {}, `@${chat.username} would like to chat`), el("p", {}, "You don't follow each other. Accept, or just answer, to keep chatting. If you ignore it, they aren't told."),
        el("div", { className: "playbuttons" }, button("Accept", () => answer("accept")), button("Ignore", () => answer("ignore"), "outline"), button("Block or report", () => keepAway(chat, back), "quiet")))
        : chat.state === "waiting" ? el("p", { className: "soft small when" }, `@${chat.username} doesn't follow you, so this arrived as a request. You can send up to 3 messages until they accept or follow you back.`) : "");
      form.hidden = chat.state === "closed";
    }
    if (follow) scrollTo(0, document.documentElement.scrollHeight);
  }
  async function answer(how) {
    try { await chats.answer(name, how); look(); if (how === "ignore") return back(); await load(); } catch (e) { toast(said(e)); }
  }
  const input = el("textarea", { id: "message-words", rows: 1, placeholder: "Message", "aria-label": "Your message", maxLength: 1000, value: drafts.get(name) ?? "", on: {
    input: () => { drafts.set(name, input.value); grow(); },
    // Enter sends with a keyboard. On a phone it starts a new line, like in other chats there.
    keydown: (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(pointer: fine)").matches) { e.preventDefault(); form.requestSubmit(); } } } });
  const grow = () => { input.style.height = "auto"; input.style.height = `${Math.min(140, input.scrollHeight)}px`; };
  const go = el("button", { className: "solid", "aria-label": "Send" }, icon("up"));
  const form = el("form", { className: "ask", on: { submit: async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || !(await send({ kind: "text", text }))) return;
    if (input.value.trim() === text) { input.value = ""; drafts.delete(name); grow(); }
    input.focus();
  } } }, el("button", { type: "button", className: "round", title: "Send a song", "aria-label": "Send a song", on: { click: () => pickSong("Send a song", (song) => send({ kind: "song", song: store.keep(song) })) } }, icon("note")),
    el("button", { type: "button", className: "round", title: "Listen together", "aria-label": "Listen together", on: { click: listen } }, icon("people")), input, go);
  /** Invites them to the session that's on, or starts one with what's playing, or with a song picked now. */
  async function listen(e) {
    const b = e.currentTarget, start = async () => { b.disabled = true; try { return await send({ kind: "session", code: await offer() }); } catch (err) { toast(said(err)); return false; } finally { b.disabled = false; } };
    if (chat.state === "waiting" || chat.state === "new" && !chat.follows_you) toast(`@${chat.username} gets this as a request first.`);
    if (inSession() || (current() && !current().file && !current().episode)) return start();
    pickSong("Pick a song to start with", (song) => { playSongs([song]); return start(); });
  }
  function build() {
    arrive();
    if ($("toast").querySelector("[href='#chat']")) $("toast").hidden = true;
    top.replaceChildren(el("div", { className: "chathead" }, avatar(chat), el("h2", { tabIndex: -1 }, el("a", { href: `#person-${chat.username}` }, `@${chat.username}`))));
    root.replaceChildren(backButton(back), top, older, log, ask, form);
    grow();
  }
  load().then(wait, (e) => { if (root.turn === turn && !gone(e)) root.replaceChildren(backButton(back), failed(e, () => showMessages(root, name, { back, openSong }))); });
}

// What's on, a search, and the newest songs in the library.
function pickSong(title, pick) {
  const results = el("div", { "aria-live": "polite" }), input = el("input", { type: "search", id: "send-words", placeholder: "Song or artist", "aria-label": "Search for a song", maxLength: 200, autocomplete: "off" });
  const rows = (songs) => el("div", { className: "lists" }, songs.map((song) => el("button", { type: "button", className: "item songitem", on: { click: async (e) => { const b = e.currentTarget; b.disabled = true; if ((await pick(song)) !== false) $("sheet").close(); else b.disabled = false; } } }, art(song), el("span", {}, el("b", {}, song.title), el("span", { className: "soft" }, song.artist)))));
  const song = current()?.file || current()?.episode ? null : current(), mine = store.all().slice(0, 15).map((x) => x.song);
  const first = () => results.replaceChildren(...[song && el("h3", {}, "Playing now"), song && rows([song]), mine.length > 0 && el("h3", {}, "From your library"), mine.length > 0 && rows(mine)].filter(Boolean));
  let turn = 0;
  const find = async () => {
    const q = input.value.trim(), now = ++turn;
    if (!q) return first();
    results.replaceChildren(el("p", { className: "soft" }, "Searching…"));
    try { const { songs } = await search(q, "songs"); if (now === turn) results.replaceChildren(songs.length ? rows(songs.slice(0, 20)) : el("p", {}, "Nothing found. Check the spelling or use fewer words.")); } catch (e) { if (now === turn) results.replaceChildren(failed(e, find)); }
  };
  first();
  sheet(title, el("form", { className: "bar", role: "search", on: { submit: (e) => { e.preventDefault(); find(); } } }, input, el("button", { className: "outline" }, "Search")), results);
}

// ---- something new: a dot on Chat, and a word about it ----
const before = { messages: 0, asks: 0 };
addEventListener("accountchange", () => {
  const link = $("nav").querySelector("[href='#chat']"), { messages, asks } = me;
  link?.classList.toggle("news", messages + asks > 0);
  if (messages + asks) link?.setAttribute("aria-label", `Chat, you have ${[messages && "new messages", asks && "friend requests"].filter(Boolean).join(" and ")}`); else link?.removeAttribute("aria-label");
  const see = (words) => { if (!["message", "chat"].includes(document.body.dataset.view)) toast(words, el("a", { href: "#chat" }, "See")); };
  if (messages > before.messages) see("You have a new message."); else if (asks > before.asks) see("You have a friend request.");
  Object.assign(before, { messages, asks });
});
