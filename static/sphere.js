// The listen button: a turning glass ball with a ring of sound waves revolving round it.
// Everything is a point in 3D, tilted towards the viewer and projected onto a flat
// canvas. What is behind the ball is drawn first and shows through the glass.
const TILT = 0.3, EYE = 7, SIN = Math.sin(TILT), COS = Math.cos(TILT);
const BARS = 60, TURN = Math.PI * 2;

// Dots spread evenly over the ball, so you can see it turn.
const DOTS = Array.from({ length: 260 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 260, around = i * Math.PI * (3 - Math.sqrt(5)), r = Math.sqrt(1 - y * y);
  return [Math.cos(around) * r, y, Math.sin(around) * r];
});

function project([x, y, z]) {
  const depth = z * COS + y * SIN, near = EYE / (EYE - depth);
  return { x: x * near, y: (z * SIN - y * COS) * near, depth, near };
}

// The ring of bars leans a little and swings round.
const LEAN = 0.12, SPEED = 0.2;
const orbit = (time) => {
  const cl = Math.cos(LEAN), sl = Math.sin(LEAN), ct = Math.cos(time * SPEED), st = Math.sin(time * SPEED);
  return ([x, y, z]) => { const y1 = y * cl - z * sl, z1 = y * sl + z * cl; return [x * ct + z1 * st, y1, z1 * ct - x * st]; };
};

const kept = new WeakMap(); // each sphere follows its own sound

// The song's picture, standing inside the ball.
function drawCover(g, { image, letter }, side, accent, ink) {
  const h = side / 2, r = side * 0.09;
  g.save();
  g.beginPath(); g.moveTo(-h + r, -h);
  for (const [x1, y1, x2, y2] of [[h, -h, h, h], [h, h, -h, h], [-h, h, -h, -h], [-h, -h, h, -h]]) g.arcTo(x1, y1, x2, y2, r);
  g.closePath(); g.clip();
  g.fillStyle = accent; g.fillRect(-h, -h, side, side);
  if (image?.naturalWidth) {
    const { naturalWidth: w, naturalHeight: t } = image, s = Math.min(w, t);
    g.drawImage(image, (w - s) / 2, (t - s) / 2, s, s, -h, -h, side, side);
  } else {
    g.fillStyle = ink; g.font = "750 100px system-ui, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    g.scale(side / 220, side / 220); g.fillText(letter, 0, 6);
  }
  g.restore();
}

/** cover: { image, letter } to show a picture inside. levels: loudness from 0 to 1, newest last. time: seconds of movement so far. */
export function drawSphere(canvas, { mode, state, levels, time, ease, cover }) {
  const box = canvas.clientWidth;
  if (!box) return;
  const dpr = Math.min(devicePixelRatio || 1, 2), w = Math.round(box * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const g = canvas.getContext("2d"), css = getComputedStyle(document.body), color = (name) => css.getPropertyValue(name).trim();
  const mine = kept.get(canvas) ?? { eased: new Array(17).fill(0), swell: 0 }, { eased } = mine;
  kept.set(canvas, mine);
  const live = state === "recording", busy = state === "sending" || state === "opening";
  levels.forEach((v, i) => { eased[i] += (v - eased[i]) * ease; });
  const swell = (mine.swell += ((live ? levels.at(-1) : 0) - mine.swell) * ease);

  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, w, h);
  g.translate(w / 2, h / 2);
  const unit = (canvas.parentElement.clientWidth * dpr) / 2, R = (cover ? 0.93 + 0.08 * swell : 0.94 + 0.06 * swell) + (live ? 0 : 0.012 * Math.sin(time * 1.4));
  g.scale(unit, unit);

  // Sound leaves the front and travels round both sides to the back.
  const loud = (angle) => {
    const away = Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle))) / Math.PI;
    if (busy) return 0.18 + 0.6 * Math.max(0, Math.cos(angle - time * 3.2)) ** 6;
    if (live) {
      const at = (1 - away) * (eased.length - 1), i = Math.floor(at);
      return 0.06 + 0.94 * (eased[i] + ((eased[i + 1] ?? eased[i]) - eased[i]) * (at - i));
    }
    if (mode === "hum") return 0.3 + 0.24 * Math.sin(angle * 4 - time * 0.9);
    return 0.2 + 0.5 * (Math.sin(angle * 3 + time * 0.7) * Math.cos(angle * 5 - time * 0.45)) ** 2;
  };

  const strokes = [];
  const line = (from, to, width, strength) => {
    const a = project(from), b = project(to), depth = (a.depth + b.depth) / 2;
    // Waves thin out where they pass in front of the words.
    const words = depth > 0 ? Math.min(1, Math.max(0.1, (((a.x + b.x) / 1.7) ** 2 + ((a.y + b.y) / 0.9) ** 2) ** 1.5)) : 1;
    strokes.push({ a, b, depth, width: width * a.near, alpha: strength * words * (0.6 + 0.28 * depth) });
  };
  const place = orbit(time);
  for (let i = 0; i < BARS; i++) {
    const a = (i / BARS) * TURN, tall = 0.02 + 0.2 * loud(a), x = Math.sin(a) * 1.22, z = Math.cos(a) * 1.22;
    line(place([x, -tall, z]), place([x, tall, z]), 0.034, 1);
  }
  strokes.sort((p, q) => p.depth - q.depth);
  const paint = (list) => {
    g.strokeStyle = color("--ink"); g.lineCap = "round";
    for (const { a, b, width, alpha } of list) {
      g.globalAlpha = Math.max(0.12, Math.min(1, alpha));
      g.lineWidth = width;
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
    }
    g.globalAlpha = 1;
  };

  // The shadow it casts below.
  g.save();
  g.translate(0, 1.13); g.scale(1, 0.13);
  const shadow = g.createRadialGradient(0, 0, 0, 0, 0, 0.95);
  shadow.addColorStop(0, "rgba(0,0,0,.16)"); shadow.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = shadow; g.beginPath(); g.arc(0, 0, 0.95, 0, TURN); g.fill();
  g.restore();

  paint(strokes.filter((s) => s.depth < 0));

  // Clear glass: a light tint, color gathering at the rim, a glow low down and a glint up high.
  g.save();
  g.beginPath(); g.arc(0, 0, R, 0, TURN); g.clip();
  const wash = (x, y, r0, r1, stops, alpha = 1) => {
    const fill = g.createRadialGradient(x * R, y * R, r0 * R, x * R, y * R, r1 * R);
    for (const [at, c] of stops) fill.addColorStop(at, c);
    g.globalAlpha = alpha; g.fillStyle = fill; g.fillRect(-R, -R, 2 * R, 2 * R);
    g.globalAlpha = 1;
  };
  const accent = color("--accent"), none = "rgba(255,255,255,0)";
  g.globalAlpha = 0.16; g.fillStyle = accent; g.fillRect(-R, -R, 2 * R, 2 * R);
  g.save(); // the rim: the same color, stronger towards the edge
  for (const [r, alpha] of [[0.97, 0.3], [0.9, 0.2], [0.8, 0.14], [0.68, 0.1]]) {
    g.globalAlpha = alpha;
    const rim = g.createRadialGradient(0, 0, r * R * 0.8, 0, 0, R);
    rim.addColorStop(0, `${accent}00`); rim.addColorStop(1, accent);
    g.fillStyle = rim; g.fillRect(-R, -R, 2 * R, 2 * R);
  }
  g.restore();
  const spin = time * 0.22, c = Math.cos(spin), s = Math.sin(spin);
  g.fillStyle = accent;
  const dots = (front) => { for (const [x, y, z] of DOTS) {
    const p = project([x * c + z * s, y, z * c - x * s]), near = p.depth > 0;
    if (cover && near !== front) continue;
    g.globalAlpha = (near ? (cover ? 0.4 : 0.75) : 0.35) * (1 - Math.abs(p.depth)) ** 0.7;
    g.beginPath(); g.arc((p.x / p.near) * R, (p.y / p.near) * R, 0.014 * (1 + 0.35 * p.depth), 0, TURN); g.fill();
  } };
  dots(false); // on both sides of the glass, and of the picture
  g.globalAlpha = 1;
  if (cover) { drawCover(g, cover, 1.32 * R * (0.97 + 0.03 * swell), accent, color("--on")); g.fillStyle = accent; g.globalAlpha = 1; dots(true); g.globalAlpha = 1; }
  if (!cover) wash(0.34, 0.5, 0, 0.75, [[0, "rgba(255,255,255,.3)"], [1, none]]);
  wash(...(cover ? [-0.5, -0.68, 0, 0.26] : [-0.42, -0.56, 0, 0.34]), [[0, "rgba(255,255,255,.85)"], [0.35, "rgba(255,255,255,.3)"], [1, none]]);
  g.restore();
  g.strokeStyle = accent; g.lineWidth = 0.018; g.globalAlpha = 0.9;
  g.beginPath(); g.arc(0, 0, R - 0.009, 0, TURN); g.stroke();
  g.globalAlpha = 1;

  paint(strokes.filter((s) => s.depth >= 0));
}
