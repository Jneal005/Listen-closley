"""Builds demo/index.html, a self-contained page with the matcher inside it.
Run: python demo/build.py  (needs ffmpeg)"""
import base64
import json
import re
import subprocess
from pathlib import Path

HERE = Path(__file__).parent
STATIC, LIB = HERE.parent / "static", HERE.parent / "tests" / "library"
SONGS = [("lets-go-fishin", 12, "Let's Go Fishin'", "Karissa Hobbs"), ("vibe-ace", 5, "Vibe Ace", "Kevin MacLeod"),
         ("sugar-plum", 5, "Dance of the Sugar Plum Fairy", "Kevin MacLeod"), ("hungarian-dance", 2, "Hungarian Dance No. 5", "US Army Strings")]


def b64(data): return base64.b64encode(data).decode()


def module(path):
    text = path.read_text()
    text = re.sub(r"^import .*\n", "", text, flags=re.M)
    return re.sub(r"^export ", "", text, flags=re.M)


samples = []
for name, start, title, artist in SONGS:
    mp3 = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(start), "-t", "40", "-i", LIB / f"{name}.ogg", "-vn", "-map_metadata", "-1",
                          "-ac", "1", "-b:a", "56k", "-f", "mp3", "-"], capture_output=True, check=True).stdout
    samples.append({"id": name, "title": title, "artist": artist, "mp3": b64(mp3)})

css = (STATIC / "style.css").read_text().replace("url(font.woff2)", f"url(data:font/woff2;base64,{b64((STATIC / 'font.woff2').read_bytes())})")
dark = re.search(r"@media \(prefers-color-scheme: dark\) \{\s*:root \{(.*?)\}\s*\}", css, re.S)
css = css.replace(dark[0], f"@media (prefers-color-scheme: dark) {{ :root:not([data-theme=light]) {{{dark[1]}}} }}\n:root[data-theme=dark] {{{dark[1]}}}")
css += (HERE / "extra.css").read_text()
icon = "data:image/svg+xml;base64," + b64((STATIC / "icon.svg").read_bytes())

html = (STATIC / "index.html").read_text()
html = html.replace("<title>Song finder</title>", """<title>Listen test page</title>
<meta name="claude:search" content="A song identification test page. Press a large button, the page listens through the microphone for ten seconds and names the song if it is in its list of known songs. Four free sample songs are included and you can add your own files. Bold coral button with sound-level bars.">""")
html = re.sub(r'<link rel="stylesheet".*\n<script.*\n', lambda _: f"<style>\n{css}\n</style>\n", html)
html = html.replace("icon.svg", icon)
html = html.replace('    <section class="history"', (HERE / "known.html").read_text() + '    <section class="history"')
history = "const history = (() => {\n" + module(STATIC / "history.js") + "\nreturn { all, save, add, remove };\n})();"
scripts = "\n".join([f"self.WORKLET_URL = URL.createObjectURL(new Blob([{json.dumps((STATIC / 'worklet.js').read_text())}], {{ type: 'text/javascript' }}));",
                     module(STATIC / "recorder.js"), history, (HERE / "matcher.js").read_text(), (HERE / "api.js").read_text(), module(STATIC / "logo.js"), module(STATIC / "app.js")])
data = json.dumps(samples).replace("<", "\\u003c")
html = html.replace("</body>", f'<script type="application/json" id="samples">{data}</script>\n<script type="module">\n{scripts}\n</script>\n</body>')
(HERE / "index.html").write_text(html)
print(f"{len(html) / 1e6:.1f} MB")
