// The listen button: a lit, slowly turning ball with sound going round it.
// Everything is a point in 3D, tilted towards the viewer and projected onto a flat
// canvas. What is behind the ball is drawn first, then the ball, then what is in front.
// Playing songs show as bars standing in a ring; humming shows as flowing tune lines.
const TILT = 0.36, EYE = 7, SIN = Math.sin(TILT), COS = Math.cos(TILT);
const BARS = 64, STEPS = 180, TURN = Math.PI * 2;

// Dots spread evenly over the ball, so you can see it turn.
const DOTS = Array.from({ length: 260 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 260, around = i * Math.PI * (3 - Math.sqrt(5)), r = Math.sqrt(1 - y * y);
  return [Math.cos(around) * r, y, Math.sin(around) * r];
});

function project([x, y, z]) {
  const depth = z * COS + y * SIN, near = EYE / (EYE - depth);
  return { x: x * near, y: (z * SIN - y * COS) * near, depth, near };
}

const eased = new Array(17).fill(0);
let swell = 0;

/** levels: loudness from 0 to 1, newest last. time: seconds of movement so far. */
export function drawSphere(canvas, { mode, state, levels, time, ease }) {
  const box = canvas.clientWidth;
  if (!box) return;
  const dpr = Math.min(devicePixelRatio || 1, 2), w = Math.round(box * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const g = canvas.getContext("2d"), css = getComputedStyle(document.body), color = (name) => css.getPropertyValue(name).trim();
  const live = state === "recording", busy = state === "sending" || state === "opening";
  levels.forEach((v, i) => { eased[i] += (v - eased[i]) * ease; });
  swell += ((live ? levels.at(-1) : 0) - swell) * ease;

  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, w, h);
  g.translate(w / 2, h / 2);
  const unit = (canvas.parentElement.clientWidth * dpr) / 2, R = 0.94 + 0.06 * swell + (live ? 0 : 0.012 * Math.sin(time * 1.4));
  g.scale(unit, unit);

  // Sound leaves the front and travels round both sides to the back.
  const loud = (angle) => {
    const away = Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle))) / Math.PI;
    if (busy) return 0.18 + 0.6 * Math.max(0, Math.cos(angle - time * 3.2)) ** 6;
    if (live) {
      const at = (1 - away) * (eased.length - 1), i = Math.floor(at);
      return 0.06 + 0.94 * (eased[i] + ((eased[i + 1] ?? eased[i]) - eased[i]) * (at - i));
    }
    if (mode === "hum") return 0.42 + 0.14 * Math.sin(angle * 2 + time * 0.6);
    return 0.2 + 0.5 * (Math.sin(angle * 3 + time * 0.7) * Math.cos(angle * 5 - time * 0.45)) ** 2;
  };

  const strokes = [];
  const line = (from, to, width, strength, cap = "round") => {
    const a = project(from), b = project(to), depth = (a.depth + b.depth) / 2;
    strokes.push({ a, b, depth, cap, width: width * a.near, alpha: strength * (0.62 + 0.27 * depth) });
  };
  const ring = (radius, width, strength, height) => {
    let before = null;
    for (let i = 0; i <= STEPS; i++) {
      const a = (i / STEPS) * TURN, p = [Math.sin(a) * radius, height(a), Math.cos(a) * radius];
      if (before) line(before, p, width, strength, "butt"); // round ends would overlap into beads
      before = p;
    }
  };
  if (mode === "listen") {
    for (let i = 0; i < BARS; i++) {
      const a = (i / BARS) * TURN + time * 0.12, tall = 0.02 + 0.24 * loud(a), x = Math.sin(a) * 1.3, z = Math.cos(a) * 1.3;
      line([x, -tall, z], [x, tall, z], 0.04, 1);
    }
    ring(1.52, 0.012, 0.55, (a) => 0.09 * loud(a) * Math.sin(a * 14 - time * 2));
  } else {
    [[1.26, 0.045, 1], [1.4, 0.022, 0.7], [1.53, 0.012, 0.5]].forEach(([radius, width, strength], k) =>
      ring(radius, width, strength, (a) => 0.3 * loud(a) * Math.sin(a * 5 - time * 1.6 - k * 0.7)));
  }
  strokes.sort((p, q) => p.depth - q.depth);
  const paint = (list) => {
    g.strokeStyle = color("--ink");
    for (const { a, b, cap, width, alpha } of list) {
      g.lineCap = cap;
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
  shadow.addColorStop(0, "rgba(0,0,0,.3)"); shadow.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = shadow; g.beginPath(); g.arc(0, 0, 0.95, 0, TURN); g.fill();
  g.restore();

  paint(strokes.filter((s) => s.depth < 0));

  // The ball: its color, then light from the upper left and shade at the lower right.
  g.save();
  g.beginPath(); g.arc(0, 0, R, 0, TURN);
  g.fillStyle = color("--accent"); g.fill();
  g.clip();
  const wash = (x, y, r0, r1, stops) => {
    const fill = g.createRadialGradient(x * R, y * R, r0 * R, x * R, y * R, r1 * R);
    for (const [at, c] of stops) fill.addColorStop(at, c);
    g.fillStyle = fill; g.fillRect(-R, -R, 2 * R, 2 * R);
  };
  wash(-0.36, -0.42, 0, 1.75, [[0, "rgba(255,255,255,.42)"], [0.32, "rgba(255,255,255,.08)"], [0.5, "rgba(60,8,30,0)"], [0.8, "rgba(60,8,30,.32)"], [1, "rgba(40,4,24,.62)"]]);
  g.fillStyle = color("--on");
  const spin = time * 0.22, c = Math.cos(spin), s = Math.sin(spin);
  for (const [x, y, z] of DOTS) {
    const p = project([x * c + z * s, y, z * c - x * s]);
    if (p.depth < 0) continue;
    g.globalAlpha = 0.34 * (1 - p.depth) ** 0.8; // faint in the middle, where the words are
    g.beginPath(); g.arc((p.x / p.near) * R, (p.y / p.near) * R, 0.013 * (0.5 + p.depth), 0, TURN); g.fill();
  }
  g.globalAlpha = 1;
  wash(0.3, 0.36, 0.98, 1.5, [[0, "rgba(255,255,255,0)"], [1, "rgba(255,255,255,.3)"]]);
  wash(-0.42, -0.56, 0, 0.3, [[0, "rgba(255,255,255,.75)"], [1, "rgba(255,255,255,0)"]]);
  g.restore();

  paint(strokes.filter((s) => s.depth >= 0));
}
