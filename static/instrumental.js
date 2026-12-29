// Finds an existing version of a song without vocals and plays it from YouTube.
import { el, icon, toast } from "./ui.js";
import { instrumentals } from "./api.js";
import * as store from "./store.js";
import { canFind, playNow } from "./player.js";

/** Not for a song that already is one, and only if the server can search YouTube. */
export const canStrip = (song) => canFind() && !song.instrumental && !/\binstrumental\b/i.test(song.title);

let busy = false;
export async function playInstrumental(song) {
  if (busy) return;
  busy = true;
  toast(`Looking for an instrumental of "${song.title}"…`);
  try {
    const { videos } = await instrumentals(song);
    if (!videos.length) return toast(`No instrumental of "${song.title}" was found.`);
    const words = encodeURIComponent(`${song.title} ${song.artist} instrumental`);
    const version = { ...store.keep(song), title: `${song.title} (Instrumental)`, preview_url: null, seconds: null, album: null, album_id: null, instrumental: true, links: {
      spotify: { url: `https://open.spotify.com/search/${words}`, direct: false },
      youtube: { url: `https://www.youtube.com/watch?v=${videos[0].id}`, direct: true },
      apple_music: { url: `https://music.apple.com/us/search?term=${words}`, direct: false } } };
    store.saveVideos(version, videos.map((v) => v.id));
    toast(`Playing "${videos[0].name}" from ${videos[0].channel}.`);
    playNow(version);
  } catch (e) {
    toast(e.name === "TimeoutError" || e instanceof TypeError ? "Couldn't reach the server. Check your connection." : e.message);
  } finally { busy = false; }
}
export const instrumentalButton = (song) => canStrip(song) && el("button", { type: "button", className: "outline", on: { click: () => playInstrumental(song) } }, icon("note"), "Instrumental");
