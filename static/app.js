import { record, MicError } from "./recorder.js";
import { mountLogo, playLogo, feedLogo } from "./logo.js";
import { drawSphere } from "./sphere.js";
import { $, el, arrive, button, icon, shelf, songRow, tapPlays, toast } from "./ui.js";
import * as store from "./store.js";
import { loadConfig, albumPage, identify, passcode, topSongs } from "./api.js";
import { showSong, stopPreview, key } from "./song.js";
import { showLibrary, showCharts, showSearch, aimAtPeople, aimAtFiles, showSettings, chartCountry } from "./views.js";
import { showMix } from "./mixes.js";
import { showChat } from "./chat.js";
import { showBring } from "./bring.js";
import { watch } from "./fillin.js";
import { startAccount, lookAgain } from "./account.js";
import { me } from "./sync.js";
import { startSuggestions } from "./suggestions.js";
import { startUpdates } from "./update.js";
import { drawAdd, micSteps } from "./install.js";
import { showLyrics } from "./lyrics.js";
import { showDiscover } from "./discover.js";
import { mountPlayer, setFinder, pause, toggle, playSongs, isCurrent, queueSong } from "./player.js";
import { showPlaylist, songMenu, addToPlaylist } from "./playlists.js";
import { showPerson, showShared, showTaste } from "./people.js";
import { showSplit } from "./stems.js";
import { ownFiles } from "./files.js";
import { showPodcasts, showPodcast } from "./podcasts.js";
import { showMessages } from "./messages.js";
import { showGroup } from "./groups.js";
import { showTogether, openTogether } from "./together.js";
import { showArtist, showAlbum } from "./catalog.js";

const TEXT = {
  listen: { label: "Tap to listen", hint: "Play the song near your device, then press the button.", busy: "Finding the song…" },
  hum: { label: "Tap to hum", hint: "Hum, sing or whistle the main tune for about 13 seconds.", busy: "Comparing tunes…" },
};
const TIPS = {
  listen: "Move closer to the speaker or turn the music up, then try again.",
  hum: "Hum the most recognisable part, steadily, for 10 to 15 seconds. A quiet room helps.",
};

let config = { name: "", modes: { listen: { ready: true, seconds: 10 }, hum: { ready: true, seconds: 13 } } };
let mode = "listen", state = "idle", abort = null;
let unsent = null; // a clip that couldn't be sent, kept in memory only
const levels = new Array(17).fill(0);

// ---- moving between screens ----

const VIEWS = { listen: "Listen", discover: "Discover", library: "Library", charts: "Charts", search: "Search", chat: "Chat", settings: "Settings" };
$("nav").append(...Object.entries(VIEWS).map(([id, name]) => el("a", { href: `#${id}` }, icon(id), name)));

// Screens opened from others: #song, #artist-123, #album-456.
const links = {
  openSong: (song) => visit("#song", { song }),
  openArtist: (who) => visit(who.id ? `#artist-${who.id}` : "#artist", { artist: who }),
  openAlbum: ({ id }) => visit(`#album-${id}`, {}),
  openPlaylist: (id) => visit(`#playlist-${id}`, {}),
  openPerson: (id) => visit(`#person-${id}`, {}),
  openShared: (id) => visit(`#shared-${id}`, {}),
  findPeople: () => { aimAtPeople(); visit("#search", {}); },
  openChat: (name) => visit(`#message-${name}`, {}),
  openGroup: (id) => visit(`#group-${id}`, {}),
  openImport: () => visit("#import", {}),
  openMix: (mix) => (mix.songs ? visit("#mix", { mix }) : visit(`#mix-${mix.key}`, {})), // ones made for you travel with the page
  back: () => history.back(),
};
const { openSong } = links;

function visit(hash, data) {
  history.replaceState({ ...history.state, y: scrollY }, ""); // so Back returns to the same place
  history.pushState({ ...data, inside: true }, "", hash);
  go();
}

function go() {
  const here = history.state ?? {}, [, name, id] = location.hash.match(/^#([a-z]+)(?:-([\w-]+))?$/) ?? [];
  const who = id ? { id } : here.artist;
  const view = name in VIEWS || (name === "song" && here.song) || (name === "artist" && who) || ((name === "album" || name === "playlist" || name === "person" || name === "shared" || name === "group" || name === "match" || name === "message" || name === "podcast" || name === "split") && id) || name === "podcasts" || name === "lyrics" || name === "import" || name === "together" || (name === "mix" && (id || here.mix)) ? name : "listen";
  stopPreview();
  if ($("sheet").open) $("sheet").close();
  arrive();
  document.body.dataset.view = view;
  for (const part of [...Object.keys(VIEWS), "song", "artist", "album", "playlist", "mix", "person", "shared", "together", "group", "match", "message", "podcasts", "podcast", "split", "lyrics", "import"]) $(`view-${part}`).hidden = part !== view;
  for (const a of $("nav").children) a.hash === `#${view}` ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  const root = $(`view-${view}`), back = here.inside ? links.back : () => { location.hash = "#listen"; };
  if (view === "listen") { drawAdd(); showLatest(); showPopular(); draw(); }
  if (view === "discover") showDiscover(root, links, chartCountry());
  if (view === "library") showLibrary(root, links);
  if (view === "charts") showCharts(root, openSong);
  if (view === "search") showSearch(root, links, here.q);
  if (view === "chat") showChat(root, links, chartCountry());
  if (view === "settings") showSettings(root);
  if (view === "lyrics") showLyrics(root, { back });
  if (view === "import") showBring(root, { ...links, back: here.inside ? links.back : () => { location.hash = "#library"; } });
  dispatchEvent(new Event("viewchange"));
  if (view === "artist") showArtist(root, who, { ...links, back });
  if (view === "album") showAlbum(root, id, { ...links, back });
  if (view === "playlist") showPlaylist(root, id, { ...links, back: here.inside ? links.back : () => { location.hash = "#library"; } });
  if (view === "mix") showMix(root, id, id ? null : here.mix, chartCountry(), { ...links, back: here.inside ? links.back : () => { location.hash = "#discover"; } });
  if (view === "person") showPerson(root, id, { ...links, back: here.inside ? links.back : () => { location.hash = "#search"; } });
  if (view === "shared") showShared(root, id, { ...links, back: here.inside ? links.back : () => { location.hash = "#library"; } });
  if (view === "match") showTaste(root, id, { ...links, back: here.inside ? links.back : () => { location.hash = "#chat"; } });
  if (view === "split") showSplit(root, id, { files: ownFiles, back: () => { aimAtFiles(); here.inside ? history.back() : (location.hash = "#library"); } });
  if (view === "podcasts") showPodcasts(root, chartCountry(), { back: here.inside ? links.back : () => { location.hash = "#discover"; } });
  if (view === "podcast") showPodcast(root, id, { back: () => (here.inside ? history.back() : (location.hash = "#podcasts")) });
  if (view === "message") showMessages(root, id, { ...links, back: here.inside ? links.back : () => { location.hash = "#chat"; } });
  if (view === "group") showGroup(root, id, { ...links, back: here.inside ? links.back : () => { location.hash = "#library"; } });
  if (view === "together") showTogether(root, id, { back });
  if (view === "song") { root.dataset.song = key(here.song); showSong(root, here.song, { ...links, open: openSong, back }); }
  scrollTo(0, 0);
  if (here.y) returnTo(here.y, performance.now() + 2500);
}
// Lists load a moment later, so wait until the page is tall enough.
function returnTo(y, until) {
  const at = location.href;
  const step = () => {
    if (location.href !== at || scrollY > 0) return;
    if (document.documentElement.scrollHeight - innerHeight >= y) scrollTo(0, y);
    else if (performance.now() < until) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
history.scrollRestoration = "manual";
addEventListener("scroll", () => document.body.classList.toggle("scrolled", scrollY > 8), { passive: true });
addEventListener("popstate", go);

function showLatest() {
  const list = store.all().filter((e) => e.mode !== "imported").slice(0, 12).map((e) => e.song);
  $("latest").replaceChildren(list.length ? shelf("Latest finds", list, openSong) : "");
}
async function showPopular() {
  try {
    const { songs } = await topSongs(chartCountry());
    if (songs.length) arrive();
    if (songs.length) $("popular").replaceChildren(el("div", { className: "row" }, el("h2", {}, "Popular now"), el("a", { href: "#charts", className: "quiet" }, "See the chart")),
      el("ol", { className: "rows" }, songs.slice(0, 8).map((s, i) => songRow(s, openSong, { rank: i + 1 }))));
  } catch { /* the listen screen works without it */ }
}

function drawThemeButton() {
  const dark = document.documentElement.dataset.theme === "dark";
  $("theme").replaceChildren(icon(dark ? "sun" : "moon"), el("span", {}, dark ? "Light" : "Dark"));
  $("theme").setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
}
$("theme").addEventListener("click", () => {
  store.set("theme", document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  self.applyTheme();
  if (document.body.dataset.view === "settings") showSettings($("view-settings"));
});
addEventListener("themechange", drawThemeButton);
drawThemeButton();

// ---- the player and song menus ----
mountPlayer();
addEventListener("songmenu", (e) => songMenu([e.detail], { openSong }));
addEventListener("queuesong", (e) => queueSong(e.detail, false));
// Where a press should play: the whole row does what its cover does.
document.addEventListener("click", (e) => {
  const name = tapPlays() && e.target.closest?.("li > .open"), cover = name && !name.disabled && name.parentNode.querySelector(":scope > .play");
  if (!cover?.song) return; // albums, artists and playlists still open
  e.preventDefault(); e.stopPropagation();
  cover.click();
}, true);
addEventListener("addsong", (e) => addToPlaylist([e.detail]));
addEventListener("playerlike", () => { // the page behind shows the same heart
  const { view } = document.body.dataset;
  if (view === "library") showLibrary($("view-library"), links); else if (view === "song") $("view-song").redraw?.();
});
addEventListener("opensong", (e) => { document.body.classList.remove("player-open"); if (e.detail.file) { aimAtFiles(); visit("#library", {}); } else if (e.detail.episode) visit(`#podcast-${e.detail.show}`, {}); else openSong(e.detail); });
addEventListener("openlyrics", () => {
  document.body.classList.remove("player-open");
  if (document.body.dataset.view === "lyrics") (history.state?.inside ? links.back : () => { location.hash = "#listen"; })(); else visit("#lyrics", {});
});
addEventListener("opentogether", () => { document.body.classList.remove("player-open"); if (document.body.dataset.view !== "together") visit("#together", {}); });
addEventListener("playerstart", stopPreview); // one sound at a time
addEventListener("previewstart", pause);
const redraw = () => { if (document.body.dataset.view === "playlist") $("view-playlist").redraw?.(); };

// Covers: press one to play it, press it again to pause. The one playing is marked everywhere.
addEventListener("playfrom", ({ detail: { song, list } }) => (isCurrent(song) ? toggle() : playSongs(list, list.indexOf(song))));
addEventListener("playalbum", async ({ detail: album }) => {
  toast(`Opening "${album.title}"…`);
  try {
    const { songs } = await albumPage(album.id);
    if (!songs.length) return toast("Apple doesn't list the songs on this album.");
    $("toast").hidden = true;
    playSongs(songs.map((s) => ({ ...s, art_url: s.art_url ?? album.art_url })));
  } catch { toast("Couldn't open this album. Try again in a minute."); }
});
function mark() {
  const sounding = document.body.dataset.sound === "on";
  for (const b of document.querySelectorAll(".play")) {
    if (!b.song) continue;
    watch(b);
    const on = isCurrent(b.song);
    b.classList.toggle("on", on);
    b.closest("li")?.classList.toggle("playing", on);
    b.setAttribute("aria-label", `${on && sounding ? "Pause" : "Play"} ${b.label}`);
  }
}
let marking = 0;
const markSoon = () => { cancelAnimationFrame(marking); marking = requestAnimationFrame(mark); };
new MutationObserver(markSoon).observe(document.querySelector("main"), { childList: true, subtree: true });
addEventListener("soundchange", markSoon);
addEventListener("playlistschange", () => { redraw(); if (document.body.dataset.view === "library") showLibrary($("view-library"), links); });
$("sheet").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

// ---- finding a song ----

function setState(next) {
  state = document.body.dataset.state = next;
  const t = TEXT[mode], ready = config.modes[mode].ready;
  $("label").textContent = { idle: t.label, opening: "Starting…", recording: String(config.modes[mode].seconds), sending: t.busy }[next];
  $("hint").textContent =
    !ready ? (mode === "hum" ? "Humming is switched off on the server." : "No song service is set up on the server.")
    : next === "recording" ? "Listening. Press again to cancel."
    : next === "sending" ? "The microphone is off." : t.hint;
  $("listen-button").disabled = !ready || next === "sending";
  document.querySelectorAll("[name=mode]").forEach((r) => (r.disabled = next !== "idle"));
  if (next !== "recording") { levels.fill(0); feedLogo(null); }
  draw();
}

async function start() {
  if (abort) return abort.abort();
  if (config.locked && !passcode.get()) return askPasscode();
  abort = new AbortController();
  unsent = null;
  stopPreview();
  pause(); // so the microphone hears the room, not this app
  $("result").hidden = true;
  let tries = mode === "listen" && store.settings.keepTrying ? 3 : 1;
  try {
    while (tries--) {
      setState("opening");
      const clip = await record({
        seconds: config.modes[mode].seconds,
        signal: abort.signal,
        onStart: () => setState("recording"),
        onLevel: (rms, left) => {
          levels.push(Math.min(1, Math.max(0, (20 * Math.log10((rms || 0) + 1e-6) + 60) / 48)));
          levels.shift();
          $("label").textContent = String(Math.max(1, Math.ceil(left)));
          if (still.matches) draw();
          feedLogo(levels);
        },
      });
      if (!clip) return;
      if (await send(clip, tries > 0) !== "again") return;
    }
  } catch (err) {
    if (err.code === "denied") show(el("h2", {}, "The microphone is blocked"), el("p", {}, "Listen can't hear anything until your device allows it."),
      el("ol", { className: "steps" }, micSteps().map((words) => el("li", {}, el("span", {}, words)))), button("Try again", start));
    else showProblem(err instanceof MicError ? err.message : "Something went wrong. Reload the page and try again.");
  } finally {
    abort = null;
    setState("idle");
  }
}

async function send(clip, mayRetry) {
  setState("sending");
  let body;
  try { body = await identify(clip, mode); } catch {
    unsent = clip;
    return showProblem("Couldn't reach the server. Your clip is still here, so you can send it again once you're online.");
  }
  if (body.error?.code === "passcode") { passcode.set(""); return askPasscode(body.error.message); }
  if (body.error) { if (body.error.code === "service_down") unsent = clip; return showProblem(body.error.message); }
  if (body.status === "match") return showMatch(body);
  if (body.reason === "unknown" && mayRetry) return "again";
  showNothing(body.reason);
}
async function sendAgain() {
  const clip = unsent;
  if (!clip || abort) return;
  unsent = null;
  abort = new AbortController();
  $("result").hidden = true;
  try { await send(clip, false); } finally { abort = null; setState("idle"); }
}

// The ball turns slowly at rest and follows the sound while recording.
let moved = 0, last = 0;
const still = matchMedia("(prefers-reduced-motion: reduce)");
const draw = (ease = 1) => drawSphere($("level"), { mode, state, levels, time: moved, ease });
function animate(now) {
  requestAnimationFrame(animate);
  if (still.matches || document.hidden || document.body.dataset.view !== "listen" || now - last < (state === "idle" ? 32 : 15)) return;
  moved += Math.min(now - last, 100) / 1000;
  last = now;
  draw(0.3);
}
requestAnimationFrame(animate);
addEventListener("resize", () => draw());
addEventListener("themechange", () => draw());

// ---- results ----

function show(...kids) {
  if (document.body.dataset.view !== "listen") { history.pushState(null, "", "#listen"); go(); }
  $("result").replaceChildren(...kids);
  $("result").hidden = false;
  $("result").focus({ preventScroll: true });
  $("result").scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

function found(song, from) {
  if (!store.add(song, from)) toast("This browser won't save the song. Private browsing may be on.");
  openSong(song);
}

function showMatch({ candidates, mode: from }) {
  if (store.settings.vibrate) navigator.vibrate?.(60);
  setTimeout(playLogo, 50); // after the button is back at rest
  if (from === "listen") found(candidates[0], from); else showGuesses(candidates);
}

function showGuesses(songs) {
  const rows = songs.map((song) => {
    const fill = el("i");
    fill.style.width = `${song.score ?? 0}%`;
    return el("li", {}, el("button", { type: "button", on: { click: () => found(song, "hum") } },
      el("b", {}, song.title), el("span", { className: "score" }, song.score == null ? "" : `${song.score}%`),
      el("span", { className: "soft" }, [song.artist, song.year].filter(Boolean).join(", ")), el("span", { className: "meter" }, fill)));
  });
  const unsure = songs[0].score != null && songs[0].score < 30;
  show(el("h2", {}, unsure ? "Not sure about this one" : songs.length > 1 ? "Which one is it?" : "Is it this one?"),
    el("p", { className: "soft" }, unsure ? `These are long shots. ${TIPS.hum} The chorus often works best.` : "These are guesses from your tune, best first. Pick one to open it."),
    el("ol", { className: "guess" }, rows), unsure && button("Try again", start));
}

function showNothing(reason) {
  const silent = reason === "silent";
  show(el("h2", {}, silent ? "No sound came through" : "No match"),
    el("p", {}, silent ? "Check that the right microphone is selected and isn't muted, then try again." : TIPS[mode]), button("Try again", start));
}
function showProblem(message) {
  show(el("h2", {}, "That didn't work"), el("p", {}, message), unsent ? button("Send again", sendAgain) : button("Try again", start));
}

function askPasscode(problem) {
  const input = el("input", { id: "passcode", type: "password", autocomplete: "current-password", required: true });
  show(el("form", { on: { submit: (e) => {
    e.preventDefault();
    passcode.set(input.value.trim());
    show(el("h2", {}, "Passcode saved"), el("p", {}, "Press the big button when the music is playing."));
  } } },
    el("h2", {}, "Enter the passcode"),
    el("p", {}, problem ?? "This keeps strangers from using up the song lookups. You only type it once on this device."),
    el("label", { htmlFor: "passcode" }, "Passcode"), input, el("button", { className: "solid" }, "Save")));
  input.focus();
}

// ---- start up ----

$("listen-button").addEventListener("click", start);
document.querySelectorAll("[name=mode]").forEach((r) => r.addEventListener("change", () => {
  mode = document.body.dataset.mode = r.value;
  $("result").hidden = true;
  setState("idle");
}));
addEventListener("keydown", (e) => {
  if (e.code === "Space" && !e.repeat && e.target === document.body && document.body.dataset.view === "listen") { e.preventDefault(); $("listen-button").click(); }
});
document.querySelector("[name=mode][value=listen]").checked = true;
setState("idle");
// Back from Google. Usually the page loads again, but a home screen app can keep its page and only get the new address.
const fromGoogle = () => { const came = location.hash.match(/^#settings-(signedin|notsignedin)$/)?.[1]; if (came) history.replaceState(null, "", "#settings"); return came; };
const came = fromGoogle();
addEventListener("hashchange", () => { const now = fromGoogle(); if (now) lookAgain(now); });
let whose = ""; // pages that depend on who is signed in
addEventListener("accountchange", () => {
  const { view } = document.body.dataset, now = `${me.id} ${me.known} ${me.profile?.username}`;
  if (now === whose) return;
  whose = now;
  if (view === "person" || view === "shared" || view === "together" || view === "group" || view === "match" || view === "message") go();
  if (view === "discover") $("friendsongs")?.fill();
  openTogether();
  if (view === "chat" && !document.querySelector("#chat-words")?.value) showChat($("view-chat"), links, chartCountry());
  if (view === "search" && document.querySelector("[name=kind]:checked")?.value === "people") showSearch($("view-search"), links);
  if (view === "library" && !document.querySelector("#view-library input:focus")) showLibrary($("view-library"), links);
});
addEventListener("syncedin", () => { // new things from another device: show them, unless someone is busy on the page
  const { view } = document.body.dataset;
  if (view === "listen") showLatest();
  if (view === "library" && !document.querySelector("#view-library input:focus")) showLibrary($("view-library"), links);
});
go();
try {
  config = await loadConfig();
  document.title = config.name;
  setFinder(config.youtube);
  startUpdates(config.version);
  startSuggestions(config.suggestions);
  startAccount(config.accounts ? config.signin ?? ["google"] : [], came).then(() => { if (document.body.dataset.view === "settings" && !$("account")) showSettings($("view-settings")); });
  if (document.body.dataset.view === "settings") showSettings($("view-settings"));
  mountLogo($("name"), config.name);
  if (state === "idle") setState("idle");
} catch {
  mountLogo($("name"), "Listen");
  showProblem("Couldn't reach the server. Check your connection, then reload the page.");
}
