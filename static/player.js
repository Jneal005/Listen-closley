// Plays a list of songs, one after another. Three ways to play, each on its own:
//   preview: Apple's 30 second previews
//   youtube: full songs in YouTube's own player, which must stay visible
//   apple:   Apple Music's own player; full songs for subscribers who sign in there
import { $, el, icon, art, playArt, button, toast } from "./ui.js";
import * as store from "./store.js";
import { thumbs } from "./ratings.js";
import { videoIn } from "./links.js";
import { instrumentalButton } from "./instrumental.js";
import { blobOf } from "./files.js";
import { instrumentals, lyricVideos, songDetails, youtubeVideos } from "./api.js";

const WAYS = { preview: "Previews", youtube: "YouTube", apple: "Apple Music" };
const NOTES = {
  preview: "30 seconds of each song, provided courtesy of iTunes. Keeps playing when you leave Listen.",
  youtube: "Full songs, free. YouTube may show ads. On a phone it pauses when you leave Listen, and goes on when you come back. YouTube's own app can float music over other apps if you have YouTube Premium.",
  apple: "Full songs if you sign in to Apple Music in the player and have a subscription, otherwise 30 seconds. Press Next for the next song, because autoplay can't reach this player.",
};
const audio = new Audio();
const clip = el("video", { controls: true, playsInline: true, "aria-label": "Your video" }); // a person's own video files
let fileUrl = null;
let soundOnly = false; // play the person's videos as sound, which a phone lets carry on in the background
let queue = [], at = -1, turn = null, playing = false, repeat = false, misses = 0;
let finder = false; // can the server look up YouTube videos?
let face = null; // the cover and name in the player, kept while the song stays the same
let video = null; // YouTube's player, once it's on the page

let party = null; // the session this device is in, from together.js. It's told what people do here, and steers with the functions marked below.

// Apple's player can't be steered from here, so a session doesn't use it.
const way = () => (store.settings.playWith in WAYS && !(party && store.settings.playWith === "apple") ? store.settings.playWith : finder ? "youtube" : "preview");
export const current = () => (at >= 0 ? queue[at] : null);
export const isCurrent = (song) => current()?.title === song.title && current()?.artist === song.artist && current()?.file === song.file && current()?.episode === song.episode;
export function setFinder(on) { finder = on; }
export const isPlaying = () => playing;
export const canFind = () => finder;

/** Switches the song that's playing to its lyric video on YouTube, or back. */
export async function lyricVideo() {
  const song = current(), mine = turn;
  if (song.lyrics) { song.lyrics = null; return play(at); }
  const about = { title: `${song.title} lyric video`, artist: song.artist }; // remembered like any other video
  let ids = store.videosFor(about);
  try {
    if (!ids.length) { toast(`Looking for a lyric video of "${song.title}"…`); ({ ids } = await lyricVideos(song)); }
  } catch (e) { return toast(e.name === "TimeoutError" || e instanceof TypeError ? "Couldn't reach the server. Check your connection." : e.message); }
  if (ids.length) store.saveVideos(about, ids);
  if (turn !== mine || current() !== song) return; // another song is on by now
  if (!ids.length) return toast(`No lyric video of "${song.title}" was found.`);
  song.lyrics = ids;
  document.body.classList.add("player-open"); // on phones, so the words are in view
  play(at);
}

// ---- the list ----
const copy = (songs) => songs.map((s) => ({ ...s }));
const mix = (list) => { for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; } return list; };

const own = (song) => !!(song?.file || song?.episode); // a person's file or a podcast: not a song from the catalogue
const alone = (songs) => party && songs.some(own) && (toast(`${songs.some((s) => s.file) ? "Your own files" : "Podcasts"} play only on this device. Leave the session first to play them.`), true);
export function playSongs(songs, start = 0, { shuffle = false } = {}) {
  if (!songs.length || alone(songs)) return;
  queue = shuffle ? mix(copy(songs)) : copy(songs);
  misses = 0;
  play(start);
}
/** Plays a song right away; what was coming up follows it. */
export function playNow(song) {
  if (alone([song])) return;
  if (at < 0) return playSongs([song]);
  queue.splice(at + 1, 0, { ...song });
  play(at + 1);
}
export function queueSong(song, soon) {
  if (alone([song])) return;
  if (at < 0) return playSongs([song]);
  queue.splice(soon ? at + 1 : queue.length, 0, { ...song });
  toast(soon ? `Playing "${song.title}" next.` : `Added "${song.title}" to the queue.`);
  drawRest();
}
export const playButtons = (songs) => el("div", { className: "playbuttons" },
  el("button", { type: "button", className: "solid", on: { click: () => playSongs(songs) } }, icon("play"), "Play"),
  el("button", { type: "button", className: "outline", on: { click: () => playSongs(songs, 0, { shuffle: true }) } }, icon("shuffle"), "Shuffle"));

// ---- playing ----
// A phone only lets sound start from a press, and looking up a song takes longer than that. A moment
// of silence played during the press opens the way for everything after it.
const SILENCE = "data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAAC" + "AgICA".repeat(21) + "gA==";
let primed = false;
const silent = () => audio.src.startsWith("data:");
function prime() {
  if (primed) return;
  primed = true;
  audio.src = SILENCE;
  audio.play().catch((e) => { if (e.name === "NotAllowedError") primed = false; });
}
async function play(i, media) { // media: what the session plays, or undefined when it's this device's own choice
  at = i;
  if (party && media === undefined) party.say({ media: null, position: 0, playing: true });
  const mine = (turn = Symbol()), song = current();
  dispatchEvent(new Event("playerstart"));
  audio.pause(); clip.pause();
  if (clip.isConnected && !(song.file && song.video)) clearStage();
  prime();
  playing = false;
  drawAll();
  if (song.file) return playFile(song, mine);
  if (song.episode) { clearStage(); return playPreview(song, mine); }
  if (media !== undefined) {
    if (media?.length === 11) return playYouTube(song, mine, media);
    video?.pauseVideo?.();
    if (!media) return; // not known yet
    clearStage();
    if (!song.preview_url) await fillIn(song);
    return turn === mine && playPreview(song, mine);
  }
  const how = song.instrumental || song.lyrics ? "youtube" : way(); // only YouTube has these
  if (how !== "youtube") clearStage(); else video?.pauseVideo?.();
  if (how === "preview" ? !song.preview_url : how === "apple" && !song.links?.apple_music?.direct) {
    await fillIn(song);
    if (turn !== mine) return;
    drawAll();
  }
  // A song added by its link always has a video, even when the chosen way can't play it.
  const linked = videosOf(song).length > 0;
  if (how === "preview" && (song.preview_url || !linked)) return playPreview(song, mine);
  if (how === "apple" && (song.links?.apple_music?.direct || !linked)) return playApple(song);
  return playYouTube(song, mine);
}
async function fillIn(song) {
  try {
    const { song: found } = await songDetails(song);
    if (found) { const { title, artist } = song; Object.assign(song, found, { title, artist }); }
  } catch { /* treated as a song that can't be played */ }
}
function skip(song, why) {
  if (party && !party.leading()) { playing = false; drawNow(); return toast(`${why} The others may still hear "${song.title}".`); }
  if (!store.settings.autoplay && !party) { audio.pause(); playing = false; drawNow(); return toast(`${why} "${song.title}" can't be played this way.`); }
  if (++misses >= queue.length) { misses = 0; audio.pause(); playing = false; drawNow(); toast(`${why} Nothing else in the list can be played this way.`); return; }
  toast(`${why} Skipping "${song.title}".`);
  next();
}
export function next() {
  if (at + 1 < queue.length) play(at + 1);
  else if (repeat && queue.length) play(0);
  else { playing = false; drawNow(); party?.say({ position: 0, playing: false }); }
}
// A song came to its end by itself.
function ended() {
  if (store.settings.autoplay || party) return next();
  playing = false;
  drawNow();
}
function previous() {
  if ((way() === "preview" || own(current())) && position().time > 4) return seek(0);
  play(Math.max(0, at - 1));
}
/** Quiet on this device only. In a session the others go on. */
export function pause() { party?.hold(); stop(); }
function stop() {
  audio.pause(); clip.pause();
  video?.pauseVideo?.();
  if ($("stage").querySelector(".applemusic")) { clearStage(); playing = false; drawNow(); } // Apple's player can't be paused from here
}
export function toggle() {
  if (party) return party.toggle();
  if (playing) return stop();
  if (clip.isConnected && clip.src && !clip.ended) return clip.play().catch(() => {});
  if (position().how === "preview" && audio.src && audio.src === current()?.preview_url && !audio.ended) return audio.play().catch(() => {});
  if ([-1, 2, 5].includes(video?.getPlayerState?.())) return video.playVideo(); // paused, or never allowed to start
  play(at);
}
function close() {
  party?.left();
  turn = null; queue = []; at = -1; playing = false;
  audio.pause(); audio.removeAttribute("src"); clearStage();
  document.body.classList.remove("player-open");
  drawAll();
}

/** Where the song is: { how, time, length } in seconds. Apple Music's player doesn't say. */
export function position() {
  if (clip.isConnected) return { how: "file", time: clip.currentTime, length: clip.duration || 0 };
  if ($("stage").querySelector(".applemusic")) return { how: "apple", time: null, length: 0 };
  if ($("stage").querySelector("iframe")) return { how: "youtube", time: video?.getCurrentTime?.() ?? 0, length: video?.getDuration?.() ?? 0 };
  return { how: "preview", time: audio.currentTime, length: audio.duration || 0 };
}
/** The YouTube video that's on, or null. */
export const videoId = () => video?.getVideoData?.()?.video_id || $("stage").querySelector("iframe")?.src.match(/\/embed\/([\w-]+)/)?.[1] || null;
const move = (seconds) => { if (clip.isConnected) clip.currentTime = seconds; else if (video?.seekTo) video.seekTo(seconds, true); else audio.currentTime = seconds; };
export function seek(seconds) { move(seconds); party?.say({ position: seconds }); }

/** For together.js: how a session steers this player. */
export const steer = {
  attach(p) { party = p; drawAll(); },
  play, stop, move, next, prime,
  list: () => ({ songs: queue, spot: at }),
  /** Others can't hear this person's own files, so a session goes on without them. */
  dropFiles() { const on = current(); queue = queue.filter((s) => s === on || !own(s)); at = queue.indexOf(on); },
  /** Sessions have room for a few hundred songs; the ones from here on matter most. */
  trim(most) { if (queue.length > most) { const from = Math.min(at, queue.length - most); queue = queue.slice(from, from + most); at -= from; } },
  /** Takes over the session's list. The song that's on stays as it is if it's still the one. */
  setList(songs, spot) {
    const on = current();
    queue = songs.map((s, i) => (i === spot && on && store.songKey(on) === store.songKey(s) ? on : { ...s }));
    at = spot; misses = 0;
    drawAll();
  },
  resume() { // false: there's nothing on this device to go on with
    if (video?.playVideo) { video.playVideo(); return true; }
    if (!silent() && audio.src && audio.src === current()?.preview_url) { audio.play().catch((e) => { if (e.name === "NotAllowedError") party?.blocked(); }); return true; }
    return false;
  },
};
export function restart() { seek(0); if (!playing) toggle(); }

// ---- a person's own files ----
function playFile(song, mine) {
  const blob = blobOf(song);
  if (!blob) return skip(song, "This file isn't on this device any more.");
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = URL.createObjectURL(blob);
  if (!song.video || soundOnly) { clearStage(); song.preview_url = fileUrl; return playPreview(song, mine); } // as music, so it goes on with the phone locked
  if (!clip.isConnected) { clearStage(); $("stage").replaceChildren(clip); document.body.classList.add("has-stage"); }
  clip.src = fileUrl;
  clip.play().then(() => { misses = 0; }).catch((e) => { if (turn === mine && !["AbortError", "NotAllowedError"].includes(e.name)) skip(song, "This file couldn't be played."); });
}
clip.onplay = clip.onpause = () => { if (clip.isConnected) { playing = !clip.paused; if (!playing) stopped = Date.now(); drawNow(); } };
clip.onended = () => { if (clip.isConnected) ended(); };

/** Goes on as sound or as video, from the same moment. */
function asSound(on, going = playing) {
  const song = current(), old = on ? clip : audio, time = old.currentTime, next = on ? audio : clip, mine = turn;
  soundOnly = on;
  if (!song?.video) return drawAll();
  audio.pause();
  if (on) { clearStage(); song.preview_url = fileUrl; } else { clearStage(); $("stage").replaceChildren(clip); document.body.classList.add("has-stage"); }
  next.addEventListener("loadedmetadata", () => { if (turn === mine && time > 0) next.currentTime = time; }, { once: true });
  next.src = fileUrl;
  if (going) next.play().catch(() => {}); // refused: the play button is there to press
  drawAll();
}
const canFloat = () => (clip.webkitSupportsPresentationMode ? clip.webkitSupportsPresentationMode("picture-in-picture") : !!document.pictureInPictureEnabled); // an iPhone's home screen apps say no only to the first
const floating = () => document.pictureInPictureElement === clip || clip.webkitPresentationMode === "picture-in-picture";
async function float() {
  try {
    if (clip.webkitSetPresentationMode) clip.webkitSetPresentationMode(floating() ? "inline" : "picture-in-picture");
    else if (floating()) await document.exitPictureInPicture(); else await clip.requestPictureInPicture();
  } catch { toast("A small window doesn't work here. Sound only does."); }
}

// ---- leaving the app and coming back ----
// A phone pauses video when another app is opened, but lets sound go on. So a person's own video goes on as sound until
// they're back. YouTube's rules don't allow playing unseen: its player waits, and goes on from there.
let stopped = 0, left = null; // when something was last paused; what was on when they left
const handheld = matchMedia("(pointer: coarse)");
document.addEventListener("visibilitychange", () => {
  const going = playing || Date.now() - stopped < 300; // some phones pause it just before they say so
  if (document.hidden) {
    left = null;
    if (!handheld.matches || party || !going) return;
    if (clip.isConnected && !floating()) { left = "clip"; asSound(true, true); }
    else if (video) left = video;
    return;
  }
  const what = left;
  left = null;
  if (what === "clip" && soundOnly && current()?.video) { const on = playing || audio.paused && !audio.ended && Date.now() - stopped < 300; asSound(false, on || audio.currentTime === 0); }
  else if (what === "clip") soundOnly = false;
  else if (what && what === video && !party && video.getPlayerState?.() === 2) video.playVideo();
});

// ---- previews ----
function playPreview(song, mine) {
  if (!song.preview_url) return skip(song, "There's no preview.");
  audio.src = song.preview_url;
  const from = song.episode ? store.episodeAt(song.episode)?.time ?? 0 : 0;
  if (from > 5) audio.addEventListener("loadedmetadata", () => { if (turn === mine && !(from > audio.duration - 15)) audio.currentTime = Math.max(0, from - 3); }, { once: true });
  // In the background a phone allows no pause between songs, so the next one is looked up now.
  const after = queue[at + 1];
  if (after && !after.file && !after.preview_url && !after.instrumental && !after.lyrics) fillIn(after);
  audio.play().then(() => { misses = 0; if (!own(song)) store.addPlayed(song); if (turn === mine) party?.started("preview"); }).catch((e) => {
    if (e.name === "NotAllowedError" && turn === mine) party?.blocked();
    if (turn !== mine || e.name === "AbortError" || e.name === "NotAllowedError") return; // the play button is there to press
    skip(song, song.file ? "This file couldn't be played." : song.episode ? "This episode couldn't be played." : "The preview couldn't be played.");
  });
}
audio.onplay = audio.onpause = () => { if (silent()) return; playing = !audio.paused; if (!playing) { stopped = Date.now(); keepPlace(); } drawNow(); };
audio.onended = () => { if (silent()) return; if (current()?.episode) store.finishEpisode(current()); ended(); };
let kept = 0;
function keepPlace() { // in an episode, to carry on there another time
  const song = current();
  if (!song?.episode || audio.src !== song.preview_url || !(audio.duration > 0) || audio.currentTime < 5) return;
  kept = Date.now();
  if (audio.duration - audio.currentTime < 30) store.finishEpisode(song); else store.saveEpisode(song, audio.currentTime);
}
addEventListener("pagehide", keepPlace);
function whereItIs() { // for the lock screen's progress line
  if (silent() || !navigator.mediaSession?.setPositionState || !(audio.duration > 0) || !Number.isFinite(audio.duration)) return;
  try { navigator.mediaSession.setPositionState({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: 1 }); } catch { /* not offered here */ }
}
audio.onseeked = audio.onloadedmetadata = whereItIs;
const clock = (t) => `${t >= 3600 ? `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, "0")}` : Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
audio.ontimeupdate = () => {
  const s = $("seek");
  if (s && audio.duration) s.value = String((audio.currentTime / audio.duration) * 100);
  if ($("times") && audio.duration) $("times").textContent = `${clock(audio.currentTime)} of ${clock(audio.duration)}`;
  if (playing && Date.now() - kept > 5000) keepPlace();
  // With the app in the background an iPhone may not let the next one start once the sound has stopped, so it starts just before.
  if (document.hidden && playing && !silent() && !party && store.settings.autoplay && audio.duration - audio.currentTime < 0.6 && (at + 1 < queue.length || repeat)) { if (current().episode) store.finishEpisode(current()); ended(); }
};
const jump = (by) => { if (audio.duration) audio.currentTime = Math.min(audio.duration - 1, Math.max(0, audio.currentTime + by)); };

// ---- YouTube ----
let script = null;
const youtubeScript = () => (script ??= new Promise((done, fail) => {
  self.onYouTubeIframeAPIReady = done;
  document.head.append(el("script", { src: "https://www.youtube.com/iframe_api", on: { error: () => { script = null; fail(new Error()); } } }));
}));

/** Remembered videos, or the one in the song's own link, as when someone shared it. */
function videosOf(song) {
  const ids = store.videosFor(song), link = !ids.length && song.links?.youtube?.direct && videoIn(song.links.youtube.url);
  return link ? [link] : ids;
}
async function playYouTube(song, mine, given) {
  let ids = given ? [given] : song.lyrics ?? videosOf(song), problem = "";
  if (!ids.length && finder) {
    try {
      ids = song.instrumental ? (await instrumentals({ ...song, title: song.title.replace(/ \(Instrumental\)$/, "") })).videos.map((v) => v.id) : (await youtubeVideos(song)).ids;
      if (ids.length) store.saveVideos(song, ids); } catch (e) { problem = e instanceof TypeError || e.name === "TimeoutError" ? "Couldn't reach the server." : e.message; ids = []; }
    if (turn !== mine) return;
  }
  // Without a full song, play the preview so the list keeps going. Links are only asked for when the server can't search.
  const instead = async (why) => {
    if (given) return clearStage(), skip(song, "YouTube doesn't play this video here.");
    if (song.lyrics) { song.lyrics = null; toast("The lyric video doesn't play here. Back to the song."); return play(at); }
    if (song.instrumental) return clearStage(), skip(song, why || "No instrumental was found."); // the preview has vocals
    if (!finder) return askForLink(song, why);
    clearStage();
    if (!song.preview_url) await fillIn(song);
    if (turn !== mine) return;
    if (song.preview_url) toast(`${why} Playing the 30 second preview, courtesy of iTunes.`);
    playPreview(song, mine);
  };
  if (!ids.length) return instead(problem || (finder ? "No YouTube video was found." : ""));
  const left = [...ids];
  let counted = false; // pausing and going on is still one play
  const started = () => { misses = 0; if (!counted) store.addPlayed(song); counted = true; if (turn === mine) party?.started(left[0]); };
  const broken = () => { if (turn !== mine) return; left.shift(); left.length ? show() : instead("YouTube doesn't allow this video here."); };
  const show = () => {
    if (video?.loadVideoById && $("stage").querySelector("iframe")) { Object.assign(video.on, { started, broken }); return video.loadVideoById(left[0]); }
    clearStage();
    // YouTube needs to know which site is showing its player.
    const frame = el("iframe", { title: "YouTube player", allow: "autoplay; encrypted-media; picture-in-picture; fullscreen", referrerPolicy: "strict-origin-when-cross-origin",
      src: `https://www.youtube-nocookie.com/embed/${left[0]}?enablejsapi=1&autoplay=1&playsinline=1&rel=0&origin=${encodeURIComponent(location.origin)}` });
    $("stage").replaceChildren(frame);
    document.body.classList.add("has-stage");
    const on = { started, broken };
    youtubeScript().then(() => {
      if (!frame.isConnected) return;
      const mineToo = new self.YT.Player(frame, { events: {
        onReady: () => {
          if (!frame.isConnected) return;
          video = Object.assign(mineToo, { on });
          setTimeout(() => { if (video === mineToo && [-1, 5].includes(mineToo.getPlayerState?.())) mineToo.playVideo?.(); }, 1200); // some phones need to be asked again
        },
        onAutoplayBlocked: () => { if (!frame.isConnected) return; playing = false; drawNow(); party?.blocked(); toast("Your phone wants one more press this time. Press play, and the next songs start by themselves."); },
        onError: () => on.broken(),
        onStateChange: ({ data }) => {
          if (!frame.isConnected) return;
          if (data === 1) on.started();
          playing = data === 1 || data === 3;
          if (data === 2) stopped = Date.now();
          drawNow();
          if (data === 1 || data === 2) party?.pressed(data === 1);
          if (data === 0) ended();
        },
      } });
    }).catch(() => toast("YouTube's player didn't load. Songs won't move on by themselves."));
  };
  show();
}
function askForLink(song, why) {
  clearStage();
  const input = el("input", { type: "text", inputMode: "url", id: "video-link", placeholder: "https://www.youtube.com/watch?v=…", required: true, autocomplete: "off" });
  $("stage").replaceChildren(el("form", { className: "asklink", on: { submit: (e) => {
    e.preventDefault();
    const id = videoIn(input.value);
    if (!id) return toast("That isn't a link to a YouTube video.");
    store.saveVideos(song, [id], true);
    play(at);
  } } },
    why && el("p", {}, why),
    el("label", { htmlFor: "video-link" }, "Paste the song's YouTube link. You only do this once for each song."), input,
    el("div", { className: "playbuttons" }, el("button", { className: "solid" }, "Play it"),
      el("a", { className: "outline", target: "_blank", rel: "noopener noreferrer", href: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${song.artist} ${song.title}`)}` }, "Find on YouTube"))));
  document.body.classList.add("has-stage", "player-open");
}

// ---- Apple Music ----
function playApple(song) {
  let url = null;
  try { url = new URL(song.links.apple_music.url); } catch { /* no link */ }
  if (!song.links?.apple_music?.direct || url?.hostname !== "music.apple.com") return skip(song, "Apple Music doesn't have this song.");
  misses = 0;
  store.addPlayed(song); // opened there; what happens inside can't be seen from here
  url.hostname = "embed.music.apple.com";
  $("stage").replaceChildren(el("iframe", { className: "applemusic", title: "Apple Music player", src: url.href, allow: "autoplay *; encrypted-media *; fullscreen *; clipboard-write" }));
  document.body.classList.add("has-stage");
}
function clearStage() {
  video = null; clip.pause();
  $("stage").replaceChildren();
  document.body.classList.remove("has-stage");
}

// ---- drawing ----
const round = (name, label, click, props = {}) => el("button", { type: "button", className: "round", "aria-label": label, ...props, on: { click } }, icon(name));

// On laptops the player can shrink from the whole right side to a card in the corner.
// Only the styling changes, so the music and YouTube's video carry on.
function resize(small) {
  store.set("smallPlayer", small);
  document.body.classList.toggle("player-small", small);
  $("player").querySelector(small ? ".enlarge" : ".shrink").focus();
}

export function mountPlayer() {
  document.body.classList.toggle("player-small", store.settings.smallPlayer);
  $("player").replaceChildren(
    el("div", { id: "playerhead" }, el("h2", {}, "Now playing"), el("button", { type: "button", className: "shrink", on: { click: () => resize(true) } }, "Collapse", icon("down")),
      round("close", "Close the player", close, { className: "round shut" })),
    el("div", { id: "stage" }), el("div", { id: "now" }), el("div", { id: "rest" }));
  // The page keeps clear of the player, whatever its height.
  const heights = new ResizeObserver((all) => all.forEach(({ target: t }) => document.body.style.setProperty(`--${t.id}`, `${t.offsetHeight}px`)));
  heights.observe($("player")); heights.observe($("nav"));
  if ("mediaSession" in navigator) {
    const act = (name, fn) => { try { navigator.mediaSession.setActionHandler(name, fn); } catch { /* not offered here */ } };
    act("nexttrack", next); act("previoustrack", previous);
    act("play", () => { if (!playing) toggle(); }); act("pause", () => { if (playing) toggle(); });
    act("seekto", ({ seekTime }) => { if (["preview", "file"].includes(position().how)) seek(seekTime); });
  }
  for (const type of ["librarychange", "viewchange"]) addEventListener(type, () => { if (current()) drawNow(); });
  drawAll();
}
export function drawAll() { drawNow(); drawRest(); dispatchEvent(new Event("playerchange")); }

function drawNow() {
  const song = current();
  $("player").hidden = !song;
  document.body.classList.toggle("has-player", !!song);
  if (!song) { document.body.dataset.sound = "off"; dispatchEvent(new Event("soundchange")); return; }
  const held = $("now").contains(document.activeElement) ? document.activeElement.getAttribute("aria-label") : null;
  const apple = way() === "apple" && !video && !own(song); // its own player has the play button
  if (face?.song !== song || face.art_url !== song.art_url) {
    face = el("div", { className: "what" }, playArt(song),
      el("button", { type: "button", className: "open", "aria-label": `${song.title} by ${song.artist}, see ${song.file ? "your files" : song.episode ? "the show" : "song page"}`, on: { click: () => dispatchEvent(new CustomEvent("opensong", { detail: { ...song } })) } },
        el("b", {}, song.title), el("span", { className: "soft" }, song.artist)));
    Object.assign(face, { song, art_url: song.art_url });
  }
  document.body.dataset.sound = playing ? "on" : "off";
  dispatchEvent(new Event("soundchange"));
  const liked = !!store.find(song)?.fav;
  $("now").replaceChildren(face, own(song) ? "" : el("div", { className: "keep" },
      el("button", { type: "button", className: "outline", "aria-label": "Like this song", "aria-pressed": String(liked), on: { click: () => {
        const on = store.like(song);
        toast(on ? "Liked. It's in your library under Favorites." : "Like removed.");
        dispatchEvent(new Event("playerlike"));
      } } }, icon("heart"), liked ? "Liked" : "Like"),
      el("button", { type: "button", className: "outline", "aria-label": "Add to playlist", on: { click: () => dispatchEvent(new CustomEvent("addsong", { detail: { ...song } })) } }, icon("plus"), "Add to playlist"),
      el("button", { type: "button", className: "outline", "aria-label": "Lyrics", "aria-pressed": String(document.body.dataset.view === "lyrics"), on: { click: () => dispatchEvent(new Event("openlyrics")) } }, icon("lyrics"), "Lyrics"),
      thumbs(song, { text: true }), instrumentalButton(song) || ""),
    el("div", { className: "controls" },
      round("previous", "Previous song", previous, { disabled: at === 0 && !(way() === "preview" || own(song)) }),
      !apple && round(playing ? "pause" : "play", playing ? "Pause" : "Play", toggle, { className: "round big" }),
      round("next", "Next song", next, { disabled: at + 1 >= queue.length && !repeat }),
      round("up", "Expand player", () => resize(false), { className: "round enlarge" }),
      round("list", "Up next", () => { document.body.classList.toggle("player-open"); drawNow(); }, { className: "round expand", "aria-expanded": String(document.body.classList.contains("player-open")) })));
  if (held) $("now").querySelector(`[aria-label="${/^(Play|Pause)$/.test(held) ? (playing ? "Pause" : "Play") : CSS.escape(held)}"]`)?.focus();
  if ("mediaSession" in navigator && ["preview", "file"].includes(position().how)) { // also when a preview stands in for a missing video
    navigator.mediaSession.metadata = new MediaMetadata({ title: song.title, artist: song.artist, album: song.album ?? "", artwork: song.art_url ? [{ src: song.art_url }] : [] });
    // For an episode the lock screen gets buttons to jump, like other podcast players.
    for (const [name, by] of [["seekbackward", -15], ["seekforward", 30]]) try { navigator.mediaSession.setActionHandler(name, song.episode ? () => jump(by) : null); } catch { /* not offered here */ }
    navigator.mediaSession.playbackState = playing ? "playing" : "paused";
  }
}

let drawn = null; // the song the list was last drawn for
let pressed = null; // the song picked in the list. Safari doesn't focus a pressed button, so focus alone can't tell.
function drawRest() {
  party?.look();
  if (!current()) return $("rest").replaceChildren();
  const coming = queue.slice(at + 1), { file, episode } = current(), movie = file && current().video, moving = movie && !soundOnly, how = file ? "file" : episode ? "episode" : way();
  const pick = (value) => el("label", {}, el("input", { type: "radio", name: "playwith", value, checked: how === value, on: { change: () => { store.set("playWith", value); clearStage(); play(at); } } }), el("span", {}, WAYS[value]));
  // The list stays put when a song in it is pressed. When another song starts by itself, it comes into view.
  const scroller = getComputedStyle($("rest")).overflowY === "auto" ? $("rest") : $("player");
  const old = $("rest").querySelector(".queue"), y = old?.scrollTop ?? 0, panel = scroller.scrollTop, held = old ? [...old.querySelectorAll(".open")].indexOf(document.activeElement) : -1;
  $("rest").replaceChildren(...[
    document.body.dataset.accounts && el("button", { type: "button", className: `outline togetherbutton${party ? " in" : ""}`, on: { click: () => dispatchEvent(new Event("opentogether")) } }, icon("people"), party ? party.words() : "Listen together"),
    party && party.reactions(),
    (how === "preview" || episode || (file && !moving)) && el("input", { type: "range", id: "seek", min: 0, max: 100, step: "any", value: 0, "aria-label": episode ? "Position in the episode" : file ? "Position in the song" : "Position in the preview", on: { input: (e) => { if (audio.duration) audio.currentTime = (e.target.value / 100) * audio.duration; }, change: () => party?.say({ position: audio.currentTime }) } }),
    (episode || (file && !moving)) && el("p", { className: "soft small", id: "times" }, audio.duration ? `${clock(audio.currentTime)} of ${clock(audio.duration)}` : ""),
    movie && el("div", { className: "playbuttons jumps" }, button(soundOnly ? "Show the video" : "Sound only", () => asSound(!soundOnly), "outline"), moving && canFloat() && button("Small window", float, "outline")),
    episode && el("div", { className: "playbuttons jumps" }, el("button", { type: "button", className: "outline", "aria-label": "Back 15 seconds", on: { click: () => jump(-15) } }, "Back 15 s"), el("button", { type: "button", className: "outline", "aria-label": "Forward 30 seconds", on: { click: () => jump(30) } }, "Forward 30 s")),
   el("button", { type: "button", className: "auto", role: "switch", "aria-checked": String((store.settings.autoplay || !!party) && how !== "apple"), disabled: how === "apple" || !!party, on: { click: (e) => {
      store.set("autoplay", !store.settings.autoplay);
      e.currentTarget.setAttribute("aria-checked", String(store.settings.autoplay));
      toast(store.settings.autoplay ? "Autoplay is on. The next song starts by itself." : "Autoplay is off. Music stops when this song ends.");
    } } }, el("span", {}, "Autoplay"), el("i")),
    !own(current()) && el("div", { className: "switch", role: "radiogroup", "aria-label": "Play with" }, Object.keys(WAYS).filter((w) => !party || w !== "apple").map(pick)),
    el("p", { className: "soft small" }, file ? `From this device. Only you can play it. ${moving ? "On a phone it goes on as sound when you leave Listen. If yours pauses it, press Sound only first." : "Keeps playing when you leave Listen."}` : episode ? "Full episode, from the show's own host. It can have ads. Keeps playing when you leave Listen." : NOTES[how]),
    how === "youtube" && el("a", { className: "outline inyoutube", target: "_blank", rel: "noopener noreferrer", href: store.links(current()).youtube.url, on: { click: (e) => { // at the same spot, and quiet here
      const id = videoId(), t = Math.floor(position().time || 0);
      if (id) e.currentTarget.href = `https://www.youtube.com/watch?v=${id}${t > 5 ? `&t=${t}s` : ""}`;
      pause();
    } } }, "Open in YouTube"),
    el("div", { className: "nexthead" }, el("h2", {}, "Up next"),
      round("shuffle", "Shuffle what's next", () => { queue = [...queue.slice(0, at + 1), ...mix(queue.slice(at + 1))]; drawAll(); }, { disabled: coming.length < 2 }),
      round("repeat", "Repeat the list", () => { repeat = !repeat; drawAll(); }, { "aria-pressed": String(repeat) })),
    el("ol", { className: "rows queue", "aria-label": "Songs in the queue" }, queue.map((s, i) => el("li", { className: i === at ? "playing" : "" },
      el("button", { type: "button", className: "open whole", "aria-current": String(i === at), on: { click: () => { if (i !== at) { pressed = s; play(i); } else toggle(); } } }, art(s), el("span", {}, el("b", {}, s.title), el("span", { className: "soft" }, s.artist))),
      i !== at && round("close", `Remove ${s.title} from the queue`, () => { queue.splice(i, 1); if (i < at) at--; drawAll(); })))),
  ].filter(Boolean));
  const rows = $("rest").querySelector(".queue"), row = rows.children[at];
  rows.scrollTop = y;
  scroller.scrollTop = panel;
  if (held >= 0) rows.querySelectorAll(".open")[held]?.focus({ preventScroll: true });
  else if (drawn !== current() && pressed !== current()) rows.scrollTop = row.offsetTop - 12;
  drawn = current();
  if (pressed !== drawn) pressed = null;
}
