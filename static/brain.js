// What the chat answers. It runs in the browser: it understands set kinds of requests,
// reads the library and playlists kept here, and looks songs up in Apple's catalogue.
// The chat screen only needs `answer`, so an AI service could take its place.
import * as store from "./store.js";
import { search, artistPage, artistNames, mixList, mixSongs, topSongs } from "./api.js";
import { current, isPlaying, next, pause, playSongs, toggle } from "./player.js";
import { canStrip, playInstrumental } from "./instrumental.js";
import { lead, rate, wanted } from "./ratings.js";
import { suggestions } from "./discover.js";

export const EXAMPLES = ["Recommend something for me", "Calm music for studying", "What have I played today?", "Songs like Sade", "What's in my library?", "Play some jazz"];

const plain = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}&$]+/gu, " ").trim();
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const names = (list) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);
const unique = (songs) => [...new Map(songs.map((s) => [store.songKey(s), s])).values()];
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const mixUp = (list) => { const out = [...list]; for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; } return out; };

// Words for styles and moods, narrow ones first, and the ready-made playlists that fit them.
const MOODS = [
  [/\bneo ?soul\b/, "neo-soul"], [/\b(motown|classic soul|oldies)\b/, "motown"], [/\b(old ?school|golden age|classic) (hip ?hop|rap)\b/, "old-school-hip-hop"], [/\b(90s|nineties) (r ?& ?b|rnb)\b|\bslow jams?\b/, "90s-rnb"],
  [/\bsmooth jazz\b/, "smooth-jazz"], [/\bjazz (classics?|legends?)\b|\bclassic jazz\b|\bbebop\b/, "jazz-classics"], [/\bjazz (singers?|vocals?)\b|\b(dinner|romantic|candle ?light|date night)\b/, "jazz-singers"], [/\bbossa\b/, "bossa-nova"], [/\bfusion\b/, "jazz-fusion"], [/\bnew jazz\b/, "new-jazz"], [/\bjazz\b/, "jazz-classics"],
  [/\blo ?fi\b|\b(study|studying|homework|coding)\b/, "lo-fi"], [/\bpiano\b/, "solo-piano"], [/\b(acoustic|instrumental) guitar\b|\bguitar\b/, "guitar"], [/\b(ambient|sleep|sleeping|bedtime|meditat\w*|spa|yoga)\b/, "ambient"], [/\b(film|movie) (scores?|music)\b|\bcinematic\b|\bepic\b/, "film-scores"], [/\bpost rock\b/, "post-rock"], [/\b(focus|concentrat\w*|reading|work music)\b/, "classical-focus"], [/\binstrumentals?\b|\b(without|no) (words|vocals|lyrics)\b/, "instrumentals"], [/\b(calm|chill|relax\w*|peaceful|quiet|mellow|soothing|rainy)\b/, "lo-fi"],
  [/\bcity pop\b/, "city-pop"], [/\bsurf\b/, "surf-rock"], [/\bamapiano\b/, "amapiano"], [/\bafro ?beats?\b/, "afrobeats"], [/\bdisco\b/, "disco"], [/\bfunky?\b/, "funk"], [/\bhouse\b/, "house"], [/\b(drum (and|n|&) bass|dnb|jungle)\b/, "drum-and-bass"], [/\btrip ?hop\b/, "trip-hop"], [/\b(synth ?wave|retro ?wave|night drive|driving at night)\b/, "synthwave"], [/\b(dream pop|shoegaze)\b/, "dream-pop"], [/\b(indie folk|folk|autumn|cozy|campfire|sad|heartbroken|crying)\b/, "indie-folk"], [/\bgrunge\b/, "grunge"], [/\bpunk\b/, "punk"], [/\boutlaw\b/, "outlaw-country"], [/\bbluegrass\b|\bbanjo\b/, "bluegrass"], [/\b(choirs?|praise)\b/, "gospel-choirs"], [/\bsalsa\b/, "salsa"], [/\bcorridos?\b/, "corridos"], [/\broots reggae\b/, "roots-reggae"],
  [/\b(gym|workout|working out|running|exercise|hype|pump\w*)\b/, "hip-hop"], [/\b(party|dance|dancing|club|energetic|upbeat)\b/, "dance"], [/\b(road ?trip|driving)\b/, "country"], [/\b(happy|feel good|cheerful|sunny|summer)\b/, "motown"],
  [/\bk ?pop\b/, "k-pop"], [/\b(hip ?hop|rap)\b/, "hip-hop"], [/\b(r ?& ?b|rnb|soul)\b/, "rnb"], [/\bcountry\b/, "country"], [/\b(metal|heavy)\b/, "metal"], [/\b(alternative|indie)\b/, "alternative"], [/\brock\b/, "rock"], [/\b(latin|reggaeton|spanish)\b/, "latin"], [/\b(gospel|christian|worship)\b/, "gospel"], [/\b(electronic|edm|techno)\b/, "electronic"], [/\breggae\b/, "reggae"], [/\bafrican\b/, "african"], [/\bblues\b/, "blues"], [/\b(classical|orchestra)\b/, "classical"], [/\bsinger songwriters?\b/, "singer-songwriter"], [/\bsoundtracks?\b/, "soundtracks"], [/\bpop\b/, "pop"],
];
const HELP = "I can recommend music, find songs and artists, and tell you about your library, playlists and history. I can also play what I find, or put it in a playlist. I understand set kinds of requests, not everything, so short and direct works best.";

let last = []; // the songs in the latest answer, for "play them" and "the second one"
let more = null; // gives the next batch, for "more"
export const forget = () => { last = []; more = null; };

const list = (say, songs, extra = {}) => {
  const all = unique(songs);
  last = all.slice(0, 40);
  return { say, songs: last, ...extra };
};
const library = () => store.all().map((e) => e.song);
const everything = () => unique([...library(), ...store.playlists().flatMap((p) => p.songs)]);

async function findArtist(words) {
  const wantedName = plain(words), known = await artistNames().catch(() => []);
  const hit = known.find(([n]) => plain(n) === wantedName) ?? known.find(([n]) => plain(n).replace(/^the /, "") === wantedName.replace(/^the /, ""));
  if (hit) return { id: hit[1], name: hit[0] };
  const { artists } = await search(words, "artists");
  return artists.find((a) => plain(a.name) === wantedName) ?? null;
}
async function near(id, but) { // artists that share a niche playlist
  const { groups } = await mixList(), found = groups.flatMap((g) => g.mixes).filter((m) => m.artists?.includes(id)).slice(0, 2);
  const lists = await Promise.allSettled(found.map((m) => mixSongs(m.key, "us")));
  return mixUp(lists.flatMap((l) => l.value?.songs ?? [])).filter((s) => plain(s.artist) !== plain(but)).filter(wanted());
}
async function like(words, country, song = null) {
  let who = await findArtist(song ? lead(song.artist) : words);
  if (!who && song) who = song.artist_id ? { id: song.artist_id, name: song.artist } : null;
  else if (!who) {
    [song] = (await search(words, "songs")).songs;
    if (!song) return { say: `I couldn't find "${words}". Check the spelling, or add the artist's name.` };
    who = song.artist_id ? { id: song.artist_id, name: song.artist } : null;
  }
  const page = who && await artistPage({ id: who.id }).catch(() => null), others = who ? await near(who.id, who.name).catch(() => []) : [];
  const style = !others.length && MOODS.find(([test]) => test.test(plain(page?.genre ?? song?.genre ?? "")))?.[1];
  const filler = style ? mixUp((await mixSongs(style, country)).songs).filter(wanted()) : [];
  const own = mixUp(page?.songs ?? []).filter((s) => !song || store.songKey(s) !== store.songKey(song)), rest = [...others, ...filler], out = [];
  for (let i = 0; i < 12; i++) out.push(...own.slice(i, i + 1), ...rest.slice(i * 2, i * 2 + 2));
  if (!out.length) return { say: `I found "${words}", but nothing close to it.` };
  const label = song ? `"${song.title}" by ${song.artist}` : who.name;
  return list(rest.length ? `Some ${who.name}, and music in the same style as ${label}:` : `More by ${who.name}:`, out, { name: `Like ${song?.title ?? who.name}` });
}
async function mood(key, country, start) {
  const { groups } = await mixList(), mix = groups.flatMap((g) => g.mixes).find((m) => m.key === key);
  const songs = mixUp((await mixSongs(key, country)).songs).filter(wanted());
  if (!songs.length) return { say: `Apple has nothing for ${mix.name} right now. Try again in a minute.` };
  if (start) playSongs(songs);
  return list(start ? `Playing ${mix.name}.` : `${pick(["How about this?", "Here you go.", "Good choice."])} These are from ${mix.name}.`, songs, { name: mix.name });
}
async function forMe(country) {
  const { fresh, picks, mixes } = await suggestions(country);
  const best = mixes.find((m) => m.key === "loved") ?? mixes.find((m) => m.key === "yours") ?? mixes[0];
  if (!best) return list(`I don't know your taste yet, so here's what's popular${fresh ? " right now" : ""}. Give a few songs a heart or a thumb and I'll do better.`, picks ?? [], { name: "Popular now" });
  return list("Based on what you've liked, saved and played:", mixUp(best.songs), { name: best.name });
}
// Lookups also return songs the artist only guests on, so their own come first.
const theirs = (page) => [...page.songs].sort((a, b) => (lead(b.artist) === lead(page.name)) - (lead(a.artist) === lead(page.name)));
async function find(words, country, start) {
  const [, title, by] = words.match(/^(.+?)\s+by\s+(.+)$/i) ?? [];
  if (!title) {
    const who = await findArtist(words).catch(() => null);
    if (who) {
      const page = await artistPage({ id: who.id });
      const songs = theirs(page);
      if (songs.length) { if (start) playSongs(songs); return list(start ? `Playing ${page.name}.` : `Songs by ${page.name}:`, songs, { name: page.name }); }
    }
  }
  const { songs } = await search(title ? `${title} ${by}` : words, "songs");
  if (!songs.length) return { say: `I found nothing for "${words}". Check the spelling or use fewer words.` };
  if (start) playSongs([songs[0]]);
  return list(start ? `Playing "${songs[0].title}" by ${songs[0].artist}. Other matches are below.` : `Here's what I found for "${words}":`, songs);
}

function aboutLibrary(t) {
  const entries = store.all(), lists = store.playlists(), liked = entries.filter((e) => e.fav).map((e) => e.song);
  const named = lists.filter((p) => plain(p.name).length > 1 && ` ${t} `.includes(` ${plain(p.name)} `)).sort((a, b) => b.name.length - a.name.length)[0];
  if (named && /\b(in|on|whats|show|what|songs|playlist|play|start|open)\b/.test(t)) {
    if (!named.songs.length) return { say: `"${named.name}" is empty.` };
    if (/^(play|start|put on)\b/.test(t)) { playSongs(named.songs); return { say: `Playing "${named.name}", ${count(named.songs.length, "song")}.` }; }
    return list(`"${named.name}" has ${count(named.songs.length, "song")}:`, named.songs);
  }
  if (/\b(history|played|listen|listened|listening|heard)\b/.test(t)) {
    const all = store.history(), midnight = new Date().setHours(0, 0, 0, 0), day = 864e5;
    if (/\b(most|top|favorite)\b/.test(t)) {
      const times = new Map();
      for (const e of all) { const k = store.songKey(e.song), x = times.get(k) ?? { song: e.song, n: 0 }; x.n++; times.set(k, x); }
      const top = [...times.values()].sort((a, b) => b.n - a.n).slice(0, 10);
      return top.length ? list(`Your most played is "${top[0].song.title}" by ${top[0].song.artist}, ${count(top[0].n, "time")}. Your top ${top.length}:`, top.map((x) => x.song), { name: "My most played" }) : { say: "You haven't played anything yet." };
    }
    const [from, to, when] = /\byesterday\b/.test(t) ? [midnight - day, midnight, "yesterday"] : /\bweek\b/.test(t) ? [midnight - 6 * day, Infinity, "in the last 7 days"] : /\btoday\b/.test(t) ? [midnight, Infinity, "today"] : [0, Infinity, "lately"];
    const plays = all.filter((e) => e.at >= from && e.at < to);
    return plays.length ? list(`You played ${count(unique(plays.map((e) => e.song)).length, "song")} ${when}, newest first:`, plays.map((e) => e.song)) : { say: `You didn't play anything ${when}.` };
  }
  if (/\b(playlists)\b/.test(t)) return { say: lists.length ? `You have ${count(lists.length, "playlist")}: ${names(lists.slice(0, 12).map((p) => `${p.name} (${p.songs.length})`))}. Ask what's in one, or ask me to play it.` : "You have no playlists yet. Ask me for some music, then press Save as a playlist." };
  if (/\b(liked|likes|favou?rites?|loved)\b/.test(t)) return liked.length ? list(`You've liked ${count(liked.length, "song")}:`, liked, { name: "My favorites" }) : { say: "You haven't liked any songs yet. Press the heart on a song you love." };
  const by = t.match(/\bby (.+?)(?: (?:in|do|from) .*)?$/)?.[1] ?? t.match(/\bdo i have (?:any )?(.+?)(?: in my library)?$/)?.[1];
  if (by) {
    const have = everything().filter((s) => ` ${plain(`${s.title} ${s.artist}`)} `.includes(` ${by} `));
    return have.length ? list(`Yes, ${count(have.length, "song")}:`, have) : { say: `There's nothing by that name in your library or playlists. Say "find ${by}" and I'll look it up.` };
  }
  if (!entries.length) return { say: lists.length ? `Your library has no saved songs yet, but you have ${count(lists.length, "playlist")}.` : "Your library is empty so far. Songs you find or like are saved there." };
  const artists = new Map();
  for (const e of entries) artists.set(e.song.artist, (artists.get(e.song.artist) ?? 0) + 1);
  const top = [...artists].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([a]) => a);
  return list(`Your library has ${count(entries.length, "song")} by ${count(artists.size, "artist")}, and you've liked ${liked.length}. You have the most by ${names(top)}. The newest:`, library());
}

/** Resolves to { say, songs?, name? }. `name` is a good name for saving the songs as a playlist. */
export async function answer(text, country) {
  const t = plain(text), song = current();
  const start = /^(please |can you |could you )*(play|start|put on)\b/.test(t);
  const NUMBERS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, last: last.length };
  if (!t) return { say: HELP };
  if (/^(hi|hey|hello|yo|good (morning|afternoon|evening))( there| listen)?$/.test(t)) return { say: `Hi! ${HELP}` };
  if (/^(thanks|thank you|thx|cool|great|nice|perfect|awesome)\b/.test(t) && t.split(" ").length < 5) return { say: pick(["You're welcome.", "Glad to help.", "Enjoy the music."]) };
  if (/\b(help|what can you do|how do you work|who are you|are you (an? )?(ai|robot|bot))\b/.test(t)) return { say: HELP };

  // The song that's playing.
  if (/^(pause|stop)( the)?( music| song| it)?$/.test(t)) { if (isPlaying()) toggle(); return { say: "Paused." }; }
  if (/^(play|resume|continue|unpause)$/.test(t) && song) { if (!isPlaying()) toggle(); return { say: `Playing "${song.title}".` }; }
  if (/^(next|skip)( song| this| it| track)*$/.test(t)) { if (!song) return { say: "Nothing is playing." }; next(); return { say: `Now it's "${current().title}" by ${current().artist}.` }; }
  const THIS = /\b(this|current|playing)( song| one| track)?\b/;
  if (/\b(whats|what is|what song is|who is|whos) (this|playing|singing)\b|\bwhat song\b.*\bplaying\b|\bcurrent song\b|\bwho (sings|made) this\b/.test(t)) return song ? list(`That's "${song.title}" by ${song.artist}${song.album ? `, from ${song.album}` : ""}.`, [song]) : { say: "Nothing is playing in the app. To name a song around you, open Listen and press the sphere." };
  if (THIS.test(t) && /\b(like|save|love|add|instrumental|less|more|similar|dont like|hate)\b/.test(t)) {
    if (!song) return { say: "Nothing is playing right now. Play a song first." };
    if (song.file || song.episode) return { say: song.file ? "That's one of your own files. It stays on this device, so I can't like it or add it to a playlist." : "That's a podcast. Open its show to follow it." };
    if (/\binstrumental\b/.test(t)) { if (!canStrip(song)) return { say: "I can't look for an instrumental of this one." }; playInstrumental(song); return { say: `Looking for an instrumental of "${song.title}".` }; }
    if (/\b(less|dont like|do not like|hate)\b/.test(t)) { if (store.rating(song) >= 0) rate(song, -1); return { say: `Got it. I'll suggest less like "${song.title}".` }; }
    if (/\badd\b/.test(t)) {
      const p = store.playlists().find((x) => ` ${t} `.includes(` ${plain(x.name)} `));
      if (!p) return list("Which playlist? Press Save as a playlist below, or name one, such as \"add this to Road trip\".", [song]);
      if (p.songs.some((s) => store.songKey(s) === store.songKey(song))) return { say: `"${song.title}" is already in "${p.name}".` };
      store.changePlaylist(p.id, (x) => x.songs.push(store.keep(song)));
      dispatchEvent(new Event("playlistschange"));
      return { say: `Added "${song.title}" to "${p.name}".` };
    }
    if (/\b(more|similar|songs like|music like|something like)\b/.test(t)) return like(song.title, country, song);
    if (!store.find(song)?.fav) store.like(song);
    return { say: `Liked "${song.title}". It's in your library.` };
  }

  // The latest answer.
  if (last.length && /^(play|start)( them| these| those| it| that| all)( all| songs)?$/.test(t)) { playSongs(last); return { say: `Playing ${last.length === 1 ? `"${last[0].title}"` : `all ${last.length}`}.` }; }
  const nth = last.length && t.match(/^(?:play|start) (?:the |number |song )*(first|second|third|fourth|fifth|last|\d+)(?:st|nd|rd|th)?(?: one| song)?$/)?.[1];
  if (nth) { const i = (NUMBERS[nth] ?? Number(nth)) - 1; if (!last[i]) return { say: `The list has ${count(last.length, "song")}.` }; playSongs(last, i); return { say: `Playing "${last[i].title}" by ${last[i].artist}.` }; }
  if (more && /^(more|show( me)? more|something else|others?|another( one)?|again|different ones?|next ones)$/.test(t)) return more();

  const again = async (make) => { const out = await make(); more = make; return out; };

  // What's kept in this browser.
  if (/\b(my|mine)\b|\b(have i|did i|do i|ive|i have)\b/.test(t) && !/\b(recommend|suggest|based on|for my)\b/.test(t)) return aboutLibrary(t);
  const own = store.playlists().find((p) => plain(p.name).length > 2 && new RegExp(`^(play|open|show|start|whats in|whats on|what is in|what songs are in)( me)?( the)? ${plain(p.name).replace(/[$]/g, "\\$&")}( playlist)?$`).test(t));
  if (own) return aboutLibrary(t);

  // Recommendations.
  const alike = text.match(/\b(?:songs?|music|artists?|something|anything|more|stuff|sounds?)\s+(?:that(?:'s| is| are)?\s+)?(?:similar to|(?:that )?sounds? like|like)\s+(.+?)[?.!]*$/i)?.[1] ?? text.match(/^\s*(?:similar to|like)\s+(.+?)[?.!]*$/i)?.[1];
  if (alike && !/^(that|this|it|them|these|me)$/i.test(alike)) return again(() => like(alike, country));
  if (/\b(lyrics|goes|words are)\b/.test(t)) return { say: "I can't search by lyrics. Try the title or the artist, or hum it once humming is switched on." };
  if (/\b(charts?|popular|trending|top songs|hits right now|new music)\b/.test(t)) return again(async () => { const { songs } = await topSongs(country); if (start) playSongs(songs); return list("The most played songs right now:", songs, { name: "Popular now" }); });
  const rest = text.trim().replace(/[?.!]+$/, "").replace(/^(?:(?:please|can you|could you|would you|i want to|i want|i'd like to|id like to|i'm looking for|im looking for|looking for|let me|help me)\s+)*(?:(?:find|search(?: for)?|look up|play|start|put on|show|hear|listen to|get|give)\s+)?(?:me\s+)?(?:(?:some|any|a few|the)\s+)?(?:(?:songs?|music|tracks?|something)\s+(?:by|from|called|named)\s+)?/i, "").replace(/^(?:the song|the artist|a song called)\s+/i, "").trim();
  const exact = rest && plain(rest).split(" ").length <= 4 && !/^(jazz|pop|rock|country|soul|funk|metal|blues|folk|house|disco|punk)$/.test(plain(rest)) ? (await artistNames().catch(() => [])).find(([n]) => plain(n) === plain(rest)) : null;
  if (exact) return again(() => find(rest, country, start));
  const asks = /\b(recommend|suggest|suggestion|music|songs?|something|playlist|mood|vibes?|feel(ing)?|for (a|my|the|studying|sleep\w*|work\w*)|some|im)\b/.test(t);
  const words = plain(rest).split(" ").length, [test, style] = (!/\bby\b/.test(t) && MOODS.find(([test]) => test.test(t))) || [];
  const only = style && !plain(rest).replace(test, "").replace(/\b(music|songs?|classics?|hits|beats|playlist)\b/g, "").trim(); // "house", but not "House of Pain"
  if (style && (asks || only)) return again(() => mood(style, country, start));
  if (/\b(recommend|suggest|suggestions?|surprise|what should i|something (new|good)|based on|bored)\b/.test(t) || (asks && !rest)) return again(async () => { const out = await forMe(country); if (start && out.songs?.length) playSongs(out.songs); return out; });
  if (rest && words <= 10) return find(rest, country, start);
  return { say: `I didn't get that. ${HELP}` };
}
