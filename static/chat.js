// The chat screen. What it answers comes from brain.js. The conversation lasts until the page is closed.
import { el, button, icon, songRow, toast } from "./ui.js";
import { answer, EXAMPLES, forget } from "./brain.js";
import { playSongs } from "./player.js";
import { addToPlaylist } from "./playlists.js";
import { showFriends } from "./people.js";
import { showChats } from "./messages.js";
import { notifyOffer } from "./notify.js";
import { me } from "./sync.js";
import * as store from "./store.js";

const FEW = 5;
let talk = []; // { mine, say, songs, name, all }
let tab = "helper", busy = false, redraw = () => {};

export function showChat(root, links, country) {
  const { openSong, openPlaylist } = links;
  const log = el("div", { className: "talk", role: "log", "aria-live": "polite", "aria-label": "Conversation" });
  const input = el("input", { type: "text", id: "chat-words", placeholder: "Ask for music, or about your library", "aria-label": "Your message", maxLength: 300, autocomplete: "off", enterKeyHint: "send" });
  const send = el("button", { className: "solid", "aria-label": "Send" }, icon("up"));

  async function ask(text) {
    if (busy || !text.trim()) return;
    talk.push({ mine: true, say: text.trim() });
    busy = true;
    redraw(true);
    let reply;
    try { reply = await answer(text, country); } catch (e) { reply = { say: e instanceof TypeError || e.name === "TimeoutError" ? "I couldn't reach the server. Check your connection and ask again." : e.message, retry: text }; }
    busy = false;
    talk.push(reply);
    talk = talk.slice(-60);
    redraw(true);
  }
  function bubble(m) {
    if (m.mine) return el("div", { className: "said mine" }, el("p", {}, m.say));
    const songs = m.songs ?? [], shown = m.all ? songs : songs.slice(0, FEW);
    return el("div", { className: "said" }, el("p", {}, m.say),
      songs.length > 0 && el("ul", { className: "rows" }, shown.map((s) => songRow(s, openSong))),
      el("div", { className: "playbuttons" },
        songs.length > shown.length && button(`Show all ${songs.length}`, () => { m.all = true; redraw(); }, "outline"),
        songs.length > 1 && el("button", { type: "button", className: "outline", on: { click: () => playSongs(songs) } }, icon("play"), "Play all"),
        songs.length > 1 && m.name && el("button", { type: "button", className: "outline", on: { click: () => {
          const id = store.makePlaylist(m.name, songs);
          if (!id) return toast("This browser is out of space for playlists.");
          toast(`"${m.name}" is now in your playlists.`, el("button", { type: "button", on: { click: () => openPlaylist(id) } }, "Open"));
        } } }, icon("plus"), "Save as a playlist"),
        songs.length > 0 && !m.name && el("button", { type: "button", className: "outline", on: { click: () => addToPlaylist(songs) } }, icon("plus"), "Add to a playlist"),
        m.retry && button("Ask again", () => ask(m.retry), "outline")));
  }
  redraw = (follow) => {
    if (!log.isConnected && root.contains(form)) return;
    log.replaceChildren(...(talk.length ? talk.map(bubble) : [el("div", { className: "said" }, el("p", {}, "Hi! Ask me for music, or about your library, playlists and history."))]),
      ...(busy ? [el("div", { className: "said thinking", "aria-label": "Thinking" }, el("i"), el("i"), el("i"))] : []));
    ideas.hidden = talk.length > 0;
    clear.hidden = !talk.length;
    if (follow) (log.lastElementChild).scrollIntoView({ block: talk.at(-1)?.songs?.length ? "start" : "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  const ideas = el("div", { className: "ideas" }, EXAMPLES.map((text) => button(text, () => ask(text), "outline")));
  const clear = button("Clear chat", () => { talk = []; forget(); redraw(); input.focus(); }, "quiet");
  const form = el("form", { className: "ask", on: { submit: (e) => { e.preventDefault(); const text = input.value; if (busy || !text.trim()) return; input.value = ""; ask(text); } } }, input, send);
  const helper = el("div", {}, el("div", { className: "row" }, clear), log, ideas, form, el("p", { className: "soft small" }, "The helper runs in your browser. Only song and artist names it looks up go to Apple's catalogue."));
  const talks = el("div"), list = el("div"), friends = el("div", { className: "friends" }, notifyOffer(), talks, list), on = document.body.dataset.accounts;
  const fill = () => { const people = on && tab === "friends"; helper.hidden = people; friends.hidden = !people; if (people) { showChats(talks); showFriends(list, links.findPeople); } else redraw(); };
  if (on && me.messages + me.asks) tab = "friends";
  const chip = (value, text) => el("label", {}, el("input", { type: "radio", name: "chattab", value, checked: tab === value, on: { change: () => { tab = value; fill(); } } }), el("span", {}, text));
  root.replaceChildren(el("h2", { className: "title" }, "Chat"), on ? el("div", { className: "switch tabs", role: "radiogroup", "aria-label": "Show in chat" }, chip("helper", "Music helper"), chip("friends", "Friends")) : "", helper, friends);
  fill();
}
