# Listen

Names the song playing nearby, or guesses the tune you hum. To rename it, change `APP_NAME` in `.env`; the animated logo follows.

## Run it on Windows

1. Install [Python](https://www.python.org/downloads/) 3.11 or newer if you don't have it.
2. Extract the zip first (right-click it, then "Extract Here" or "Extract All"). It can't run from inside the zip.
3. Open the app's folder and double-click `start.bat`. The first run sets everything up, then opens http://localhost:8000.

## Use it on your phone

Phone browsers only allow the microphone on `https://` pages.

1. Install the free tunnel program once: `winget install --id Cloudflare.cloudflared` (no account).
2. With `start.bat` running, double-click `phone.bat` and open the `https://….trycloudflare.com` address on your phone.

The address changes each time. Anyone who has it can use your app, and your lookups, until you close the window.
Clips from the phone pass through Cloudflare on their way to your PC.

## Which services are used

| Mode | Service | Account |
| --- | --- | --- |
| Song playing | Your own music folder first, then AudD | None: AudD's public `test` token allows about 10 lookups a day |
| Humming | Listen's own tune matcher, about 14,000 mostly pop songs | None. ACRCloud goes first if its three keys are in `.env` |

When you add ACRCloud, turn on both audio engines, "Recorded Audio" and third-party IDs in its project settings.
Restart `start.bat` after changing `.env`.

### How well humming works

Measured on 13 seconds or less from real people, against the whole collection:

| Recordings | Right song first | In the top five |
| --- | --- | --- |
| Singing, song is in the collection (79) | 65% | 71% |
| Humming, that part of the song is in the collection (81) | 68% | 77% |
| Singing, any song (118) | 43% | 48% |
| Humming, song is in the collection but often another part of it (214) | 51% | 57% |

Singing is MTG-QBH (CC BY 4.0), humming is CHAD-Hummings (CC BY-NC 4.0). Scores of 60% or more were right 117 times out of 122.
Whistling hasn't been measured.

`app/melodies.npz` may only be used non-commercially: see `app/melodies-LICENSE.md`. To rebuild it, see `app/build_melodies.py`.

## Put it on Vercel

1. Import the GitHub repository at https://vercel.com/new.
2. Press Deploy. No settings are needed. Keys from `.env.example` can be added later under Environment Variables.
3. Open the address. Vercel gives you an https address that works on your phone without `phone.bat`.

Anyone with the address can use the app and its daily lookups. To limit that, add `APP_PASSCODE` under Environment Variables and redeploy.
The music folder matcher works only on your PC.
The daily cap is approximate there, because Vercel may run several copies of the app, each with its own count.

## Accounts (optional)

People can sign in with Google or a code sent to their email, so their library, playlists, likes, thumbs, history and lyrics follow them
between devices. It's off until `DATABASE_URL` (Postgres, such as Neon's free plan) is set, with `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`,
`MAIL_ADDRESS` and `MAIL_PASSWORD`, or all four. Register `https://YOUR-SITE/api/account/back` as the redirect address at Google. The tables
are made on first use. There are no passwords. Email addresses are stored only for people who sign in by email. Codes work for 10 minutes and
5 tries, in the browser that asked; how many are sent per address, network and day is limited (`app/accounts.py`, `app/mail.py`, `static/sync.js`).
To test, set `TEST_DATABASE_URL` to an empty Postgres database.

## Recognise your own music offline

    .venv\Scripts\python -m app.add_music "C:\path\to\music"

It reads mp3, flac, ogg and wav. Run it again after adding songs. It recognises only the same recording, not covers.

## What's in the app

- **Listen:** one big button. Finds a playing song, or guesses a hummed, sung or whistled one.
- **Song page:** cover, 30-second preview, album, year, genre, length, links to Spotify, YouTube and Apple Music, sharing, and more by the artist.
- **Library:** every song you find, with favorites, search, sorting and a downloadable list.
- **Discover:** suggestions from the songs you like, find and preview (a like counts most). They come from the same artists and
  the charts of the same styles. With none yet, it shows popular picks. The choosing happens in your browser.
- **History:** a Library tab with every song played, its date and time (the last 5,000 plays, kept in the browser).
- **Chat:** ask for music, or about your library, playlists and history. It runs in the browser (`static/brain.js`) and understands set
  kinds of requests. No AI service is used.
- **Thumbs up and down:** in the player, on song pages, in every song's menu and beside the picks in Discover. They steer Discover and
  the mixes made for you, using artists, styles and the niche lists in `static/mixes.json`. A song with a thumb down isn't suggested again.
- **Suggested playlists:** Discover makes mixes from your library, playlists, plays and searches, and has a set for genres, moods and
  niches (`static/mixes.json`: Apple chart numbers or lists of artists). They change daily, use no YouTube lookups until played, and
  one button adds a whole one to your playlists.
- **Playlists:** make them in the Library, or from the three dots next to any song. Edit, reorder, shuffle and queue songs.
- **Instrumentals:** finds an existing version without vocals on YouTube and plays it. Uses one YouTube search. If there's none, it says so.
- **Profiles and sharing:** signed-in people can pick a username and picture, look at each other's library and playlists, and share copies of songs and playlists, which land under Library, Playlists, Shared with you. Nothing shows before a username is picked, and a private profile shows only the username and picture. History, favorites, thumbs, pasted words, email and Google names are never given out (`app/people.py`, `static/people.js`). People can block and report; reports land in the owner's suggestion list.
- **Friends:** send a friend request from People search or someone's page (`app/friends.py`); accepting makes both follow each other, which is what friends are. People can also be followed without asking. Chat has a Friends tab with both lists, which nobody else can see. Blocking ends it both ways.
- **Between friends:** join a friend's listening session from the Friends tab (the host can hide it), emoji reactions in a session, songs friends added lately in Discover, and a music match on a friend's page (`compare` in `app/people.py`).
- **Podcasts:** top shows, topics and search from Apple's free directory, in Discover (`static/podcasts.js`, `app/catalog.py`). Episodes play from each show's own host, so `media-src` allows any https address. Followed shows sync with the account; the place in an episode stays on the device.
- **With another app open:** previews, podcasts and music files carry on. A person's own video goes on as sound on a phone (`asSound` in `static/player.js`). YouTube's rules don't allow unseen playing, so it pauses, goes on when they're back, and has a button to open it in YouTube's app. iPhone home screen apps have no picture in picture (WebKit bug 303885).
- **Own files:** video and music files added in the Library are kept in the browser (IndexedDB) and never uploaded (`static/files.js`). They aren't in history, playlists, accounts or sessions.
- **Splitting a song:** one of your own files can be separated into vocals, drums, bass and the other instruments (`static/stems.js`, `static/splitter.js`), with switches, volumes and saving. It runs in the browser, so files aren't uploaded: Deezer's Spleeter networks, stored as 8-bit numbers, with ONNX Runtime Web. Those files are in `public/split/1` (about 50 MB, licenses beside them). Vercel serves that folder directly; if a file in it changes, use a new number, because browsers keep the old ones.
- **Messages:** one-to-one chats with words, songs and invitations to listen together (`app/messages.py`, `static/messages.js`). You can write first to people you follow. If they don't follow you back, it arrives as a request with at most 3 messages until they accept or answer. Messages can get an emoji reaction. An open chat checks for news every 4 seconds, then slower; the rest of the app once a minute while it's used.
- **Notifications:** new messages in an open chat also reach phones and computers while Listen is closed (`app/push.py`, `static/notify.js`, `static/sw.js`), after someone turns them on per device. It's standard Web Push: encrypted for one browser, free, no account or key to set up. The signing key is made on first use and kept in the database table `server_keys`. iPhones need iOS 16.4 and Listen on the home screen.
- **Playlists made together:** one online list that up to 20 friends add songs to (`app/groups.py`, `static/groups.js`). The maker picks the people, from friends only.
- **Listening together:** up to 10 signed-in people hear the same spot of the same list, each in their own player. The server keeps the song, the place in it and since when; devices check in every 3 seconds (5 alone, 15 after a long pause) and correct themselves (`app/together.py`, `static/together.js`). One device looks up the YouTube video for everyone. Apple Music's player can't be steered, so sessions use YouTube or previews.
- **Suggestions:** a box in Settings that anyone can use. They are stored in the accounts database without a name, limited per place and per day. Only a user with `owner` set to true in the `users` table sees the list.
- **Lyrics:** shows the words of the song that's playing in one of five animations, in time with it. You add the words once per song (plain, a timed .lrc file, or a transcript copied from YouTube, times included)
  and they stay in your browser. Timing starts as a guess; press the line you hear to line it up, or tap along. Showing lyrics automatically needs a license,
  so a licensed service would go in `static/words.js`. A song without words can switch to its lyric video on YouTube.
- **Import:** the Library has a page with the steps for getting your data from Spotify or Apple Music. It reads their download (the zip as it is), an iTunes or
  Music library file, or a CSV of songs, in the browser only (`static/readfiles.js`). It shows what's inside before adding, lists what was left out, and can be undone.
  Importing the same playlist again only adds new songs. Covers fill in slowly for the songs on screen.
- **Add by link:** paste a YouTube link in Search, in the Library, while making a playlist, or in a playlist's search box, and the song is saved with its title, artist and
  cover. It then plays that exact video.
- **Player:** on laptops it collapses into a small card and opens again. Like the song or add it to a playlist while it plays. An autoplay switch decides if the next song starts by itself. It plays any list with 30 second previews, full songs in YouTube's own player, or Apple Music's own player (full songs
  for subscribers who sign in there). For automatic YouTube matches, set `YOUTUBE_API_KEY` (free, 100 song searches a day).
  Songs with no video play their preview instead. Without a key, paste a song's YouTube link once and it's remembered. YouTube's rules: its video stays visible and uncovered.
- **Artists and albums:** press an artist's or album's name anywhere to see their songs, albums, EPs and singles.
- **Covers play, text opens:** press a cover to play it and what follows, or its title to open its page.
- **Light and dark:** the button at the top right, on every screen.
- **Charts:** the 50 most played songs in 24 countries. **Search:** look up songs, artists or albums by name, with suggestions as you type.
- **Updates:** Settings has a button that loads the newest version, also in the home screen app. Coming back to the app checks by itself.
- **Settings:** light or dark, which music service opens first, keep trying, vibration, and adding the app to your home screen.

Details, previews, charts and search come from Apple's free catalogue, which needs no key.

## Privacy

The microphone is on only between pressing the button and the end of the countdown. The clip stays in memory,
is matched, and is dropped. Hummed clips are matched on the server itself; playing songs go to the recognition service. If sending fails, the page holds the clip in memory until you send it
again, record again or close it. The library and settings live in your browser. Titles, artists and search words go to
Apple's catalogue, but never audio.

## Tests

    .venv\Scripts\python -m pip install -r requirements-dev.txt
    .venv\Scripts\python -m playwright install chromium
    .venv\Scripts\python -m pytest              everything, with no outside lookups
    .venv\Scripts\python -m pytest -m live -s   sends the saved clips to the real services

## Where things are

- `app/recognizers/base.py` is the interface. Each service is one file beside it, listed in `__init__.py`.
- `app/main.py` receives the clip and tries the services in order.
- `static/names.json` is the list of artist names and Apple numbers behind instant search suggestions. `app/catalog.py` gets song details, artists, albums, charts and search results. `app/youtube.py` finds videos and
  `static/player.js` plays lists. `static/discover.js` chooses the suggestions.
- `static/` is the page: `app.js` runs the listen screen, `song.js` the song page, `views.js` the other screens, `store.js` saves, `recorder.js` records, `logo.js` animates the name.
