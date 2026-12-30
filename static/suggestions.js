// The suggestion box in Settings. Anyone can send one; only Listen's owner sees the list.
import { el, button, toast, undoable } from "./ui.js";
import { me } from "./sync.js";
import { account } from "./api.js";

let on = false, draft = "", state = "", problem = ""; // state: "", sending, sent
let list = null, more = false, trouble = false;
export const startSuggestions = (offered) => { on = !!offered; };
const box = () => document.getElementById("suggestions");
const said = (e) => (e instanceof TypeError || e.name === "TimeoutError" ? "Couldn't reach the server. Check your connection." : e.message);

export function suggestionPanel() {
  if (!on) return null;
  const panel = el("div", { className: "panel", id: "suggestions" });
  panel.redraw = () => panel.replaceChildren(...[...form(panel), me.owner && reader()].filter(Boolean));
  panel.redraw();
  if (me.owner) load();
  return panel;
}

function form(panel) {
  if (state === "sent") return [el("h3", {}, "Suggestions"), el("p", { role: "status" }, "Thank you. Your suggestion was sent."), button("Send another", () => { state = ""; panel.redraw(); panel.querySelector("textarea").focus(); }, "outline")];
  const field = el("textarea", { id: "suggestion", rows: 4, maxLength: 1000, required: true, value: draft, placeholder: "What would make Listen better?", on: { input: () => { draft = field.value; } } });
  const trap = el("input", { name: "website", tabIndex: -1, autocomplete: "off", "aria-hidden": "true", className: "trap" }); // people don't see it; programs that fill in every box do
  const send = async (e) => {
    e.preventDefault();
    if (state === "sending") return;
    if (draft.trim().length < 3) { problem = "Write a few words first."; return panel.redraw(); }
    state = "sending"; problem = ""; panel.redraw();
    try { await account.suggest(draft.trim(), trap.value); draft = ""; state = "sent"; if (me.owner) load(); } catch (err) { state = ""; problem = said(err); }
    box()?.redraw();
  };
  return [el("h3", {}, "Suggestions"), el("form", { className: "mailform", on: { submit: send } },
    el("label", { htmlFor: "suggestion" }, "Tell us what to add, change or fix"), field, trap,
    problem && el("p", { role: "alert" }, problem),
    el("div", { className: "playbuttons" }, el("button", { className: "solid", disabled: state === "sending" }, state === "sending" ? "Sending…" : "Send suggestion")),
    el("p", { className: "soft small" }, "It's sent without your name, so leave out anything private. No account needed."))];
}

// ---- for the owner ----
async function load() {
  try { ({ list, more } = await account.suggestions()); trouble = false; } catch { trouble = true; }
  box()?.redraw();
}
async function done(one, away) {
  try { await account.suggestionDone(one.id, away); } catch (e) { return toast(said(e)); }
  if (away) undoable("Suggestion put away.", () => done(one, false));
  load();
}
const day = (at) => new Date(at * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
function reader() {
  return el("section", { className: "sentin" }, el("h3", {}, list?.length ? `Sent in (${list.length}${more ? "+" : ""})` : "Sent in"), el("p", { className: "soft small" }, "Only you can see these."),
    trouble ? el("p", {}, "They couldn't be loaded. ", button("Try again", load, "quiet"))
    : !list ? el("p", {}, "Loading…") : !list.length ? el("p", {}, "Nothing yet.")
    : el("ul", {}, list.map((one) => el("li", {}, el("p", {}, one.text), el("div", {}, el("span", { className: "soft small" }, day(one.at)), button("Done", () => done(one, true), "quiet"))))));
}
let was = false;
addEventListener("accountchange", () => { if (was === !!me.owner) return; was = !!me.owner; list = null; box()?.redraw(); if (was && box()) load(); });
