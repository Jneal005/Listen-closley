// The logo is the app's name set in a variable font. Each letter can swell and
// thin like a sound level, and the dot of the "i" is a ball that hops along the word.
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let host, letters = [], dot = null;

export function mountLogo(element, name) {
  host = element;
  host.setAttribute("aria-label", name);
  letters = [...name].map((ch) => {
    const span = document.createElement("span");
    span.setAttribute("aria-hidden", "true");
    // A hidden copy holds each letter's width, so the word doesn't jump about.
    span.dataset.ch = ch === " " ? "\u00a0" : ch;
    const face = document.createElement("i");
    face.textContent = span.dataset.ch;
    span.append(face);
    return span;
  });
  const home = letters.find((l) => l.dataset.ch === "i");
  dot = null;
  if (home) {
    home.dataset.ch = home.firstChild.textContent = "\u0131"; // i without its dot
    dot = document.createElement("b");
    home.append(dot);
  }
  // Pressing it leads to the main screen, and plays the animation from the start.
  const link = document.createElement("a");
  link.href = "#listen";
  link.draggable = false;
  link.setAttribute("aria-label", `${name}, go to the main screen`);
  link.append(...letters);
  link.onclick = () => { playLogo(); scrollTo({ top: 0, behavior: calm.matches ? "auto" : "smooth" }); };
  host.replaceChildren(link);
  document.fonts.ready.then(playLogo);
}

// The ball enters at the last letter and hops back to its place on the "i".
export function playLogo() {
  if (calm.matches || !host || document.body.dataset.state === "recording") return;
  for (const a of host.getAnimations({ subtree: true })) if (!(a instanceof CSSTransition)) a.cancel(); // pressed again before it ended
  const beat = 170, home = dot ? letters.indexOf(dot.parentElement) : 0;
  const route = letters.slice(home).reverse();
  route.forEach((letter, k) => {
    letter.firstChild.animate(
      [{ fontWeight: 700, transform: "none" }, { fontWeight: 300, transform: "scaleY(.84)", offset: 0.25 }, { fontWeight: 800, transform: "scaleY(1.1)", offset: 0.6 }, { fontWeight: 700, transform: "none" }],
      { duration: 520, delay: (k + 1) * beat, easing: "ease-out" });
  });
  if (!dot) return;
  const size = parseFloat(getComputedStyle(host).fontSize), at = (l) => l.offsetLeft + l.offsetWidth / 2 - (letters[home].offsetLeft + letters[home].offsetWidth / 2);
  const frames = [{ transform: `translate(${at(route[0]) + size * 0.5}px, ${-size}px)`, opacity: 0, easing: "ease-in" }];
  route.forEach((letter, k) => {
    frames.push({ transform: `translate(${at(letter)}px, 0) scale(1.2, .75)`, opacity: 1, easing: "ease-out" });
    if (route[k + 1]) frames.push({ transform: `translate(${(at(letter) + at(route[k + 1])) / 2}px, ${-size * 0.3}px)`, opacity: 1, easing: "ease-in" });
  });
  frames.push({ transform: `translate(0, ${-size * 0.16}px)`, opacity: 1, easing: "ease-in" }, { transform: "none", opacity: 1 });
  dot.animate(frames, { duration: beat * (route.length + 1), fill: "backwards" });
}

// While recording, the sound runs through the word. Pass null to rest.
export function feedLogo(levels) {
  if (!host || calm.matches) return;
  letters.forEach((letter, i) => {
    const v = levels ? levels[levels.length - 1 - (letters.length - 1 - i) * 2] : null;
    letter.firstChild.style.fontWeight = v == null ? "" : Math.round(250 + 550 * v);
    letter.firstChild.style.transform = v == null ? "" : `scaleY(${(0.86 + 0.26 * v).toFixed(3)})`;
  });
  if (dot) dot.style.transform = levels ? `translateY(${(-0.24 * levels[levels.length - 1]).toFixed(3)}em)` : "";
}
