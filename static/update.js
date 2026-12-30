// Notices when a newer Listen is online and loads it. Nothing reloads until the person presses the button.
import { el, button, toast } from "./ui.js";
import { loadConfig } from "./api.js";

const EVERY = 5 * 60 * 1000;
let running = null, newest = null, checked = 0, busy = false, problem = "";
const waiting = () => !!running && !!newest && newest !== running;
const redraw = () => document.getElementById("updates")?.redraw();

/** The version this page was loaded with. */
export function startUpdates(version) {
  running = newest = version ?? null;
  checked = Date.now();
  redraw();
  if (sessionStorage.getItem("updated")) { sessionStorage.removeItem("updated"); toast("Listen is updated."); }
}

async function check() {
  checked = Date.now();
  const { version } = await loadConfig();
  newest = version ?? newest;
  running ??= newest;
  redraw();
  return waiting();
}

async function update() {
  // Fetch every part again first, so a phone that kept old copies can't start with them.
  const parts = performance.getEntriesByType("resource").map((r) => r.name).filter((u) => u.startsWith(location.origin) && /\.(js|css|json)$/.test(new URL(u).pathname));
  await Promise.allSettled([location.origin + "/", ...new Set(parts)].map((u) => fetch(u, { cache: "reload", signal: AbortSignal.timeout(8000) })));
  sessionStorage.setItem("updated", "1");
  location.reload();
}

async function press() {
  if (busy) return;
  busy = true; problem = "";
  redraw();
  try {
    if (await check()) return await update();
    toast("You have the latest version.");
  } catch { problem = "Couldn't reach the server. Check your connection and try again."; }
  busy = false;
  redraw();
}

export function updatePanel() {
  const box = el("div", { className: "panel", id: "updates" });
  box.redraw = () => {
    const b = button(busy ? "Checking…" : waiting() ? "Update now" : "Check for updates", press, waiting() ? "solid" : "outline");
    b.disabled = busy;
    box.replaceChildren(el("h3", {}, "App updates"),
      el("p", { role: "status" }, problem || (waiting() ? "A new version of Listen is ready." : "You have the latest version, as far as this page knows.")),
      b, el("p", { className: "soft small" }, "Updating takes a few seconds and stops the music. Your library, playlists and settings stay."));
  };
  box.redraw();
  return box;
}

// Coming back to the app is when it's most likely to be out of date.
addEventListener("visibilitychange", async () => {
  if (document.hidden || busy || !running || waiting() || Date.now() - checked < EVERY) return;
  try {
    if (await check()) toast("A new version of Listen is ready.", el("button", { type: "button", on: { click: press } }, "Update"));
  } catch { /* offline: try next time */ }
});
