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
| Humming | ACRCloud | Needs one. Humming stays off until its three keys are in `.env` |

When you add ACRCloud, turn on both audio engines, "Recorded Audio" and third-party IDs in its project settings.
Restart `start.bat` after changing `.env`.

## Put it on Vercel

1. Import the GitHub repository at https://vercel.com/new.
2. Press Deploy. No settings are needed. Keys from `.env.example` can be added later under Environment Variables.
3. Open the address. Vercel gives you an https address that works on your phone without `phone.bat`.

Anyone with the address can use the app and its daily lookups. To limit that, add `APP_PASSCODE` under Environment Variables and redeploy.
The music folder matcher works only on your PC.
The daily cap is approximate there, because Vercel may run several copies of the app, each with its own count.

## Recognise your own music offline

    .venv\Scripts\python -m app.add_music "C:\path\to\music"

It reads mp3, flac, ogg and wav. Run it again after adding songs. It recognises only the same recording, not covers.

## Privacy

The microphone is on only between pressing the button and the end of the countdown. The clip stays in memory,
goes to the recognition service, and is dropped. History lives in your browser. To find missing album art, the server sends the title and
artist (never audio) to Apple's iTunes Search; set `ARTWORK_LOOKUP=off` to stop that.

## Tests

    .venv\Scripts\python -m pip install -r requirements-dev.txt
    .venv\Scripts\python -m playwright install chromium
    .venv\Scripts\python -m pytest              everything, with no outside lookups
    .venv\Scripts\python -m pytest -m live -s   sends the saved clips to the real services

## Where things are

- `app/recognizers/base.py` is the interface. Each service is one file beside it, listed in `__init__.py`.
- `app/main.py` receives the clip and tries the services in order.
- `static/` is the page: `recorder.js` records, `history.js` saves, `app.js` draws the screen.
