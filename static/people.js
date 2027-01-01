// Usernames and pictures, other people's music, and songs and playlists people share with each other.
import { $, el, icon, button, arrive, backButton, playArt, songRow, songButtons, toast, failed } from "./ui.js";
import { playSongs, playButtons } from "./player.js";
import { sheet, item, covers, trackList, count, length } from "./playlists.js";
import { me, look } from "./sync.js";
import { people, groups } from "./api.js";
import * as store from "./store.js";

const said = (e) => (e instanceof TypeError || e.name === "TimeoutError" ? "Couldn't reach the server. Check your connection." : e.message);
const tell = () => dispatchEvent(new Event("accountchange"));
export function avatar({ username = "", picture }, className = "") {
  return el("span", { className: `avatar ${className}`, "aria-hidden": "true" }, picture ? el("img", { src: picture, alt: "" }) : (username[0] ?? "?").toUpperCase());
}
export const toSettings = (text) => el("a", { href: "#settings", className: "solid", on: { click: () => $("sheet").close() } }, text);
/** What to show instead of other people's things when this browser isn't signed in, or null. */
export const closed = (title = "Sign in to see other people") => (me.id ? null : !me.known ? el("p", { className: "soft" }, "One moment…")
  : el("div", { className: "panel" }, el("h3", {}, title), el("p", {}, "Profiles and sharing are for people with an account."), toSettings("Go to Settings")));

// ---- your own profile, in Settings ----
const SEEN = "Other people who are signed in can find your username and see your picture, your library and your playlists, with their names and descriptions.";
const UNSEEN = "Nobody sees your history, favorites, thumbs, the song words you add, your email address or your Google name.";
let form = { name: null, private: false, problem: "", busy: false, leaving: false }, blocked = null;
const fresh = () => { form = { name: null, private: false, problem: "", busy: false, leaving: false }; blocked = null; };

export function profilePanel() {
  const box = el("div", { className: "panel", id: "profile" });
  const draw = () => {
    box.hidden = !me.id;
    box.replaceChildren(...(!me.id ? [] : me.profile ? mine() : first()).filter(Boolean));
  };
  const act = (job, done) => async (e) => {
    e?.preventDefault?.();
    if (form.busy) return;
    Object.assign(form, { busy: true, problem: "" });
    draw();
    try {
      const got = await job();
      if (got?.profile !== undefined) Object.assign(me, { profile: got.profile, unseen: got.unseen });
      form.busy = false;
      done?.();
      tell();
    } catch (err) { Object.assign(form, { busy: false, problem: said(err) }); }
    draw();
  };
  const field = (value) => el("input", { type: "text", id: "username", value, required: true, minLength: 3, maxLength: 20, pattern: "[A-Za-z0-9_]+", title: "3 to 20 letters, numbers or underscores", autocomplete: "off", autocapitalize: "none", spellcheck: false, placeholder: "For example music_fan", on: { input: (e) => { form.name = e.target.value; } } });
  const problem = () => form.problem && el("p", { role: "alert" }, form.problem);
  const hide = (on, change) => el("label", { className: "check" }, el("span", {}, el("b", {}, "Private profile"), el("span", { className: "soft" }, "Others see only your username and picture, not your library or playlists. You can still share.")),
    el("input", { type: "checkbox", checked: on, disabled: form.busy, on: { change } }));

  // One chooser for as long as the page is open. A phone can lose the picked photo if it's replaced while the photos are open.
  const chooser = el("input", { type: "file", id: "picture-file", accept: "image/jpeg,image/png,image/webp", "aria-label": "Your picture", on: { change: () => {
    const [file] = chooser.files;
    let photo = null;
    if (file) act(async () => { try { photo = await openPhoto(file); } catch (e) { toast(said(e)); throw e; } finally { chooser.value = ""; } }, () => fit(photo, async (data) => {
      const got = await people.picture(data);
      Object.assign(me, { profile: got.profile, unseen: got.unseen });
      tell(); draw(); toast("Your picture is saved.");
    }))();
  } } });
  const first = () => [el("h3", {}, "Your profile"), el("p", {}, "Pick a username to share songs and playlists with other people and look at theirs. Until you do, nobody can see you here."),
    el("form", { className: "mailform", on: { submit: act(() => people.save(form.name.trim(), form.private), () => { fresh(); toast(`You're @${me.profile.username} now.`); }) } },
      el("label", { htmlFor: "username" }, "Username"), field(form.name ?? ""),
      el("p", { className: "soft small" }, `Once you have one: ${SEEN[0].toLowerCase()}${SEEN.slice(1)} ${UNSEEN}`),
      hide(form.private, (e) => { form.private = e.target.checked; }), problem(),
      el("div", { className: "playbuttons" }, el("button", { className: "solid", disabled: form.busy }, form.busy ? "One moment…" : "Create my profile")))];

  const mine = () => {
    const p = me.profile;
    return [el("h3", {}, "Your profile"),
      el("div", { className: "who" }, el("label", { htmlFor: "picture-file", className: "pickface", title: p.picture ? "Change picture" : "Add a picture" }, avatar(p, "big"), el("span", { className: "plus", "aria-hidden": "true" }, icon("plus"))), el("div", {}, el("b", {}, `@${p.username}`), el("span", { className: "soft" }, p.private ? "Private" : "Visible to people who are signed in"), el("a", { href: `#person-${p.username}` }, "See my profile"))),
      el("div", { className: "playbuttons" }, el("label", { className: "outline filebutton" }, chooser, form.busy ? "One moment…" : p.picture ? "Change picture" : "Add a picture"),
        p.picture && button("Remove picture", act(() => people.picture(null)), "quiet"),
        form.name == null && button("Change username", () => { form.name = p.username; draw(); box.querySelector("#username").select(); }, "quiet")),
      form.name != null && el("form", { className: "mailform", on: { submit: act(() => people.save(form.name.trim(), p.private), fresh) } }, el("label", { htmlFor: "username" }, "New username"),
        el("div", { className: "mailrow" }, field(form.name), el("button", { className: "solid", disabled: form.busy }, "Save")), el("div", { className: "playbuttons" }, button("Keep the old one", () => { fresh(); draw(); }, "quiet"))),
      problem(),
      hide(p.private, (e) => { const on = e.target.checked; act(() => people.save(p.username, on), () => toast(on ? "Your library and playlists are hidden from others." : "Others can see your library and playlists."))(); }),
      el("p", { className: "soft small" }, `${p.private ? "While it's private, others can find your username and picture." : SEEN} ${UNSEEN}`),
      form.leaving ? el("div", {}, el("p", {}, "This removes your username and picture, and takes back everything you shared. Your music stays in your account."),
        el("div", { className: "playbuttons" }, button("Keep my profile", () => { form.leaving = false; draw(); }), button("Remove my profile", act(() => people.leave(), () => { fresh(); toast("Your profile is gone."); }), "outline")))
        : el("div", { className: "playbuttons" }, button("People you blocked", async () => { try { blocked = (await people.blocked()).people; } catch (e) { toast(said(e)); } draw(); }, "quiet"), button("Remove profile", () => { form.leaving = true; draw(); }, "quiet")),
      blocked && (blocked.length ? el("ul", { className: "peoplelist" }, blocked.map((name) => el("li", {}, el("span", {}, `@${name}`), button("Unblock", async () => { try { await people.block(name, false); blocked = blocked.filter((x) => x !== name); } catch (e) { toast(said(e)); } draw(); }, "outline")))) : el("p", { className: "soft small" }, "You haven't blocked anyone."))];
  };
  box.redraw = draw;
  draw();
  return box;
}
// ---- opening a photo, fitting it, and making it small ----
// Drawing it again also leaves out the place and camera details a photo can hold.
// Phones differ in how they open large or unusual photos, so there are several ways, the lightest first.
const picture = (src) => new Promise((done, fail) => { const i = el("img", { alt: "" }); i.onload = () => done(i); i.onerror = () => fail(new Error()); i.src = src; });
const WAYS = [
  async (file) => { const url = URL.createObjectURL(file); try { return { image: await picture(url), end: () => URL.revokeObjectURL(url) }; } catch (e) { URL.revokeObjectURL(url); throw e; } },
  async (file) => ({ image: await createImageBitmap(file, { resizeWidth: 768, resizeQuality: "high" }) }),
  async (file) => ({ image: await createImageBitmap(file) }),
  async (file) => ({ image: await picture(await new Promise((done, fail) => { const r = new FileReader(); r.onload = () => done(r.result); r.onerror = fail; r.readAsDataURL(file); })) }),
];
/** The whole photo on a canvas, at most 1,200 dots wide or high. */
async function openPhoto(file) {
  if (file.size < 200) throw new Error("Your phone didn't hand over that photo. Try again, or take a screenshot of it and pick that."); // an iPhone sometimes gives an empty stand-in
  for (const way of WAYS) {
    try {
      const { image, end } = await way(file), w = image.naturalWidth || image.width, h = image.naturalHeight || image.height, less = Math.min(1, 1200 / Math.max(w, h));
      const canvas = el("canvas", { width: Math.max(1, Math.round(w * less)), height: Math.max(1, Math.round(h * less)) }), pen = canvas.getContext("2d");
      pen.imageSmoothingQuality = "high";
      pen.drawImage(image, 0, 0, canvas.width, canvas.height);
      image.close?.(); end?.();
      if (!w || !h || !pen.getImageData(0, 0, canvas.width, canvas.height).data.some((v) => v)) continue; // a phone short of memory draws nothing, without saying so
      pen.globalCompositeOperation = "destination-over"; // white behind anything see-through
      pen.fillStyle = "#fff"; pen.fillRect(0, 0, canvas.width, canvas.height);
      return canvas;
    } catch { /* the next way */ }
  }
  throw new Error(`That picture couldn't be opened here (${file.type || "unknown kind"}, ${(file.size / 1e6).toFixed(1)} MB). Take a screenshot of it and pick that instead.`);
}
/** Lets someone move and zoom the photo inside the circle, then hands over the small square around it. */
function fit(photo, save) {
  const MOST = 5, least = Math.min(photo.width, photo.height), stage = el("canvas", { width: 600, height: 600, className: "cropper", tabIndex: 0, role: "img", "aria-label": "Your photo. Move it with the arrow keys, zoom with plus and minus." }), pen = stage.getContext("2d");
  let x = photo.width / 2, y = photo.height / 2, zoom = 1; // the middle of the circle, in the photo
  const keep = (v, all) => Math.max(least / zoom / 2, Math.min(all - least / zoom / 2, v));
  const paint = (to, size) => { const side = least / zoom; to.imageSmoothingQuality = "high"; to.drawImage(photo, x - side / 2, y - side / 2, side, side, 0, 0, size, size); };
  const slide = el("input", { type: "range", min: 1, max: MOST, step: 0.01, value: 1, "aria-label": "Zoom", on: { input: () => zoomAt(Number(slide.value)) } });
  function draw() {
    x = keep(x, photo.width); y = keep(y, photo.height);
    pen.clearRect(0, 0, 600, 600);
    paint(pen, 600);
    pen.beginPath(); pen.rect(0, 0, 600, 600); pen.arc(300, 300, 296, 0, 7); pen.fillStyle = "rgb(6 16 13 / .62)"; pen.fill("evenodd");
    pen.beginPath(); pen.arc(300, 300, 296, 0, 7); pen.lineWidth = 5; pen.strokeStyle = "#fff"; pen.stroke();
    slide.value = zoom;
  }
  /** Zooms, keeping what's at a spot (0 to 1, from the top left) where it is. */
  function zoomAt(next, px = 0.5, py = 0.5) {
    const was = least / zoom;
    zoom = Math.max(1, Math.min(MOST, next));
    const now = least / zoom;
    x += (px - 0.5) * (was - now); y += (py - 0.5) * (was - now);
    draw();
  }
  const move = (dx, dy) => { x -= dx * least / zoom; y -= dy * least / zoom; draw(); };
  const fingers = new Map(), spot = (e) => { const r = stage.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
  const middle = () => { const [a, b = a] = [...fingers.values()]; return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, apart: Math.hypot(a[0] - b[0], a[1] - b[1]) }; };
  const up = (e) => fingers.delete(e.pointerId), on = (type, fn) => stage.addEventListener(type, fn);
  on("pointerdown", (e) => { if (fingers.size > 1) return; fingers.set(e.pointerId, spot(e)); try { stage.setPointerCapture(e.pointerId); } catch { /* still works inside the photo */ } });
  on("pointermove", (e) => {
    if (!fingers.has(e.pointerId)) return;
    const before = middle();
    fingers.set(e.pointerId, spot(e));
    const now = middle();
    move(now.x - before.x, now.y - before.y);
    if (before.apart > 0.02 && now.apart > 0) zoomAt(zoom * now.apart / before.apart, now.x, now.y);
  });
  on("pointerup", up); on("pointercancel", up); on("lostpointercapture", up);
  stage.addEventListener("wheel", (e) => { e.preventDefault(); zoomAt(zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), ...spot(e)); }, { passive: false });
  on("keydown", (e) => {
    const go = { ArrowLeft: [0.05, 0], ArrowRight: [-0.05, 0], ArrowUp: [0, 0.05], ArrowDown: [0, -0.05] }[e.key];
    if (go) move(...go); else if (e.key === "+" || e.key === "=") zoomAt(zoom * 1.15); else if (e.key === "-") zoomAt(zoom / 1.15); else return;
    e.preventDefault();
  });
  const note = el("p", { role: "alert" }), step = (name, text, by) => el("button", { type: "button", className: "round", "aria-label": text, on: { click: () => zoomAt(zoom * by) } }, name);
  const done = button("Save picture", async () => {
    done.disabled = true; done.textContent = "Saving…"; note.textContent = "";
    try { await save(small(paint)); if (stage.isConnected) $("sheet").close(); } catch (e) { note.textContent = said(e); done.disabled = false; done.textContent = "Save picture"; }
  });
  draw();
  sheet("Fit your picture", el("p", { className: "soft" }, matchMedia("(pointer: coarse)").matches ? "Drag to move it. Pinch or use the slider to zoom." : "Drag to move it. Scroll or use the slider to zoom."), stage,
    el("div", { className: "zoomer" }, step("−", "Zoom out", 1 / 1.25), slide, step("+", "Zoom in", 1.25)), note, el("div", { className: "playbuttons" }, done, button("Cancel", () => $("sheet").close(), "quiet")));
}
function small(paint) {
  const size = 192, canvas = el("canvas", { width: size, height: size });
  paint(canvas.getContext("2d"), size);
  for (const quality of [0.85, 0.7, 0.5, 0.3]) {
    const data = canvas.toDataURL("image/jpeg", quality).split(",")[1];
    if (data.length < 39000) return data;
  }
  throw new Error("That picture couldn't be made small enough. Try another one.");
}
let was = "";
addEventListener("accountchange", () => {
  // Only when the profile itself changed, so a sync in the background doesn't wipe what someone is typing.
  const now = JSON.stringify([me.id, me.profile]);
  if (now !== was) { if (!me.id) { fresh(); box = null; } was = now; $("profile")?.redraw(); }
  const link = $("nav").querySelector("[href='#library']");
  link?.classList.toggle("news", me.unseen + me.groups > 0);
  if (me.unseen + me.groups > 0) link?.setAttribute("aria-label", "Library, a friend shared something with you"); else link?.removeAttribute("aria-label");
});

// ---- finding people ----
const tie = (p) => (p.follows && p.follows_you ? "Friends" : p.friend === "asks" ? "Wants to be friends" : p.follows_you ? "Follows you" : "");
/** Follows or unfollows; `p` is kept up to date. */
function followButton(p, then) {
  const b = el("button", { type: "button", on: { click: async () => {
    b.disabled = true;
    try {
      Object.assign(p, await people.follow(p.username, !p.follows));
      toast(!p.follows ? `You don't follow @${p.username} any more.` : p.follows_you ? `You and @${p.username} are friends now.` : `You follow @${p.username}. They're in Chat, under Friends.`);
      then?.();
    } catch (e) { toast(said(e)); }
    b.disabled = false; draw();
  } } });
  const draw = () => { b.className = "outline"; b.textContent = p.follows ? "Following" : "Follow"; b.setAttribute("aria-label", p.follows ? `Stop following ${p.username}` : `${b.textContent} ${p.username}`); b.title = p.follows ? "Press to stop following" : ""; };
  draw();
  b.redraw = draw;
  return b;
}
/** Add friend, Accept and Ignore, Requested, or Friends, whichever fits. `p` is kept up to date. */
function friendButtons(p, then) {
  const box = el("span", { className: "friendbuttons" });
  const press = (text, name, look, step, words) => el("button", { type: "button", className: look, "aria-label": `${name} ${p.username}`, on: { click: () => run(step, words) } }, text);
  async function run(step, words) {
    for (const b of box.children) b.disabled = true;
    try {
      const had = p.friend;
      Object.assign(p, await people.friend(p.username, step));
      toast(p.follows && p.follows_you && step !== "end" ? `You and @${p.username} are friends now.` : words);
      if (had === "asks") look();
      then?.();
    } catch (e) { toast(said(e)); if (e.code === "gone") { p.friend = null; look(); then?.(); } }
    draw();
  }
  const draw = () => box.replaceChildren(...(p.follows && p.follows_you ? [el("button", { type: "button", className: "outline", "aria-label": `Friends with ${p.username}`, title: "Press to remove this friend", on: { click: () => sheet(`Remove @${p.username} as a friend?`, el("p", {}, "You won't follow each other any more. They aren't told."),
    el("div", { className: "playbuttons" }, button("Keep", () => $("sheet").close()), button("Remove friend", () => { $("sheet").close(); run("end", `You and @${p.username} aren't friends any more.`); }, "outline"))) } }, "Friends")]
    : p.friend === "asks" ? [press("Accept", "Accept the friend request from", "solid", "accept"), press("Ignore", "Ignore the friend request from", "outline", "ignore", "Ignored. They aren't told.")]
    : p.friend === "asked" ? [press("Requested", "Take back the friend request to", "outline", "cancel", "You took the request back.")]
    : [press("Add friend", "Add as a friend:", "solid", "ask", `Friend request sent to @${p.username}.`)]));
  draw();
  box.redraw = draw;
  return box;
}
// A person with a link to their page and a button to become friends. Following is on their page.
function followRow(p, then) {
  const note = el("span", { className: "soft" }), draw = () => { note.textContent = p.session ? `Listening to ${p.session.title} by ${p.session.artist}` : [tie(p), p.private && "Private"].filter(Boolean).join(", "); note.hidden = !note.textContent; };
  draw();
  return el("li", {}, avatar(p), el("a", { href: `#person-${p.username}` }, el("b", {}, `@${p.username}`), note), p.session && onAir(p.session), p.follows && el("a", { href: `#message-${p.username}`, className: "round", title: "Message", "aria-label": `Message ${p.username}` }, icon("chat")), !(p.session && p.follows) && friendButtons(p, () => { draw(); then?.(); })); // on a phone there's no room for all three
}
// Only friends, and only if the one who started it lets them see it.
const onAir = (s) => el("a", { href: `#together-${s.code}`, className: "solid" }, "Join");
const personRow = (p, side) => el("li", {}, avatar(p), el("span", {}, `@${p.username}`), side);
export async function findPeople(root, q) {
  const turn = (root.turn = root.asked = Symbol());
  if (closed()) return root.replaceChildren(closed());
  root.replaceChildren(el("p", { className: "soft" }, "Loading…"));
  try {
    const { people: found } = await people.find(q);
    if (root.turn !== turn) return;
    arrive();
    root.replaceChildren(...[!me.profile && el("div", { className: "panel" }, el("p", {}, "Others can't find you yet, because you haven't picked a username."), toSettings("Pick a username")),
      !q && found.length > 0 && el("h3", {}, "New here"),
      found.length ? el("ul", { className: "peoplelist" }, found.map((p) => followRow(p))) : el("p", {}, q ? "Nobody has a username that starts with that." : "Nobody else has a public profile yet. Type a username to look for someone.")].filter(Boolean));
  } catch (e) { if (root.turn === turn) root.replaceChildren(failed(e, () => findPeople(root, q))); }
}

// ---- friends: a tab in Chat ----
export async function showFriends(root, findSomeone) {
  const turn = (root.turn = Symbol()), out = closed("Sign in to have friends here");
  if (out) return root.replaceChildren(out);
  if (!me.profile) return root.replaceChildren(el("div", { className: "panel" }, el("p", {}, "Pick a username first. Then you can add friends, and they can add you."), toSettings("Pick a username")));
  root.replaceChildren(el("p", { className: "soft" }, "Loading…"));
  let all;
  clearInterval(root.again); // who's listening changes while the tab is open
  root.again = setInterval(() => {
    if (!root.isConnected || root.turn !== turn) return clearInterval(root.again);
    refresh();
  }, 30000);
  const refresh = async () => {
    if (document.hidden || root.closest("[hidden]") || document.body.dataset.view !== "chat") return;
    try { const old = new Map(all.map((p) => [p.username, p.picture])), got = (await people.friends(false)).people.map((p) => ({ ...p, picture: old.get(p.username) ?? null })), was = JSON.stringify(all); if (root.turn === turn && JSON.stringify(got) !== was) { all = got; draw(); } } catch { /* tried again soon */ }
  };
  let had = me.asks;
  const changed = () => { if (!root.isConnected || root.turn !== turn) return removeEventListener("accountchange", changed); if (all && had !== me.asks) refresh(); had = me.asks; };
  addEventListener("accountchange", changed);
  try { ({ people: all } = await people.friends()); } catch (e) { if (root.turn === turn) root.replaceChildren(failed(e, () => showFriends(root, findSomeone))); return; }
  if (root.turn !== turn) return;
  arrive();
  const part = (title, list, none) => (list.length || none) && el("section", { className: "part" }, el("h3", {}, list.length ? `${title} (${list.length})` : title), list.length ? el("ul", { className: "peoplelist" }, list.map((p) => followRow(p, draw))) : el("p", { className: "soft" }, none));
  function draw() {
    const held = root.contains(document.activeElement) && document.activeElement.closest("li")?.querySelector("b")?.textContent;
    root.replaceChildren(...[button("Find people", findSomeone, "outline"),
      part("Friend requests", all.filter((p) => p.friend === "asks")),
      part("Friends", all.filter((p) => p.follows && p.follows_you), "Find someone and press Add friend. Once they accept, they show up here."),
      part("Following", all.filter((p) => p.follows && !p.follows_you && p.friend !== "asks")),
      part("Waiting for an answer", all.filter((p) => !p.follows && p.friend === "asked")),
      part("Follow you", all.filter((p) => !p.follows && p.follows_you && !p.friend))].filter(Boolean));
    if (held) [...root.querySelectorAll("li")].find((li) => li.querySelector("b").textContent === held)?.querySelector("button").focus({ preventScroll: true });
  }
  draw();
}

// ---- what friends added lately: a part of Discover ----
/** `known` holds "title artist" of songs not to show. */
export function friendsShelf(openSong, known) {
  const box = el("div", { id: "friendsongs" });
  const fill = async () => {
    if (!me.profile) return box.replaceChildren();
    try {
      const { songs } = await people.lately(), seen = new Set(), fresh = songs.filter(({ song }) => { const k = `${song.title} ${song.artist}`.toLowerCase(); return !known.has(k) && !seen.has(k) && seen.add(k); }).slice(0, 12);
      box.replaceChildren(fresh.length ? el("section", { className: "shelf" }, el("h2", {}, "Friends added lately"), el("ul", {}, fresh.map(({ song, from }) => el("li", {}, playArt(song),
        el("button", { type: "button", className: "open", on: { click: () => openSong(song) } }, el("b", {}, song.title), el("span", { className: "soft" }, song.artist), el("span", { className: "soft" }, `@${from}`)))))) : "");
    } catch { /* Discover works without it */ }
  };
  box.fill = fill;
  fill();
  return box;
}

// ---- music match: how alike two friends' music is ----
export async function showTaste(root, name, { back, openSong }) {
  const turn = (root.turn = Symbol()), out = closed();
  if (out) return root.replaceChildren(backButton(back), out);
  root.replaceChildren(backButton(back), el("p", { className: "soft" }, "Comparing your music…"));
  let m;
  try { m = await people.match(name); } catch (e) { if (root.turn === turn) root.replaceChildren(backButton(back), ["nobody", "not_friends", "private"].includes(e.code) ? el("p", { className: "panel" }, e.message) : failed(e, () => showTaste(root, name, { back, openSong }))); return; }
  if (root.turn !== turn) return;
  arrive();
  const title = el("h2", { className: "title", tabIndex: -1 }, `You and @${m.username}`);
  if (m.score == null) return root.replaceChildren(backButton(back), title, el("p", { className: "panel" }, `You each need at least ${m.enough} songs in your library or playlists to compare.`));
  const words = m.score >= 70 ? "You two could share one library." : m.score >= 40 ? "You have a lot in common." : m.score >= 15 ? "You meet in a few places." : "Very different tastes. There's plenty to discover.";
  const bar = el("i"); bar.style.width = `${m.score}%`;
  const list = { name: `${me.profile?.username ?? "Me"} and ${m.username}`, songs: m.mix };
  root.replaceChildren(...[backButton(back), title,
    el("div", { className: "artisthead matchhead" }, el("strong", {}, `${m.score}%`), el("div", {}, el("b", {}, words), el("span", { className: "meter" }, bar), el("p", { className: "soft" }, `${count(m.shared)} in common. A rough measure, from the artists, songs and styles in your libraries and playlists.`))),
    m.artists.length > 0 && el("section", { className: "part" }, el("h3", {}, "Artists you both have"), el("p", {}, m.artists.join(", "))),
    m.mix.length > 0 && el("section", { className: "part" }, el("div", { className: "parthead" }, el("h3", {}, "A playlist for you both"), el("div", { className: "playbuttons" }, [...playButtons(m.mix).children], button("Save to my playlists", (e) => {
      if (!store.makePlaylist(list.name, m.mix)) return toast("This browser is out of space for playlists.");
      e.currentTarget.disabled = true; toast(`"${list.name}" is now in your playlists.`);
    }, "outline"), button("Make it together", async () => { try { const { id } = await groups.make(list.name, m.mix.map(store.keep)); await groups.person(id, m.username, true); location.hash = `#group-${id}`; } catch (e) { toast(said(e)); } }, "outline"))), trackList(m.mix, { openSong })),
    m.songs.length > 0 && el("section", { className: "part" }, el("h3", {}, "Songs you both have"), el("ul", { className: "rows wide" }, m.songs.map((s) => songRow(s, openSong))))].filter(Boolean));
}

// ---- someone's page ----
export async function showPerson(root, id, { back, openSong, openPerson, openChat }) {
  const [name, key] = id.split(/-(.*)/), turn = (root.turn = Symbol()), again = () => showPerson(root, id, { back, openSong, openPerson, openChat });
  if (closed()) return root.replaceChildren(backButton(back), closed());
  root.replaceChildren(backButton(back), el("p", { className: "soft" }, "Loading…"));
  let p;
  try { p = await (key ? people.playlist(name, key) : people.person(name)); } catch (e) {
    if (root.turn === turn) root.replaceChildren(backButton(back), ["nobody", "gone"].includes(e.code) ? el("p", { className: "panel" }, e.message) : failed(e, again));
    return;
  }
  if (root.turn !== turn) return;
  arrive();
  if (key) return root.replaceChildren(backButton(back), ...listPage(p, { by: p.username, from: `person ${name.toLowerCase()} ${key}`, openSong }));
  const songs = [...(p.songs ?? [])], rows = el("div");
  const draw = (next) => rows.replaceChildren(el("ol", { className: "rows wide" }, songs.map((s) => songRow(s, openSong))),
    next != null ? el("button", { type: "button", className: "outline", on: { click: async (e) => { e.target.disabled = true; try { const more = await people.person(name, next); songs.push(...more.songs); draw(more.next); } catch (err) { e.target.disabled = false; toast(said(err)); } } } }, "Show more") : "");
  const bond = el("p", { className: "soft" }), match = el("a", { href: `#match-${p.username}`, className: "outline" }, "Music match"), write = el("button", { type: "button", className: "solid", on: { click: () => openChat(p.username) } }, icon("chat"), "Message");
  const tied = () => { bond.textContent = tie(p); write.hidden = p.you || !p.follows; match.hidden = !p.songs || tie(p) !== "Friends"; follow.hidden = p.you || p.follows_you || p.friend === "asks"; }; // for someone who follows you, Add friend does the same
  const redo = () => { tied(); pals.redraw(); follow.redraw(); }, pals = friendButtons(p, redo), follow = followButton(p, redo);
  tied();
  const page = [backButton(back), el("div", { className: "artisthead personhead" }, avatar(p, "huge"), el("div", {}, el("h2", { tabIndex: -1 }, `@${p.username}`),
    el("p", { className: "soft" }, p.songs ? `${count(p.total)} and ${p.playlists.length} ${p.playlists.length === 1 ? "playlist" : "playlists"}` : "Private profile"), bond)),
    el("div", { className: "playbuttons personbuttons" }, !p.you && write, !p.you && pals, follow, match, button("Copy link to this profile", () => copy(`${location.origin}/#person-${p.username}`), "outline"),
      p.you ? el("a", { href: "#settings", className: "outline" }, "Change my profile") : button("Block or report", () => keepAway(p, back), "quiet")),
    p.you && el("p", { className: "soft" }, p.private ? "Your profile is private, so others see only your username and picture." : "This is what others see.")];
  if (!p.songs) page.push(el("p", { className: "panel" }, `@${p.username} keeps their library and playlists private.`));
  else {
    draw(p.next);
    page.push(el("section", { className: "part" }, el("h3", {}, "Playlists"), p.playlists.length ? el("ul", { className: "covers" }, p.playlists.map((l) => card(l, () => openPerson(`${p.username}-${l.key}`), () => people.playlist(name, l.key)))) : el("p", { className: "soft" }, "No playlists yet.")),
      el("section", { className: "part" }, el("h3", {}, "Library"), songs.length ? playButtons(songs) : el("p", { className: "soft" }, "No songs yet."), rows));
  }
  root.replaceChildren(...page.filter(Boolean));
}
export async function copy(text) { try { await navigator.clipboard.writeText(text); toast("Link copied. It works for people who are signed in."); } catch { toast(text); } }
export function keepAway(p, back) {
  const run = (job, words, then) => async () => { try { await job(); $("sheet").close(); toast(words); then?.(); } catch (e) { toast(said(e)); } };
  const why = el("input", { type: "text", id: "why", maxLength: 300, placeholder: "What's wrong? (optional)", "aria-label": "What's wrong?" });
  sheet(`@${p.username}`, el("p", { className: "soft" }, "If you block someone, you can't see each other or share anything. They aren't told."),
    item("close", "Block", run(() => people.block(p.username, true), `@${p.username} is blocked. You can undo it in Settings.`, () => { box = null; back(); })),
    el("h3", {}, "Report"), el("p", { className: "soft" }, "For a username, picture or name that shouldn't be here. It goes to the person who runs Listen."),
    el("form", { className: "bar", on: { submit: (e) => { e.preventDefault(); run(() => people.report(p.username, why.value.trim()), "Thank you. Your report was sent.")(); } } }, why, el("button", { className: "outline" }, "Send report")));
}

// ---- a playlist that belongs to someone else ----
export function card(list, open, load, more = []) {
  const play = async () => { try { const { songs } = await load(); songs.length ? playSongs(songs) : toast("This playlist is empty."); } catch (e) { toast(said(e)); } };
  return el("li", {}, list.count ? playArt({ title: list.name }, { label: list.name, cover: covers(list), click: play }) : covers(list),
    el("button", { type: "button", className: "open", on: { click: open } }, el("b", {}, list.name, list.new && el("i", { className: "new" }, "New")), el("span", { className: "soft" }, [list.from && `from @${list.from}`, count(list.count)].filter(Boolean).join(", "))), ...more);
}
function listPage(p, { by, from, openSong, shared }) {
  const spot = el("span");
  const draw = () => {
    const mine = store.playlists().find((x) => x.from === from);
    spot.replaceChildren(mine ? el("a", { href: `#playlist-${mine.id}`, className: "outline" }, "Open my copy") : el("button", { type: "button", className: "outline", on: { click: () => {
      if (!store.makePlaylist(p.name, p.songs, from)) return toast("This browser is out of space for playlists.");
      toast(`"${p.name}" is now in your playlists.`);
      draw();
    } } }, icon("plus"), "Save to my playlists"));
  };
  draw();
  return [el("div", { className: "playlisthead" }, p.songs.length ? playArt({ title: p.name }, { label: p.name, cover: covers(p), click: () => playSongs(p.songs) }) : covers(p), el("div", { className: "about" },
    el("h2", { tabIndex: -1 }, p.name), p.note && el("p", {}, p.note), el("p", { className: "soft" }, shared ? "Shared by " : "Playlist by ", el("a", { href: `#person-${by}` }, `@${by}`), `, ${[count(p.songs.length), length(p.songs)].filter(Boolean).join(", ")}`),
    el("div", { className: "playbuttons" }, p.songs.length > 0 && [...playButtons(p.songs).children, spot], shared))),
  p.songs.length ? trackList(p.songs, { openSong }) : el("p", { className: "panel" }, "This playlist is empty.")];
}

// ---- shared with you: under Playlists in the Library ----
let box = null, asked = 0, asking = null; // what was shared, kept for a minute
async function inbox() {
  if (box && !me.unseen && Date.now() - asked < 60000) return box;
  return (asking ??= people.shares().then((got) => {
    box = got; asked = Date.now();
    if (got.list.some((s) => s.new)) people.sharesSeen().then(() => { me.unseen = 0; tell(); }, () => {});
    return box;
  }).finally(() => { asking = null; }));
}
const drop = async (id) => { try { await people.unshare(id); } catch (e) { toast(said(e)); return false; } if (box) box.list = box.list.filter((s) => s.id !== id); toast("Removed."); return true; };
export function sharedSection({ openSong, openShared }) {
  const body = el("div"), root = el("section", { className: "part shared" }, el("h3", {}, "Shared with you"), body);
  const draw = () => {
    const lists = box.list.filter((s) => s.kind === "playlist"), songs = box.list.filter((s) => s.kind === "song");
    const remove = (s) => el("button", { type: "button", className: "round", "aria-label": `Remove ${s.name ?? s.song.title} from Shared`, on: { click: async () => { if (await drop(s.id)) draw(); } } }, icon("close"));
    body.replaceChildren(...[!me.profile && el("p", {}, "People can share with you once you ", el("a", { href: "#settings" }, "pick a username"), "."),
      me.profile && !box.list.length && el("p", { className: "soft" }, `Nothing yet. Tell friends your username, @${me.profile.username}, and what they share shows up here.`),
      lists.length > 0 && el("ul", { className: "covers" }, lists.map((s) => card(s, () => openShared(s.id), () => people.share(s.id), [remove(s)]))),
      songs.length > 0 && el("ul", { className: "rows wide" }, songs.map((s) => { const row = songRow(s.song, openSong, { note: `from @${s.from}`, extra: el("div", { className: "moves" }, songButtons(s.song), remove(s)) }); if (s.new) row.querySelector("b").append(el("i", { className: "new" }, "New")); return row; }))].filter(Boolean));
  };
  if (!me.id) body.replaceChildren(el("p", { className: "soft" }, !me.known ? "One moment…" : "Sign in to share songs and playlists with other people. ", me.known && el("a", { href: "#settings" }, "Go to Settings")));
  else if (box && !me.unseen) { draw(); inbox().then(() => body.isConnected && draw(), () => {}); }
  else { body.replaceChildren(el("p", { className: "soft" }, "Loading…")); inbox().then(draw, (e) => body.replaceChildren(failed(e, () => root.replaceWith(sharedSection({ openSong, openShared }))))); }
  return root;
}
export async function showShared(root, id, { back, openSong }) {
  const turn = (root.turn = Symbol());
  if (closed()) return root.replaceChildren(backButton(back), closed());
  root.replaceChildren(backButton(back), el("p", { className: "soft" }, "Loading…"));
  try {
    const p = await people.share(id);
    if (root.turn !== turn) return;
    arrive();
    root.replaceChildren(backButton(back), ...listPage({ ...p, songs: p.songs ?? [p.song], name: p.name ?? p.song.title }, { by: p.from, from: `shared ${id}`, openSong, shared: button("Remove from Shared", async () => { if (await drop(Number(id))) back(); }, "quiet") }));
  } catch (e) { if (root.turn === turn) root.replaceChildren(backButton(back), e.code === "gone" ? el("p", { className: "panel" }, e.message) : failed(e, () => showShared(root, id, { back, openSong }))); }
}

// ---- sharing something ----
/** `what`: { name, note, songs }, a playlist, or { song }. `link` shares it outside the app instead. */
export function shareSheet(what, link) {
  const name = what.name ?? what.song.title, songs = what.song ? [what.song] : what.songs;
  const other = link && el("div", {}, el("h3", {}, "Outside Listen"), item("share", "Share a link to the song", () => { $("sheet").close(); link(); }));
  if (!me.id) return sheet(`Share "${name}"`, el("p", {}, "Sign in to share this with other people on Listen."), toSettings("Go to Settings"), other);
  if (!me.profile) return sheet(`Share "${name}"`, el("p", {}, "Pick a username first, so people know who it's from."), toSettings("Pick a username"), other);
  if (!songs.length || songs.length > 1000) return toast(songs.length ? "A playlist can be shared with up to 1,000 songs." : "Add some songs to this playlist first.");
  const together = !what.song && item("people", "Make it together with friends", async () => { try { const { id } = await groups.make(name.slice(0, 80), songs.map(store.keep)); $("sheet").close(); location.hash = `#group-${id}`; } catch (e) { toast(said(e)); } });
  const picker = peoplePicker("Send", async (p) => {
    await people.give({ to: p.username, kind: what.song ? "song" : "playlist", name, note: what.note ?? "", songs: songs.map(store.keep) });
    toast(`Shared with @${p.username}.`);
  }, "Sent");
  sheet(`Share "${name}"`, el("p", { className: "soft" }, what.song ? "It shows up under Library, Playlists, Shared with you." : `They get a copy with ${count(songs.length)}, as it is now.`), picker, together && el("div", {}, el("h3", {}, "Or one list for all of you"), el("p", { className: "soft" }, "This starts a new playlist with these songs, where you and your friends all add more."), together), other);
}
/** A box to find people in, with a button for each. `send` may throw. */
export function peoplePicker(verb, send, done, friendsOnly = false) {
  const list = el("ul", { className: "peoplelist", "aria-live": "polite" }), sent = new Set(), note = el("p", { role: "alert", hidden: true });
  const press = (p) => async (e) => {
    const b = e.currentTarget;
    b.disabled = true; note.hidden = true;
    try { await send(p); sent.add(p.username); store.metPerson(p.username); b.textContent = done; } catch (err) { b.disabled = false; note.textContent = said(err); note.hidden = false; }
  };
  const show = (found, none) => list.replaceChildren(...(found.length ? found.map((p) => personRow(p, el("button", { type: "button", className: "solid", "aria-label": `${verb} ${verb === "Send" ? "to " : ""}${p.username}`, disabled: sent.has(p.username), on: { click: press(p) } }, sent.has(p.username) ? done : verb))) : [el("li", { className: "soft" }, none)]));
  let timer, turn = 0;
  const look = async () => {
    const q = input.value.trim(), mine = ++turn;
    note.hidden = true;
    if (!q) { // without words: who they shared with before, then the people they follow
      const known = new Map(store.metPeople().map((username) => [username, { username }]));
      if (friendsOnly) known.clear();
      if (known.size) show([...known.values()]);
      try { for (const p of (await people.friends()).people) if (p.follows && (p.follows_you || !friendsOnly)) known.set(p.username, p); } catch { /* a name can still be typed */ }
      if (mine !== turn) return;
      if (known.size) return show([...known.values()].slice(0, 30));
    }
    try { const { people: found } = await people.find(q); if (mine === turn) show(friendsOnly ? found.filter((p) => p.follows && p.follows_you) : found, friendsOnly ? "No friend found. Add them as a friend first." : q ? "Nobody has a username that starts with that." : "Type the username of the person."); } catch (e) { if (mine === turn) show([], said(e)); }
  };
  const input = el("input", { type: "search", id: "share-to", placeholder: "Username", "aria-label": "Username of the person", maxLength: 21, autocomplete: "off", autocapitalize: "none", spellcheck: false, on: { input: () => { clearTimeout(timer); timer = setTimeout(look, 250); }, keydown: (e) => { if (e.key === "Enter") { e.preventDefault(); clearTimeout(timer); look(); } } } });
  look();
  return el("div", { className: "picker" }, input, note, list);
}
