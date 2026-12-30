// The account part of Settings, and the round button at the top.
import { $, el, icon, button, toast } from "./ui.js";
import { me, begin, signOut, deleteAccount, syncNow } from "./sync.js";

let on = false; // does the server offer accounts?
const said = (e) => (e instanceof TypeError || e.name === "TimeoutError" ? "Couldn't reach the server. Check your connection." : e.message);

function googleLogo() {
  const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 48 48"); svg.setAttribute("aria-hidden", "true"); svg.setAttribute("class", "googlelogo");
  for (const [fill, d] of [["#EA4335", "M24 9.500c3.540 0 6.710 1.220 9.210 3.600l6.850-6.850C35.900 2.380 30.470 0 24 0 14.620 0 6.510 5.380 2.560 13.220l7.980 6.190C12.430 13.720 17.740 9.500 24 9.500z"],
    ["#4285F4", "M46.980 24.550c0-1.570-.15-3.090-.38-4.550H24v9.020h12.940c-.58 2.960-2.260 5.480-4.780 7.180l7.730 6c4.510-4.180 7.090-10.360 7.090-17.650z"],
    ["#FBBC05", "M10.530 28.590c-.48-1.450-.76-2.990-.76-4.590s.27-3.140.76-4.590l-7.980-6.190C.92 16.460 0 20.120 0 24c0 3.880.92 7.540 2.560 10.780l7.970-6.190z"],
    ["#34A853", "M24 48c6.480 0 11.930-2.130 15.890-5.810l-7.730-6c-2.150 1.450-4.920 2.300-8.160 2.300-6.260 0-11.570-4.220-13.470-9.910l-7.980 6.190C6.510 42.620 14.620 48 24 48z"]]) {
    const p = document.createElementNS(NS, "path"); p.setAttribute("fill", fill); p.setAttribute("d", d); svg.append(p);
  }
  return svg;
}
const signIn = () => el("a", { href: "/api/account/google", className: "google" }, googleLogo(), "Sign in with Google");
const ago = (at) => { const m = Math.round((Date.now() - at) / 60000); return m < 1 ? "just now" : m === 1 ? "a minute ago" : m < 60 ? `${m} minutes ago` : "over an hour ago"; };

let ask = ""; // a question waiting for an answer: "leave" or "delete"
export function accountPanel() {
  if (!on) return null;
  const box = el("div", { className: "panel", id: "account" });
  const draw = () => {
    if (me.state === "out" || me.state === "again") return box.replaceChildren(el("h3", {}, "Your account"),
      el("p", {}, me.state === "again" ? "You've been signed out. Sign in again, and this browser catches up with your account." : "Sign in to have your library, playlists, likes, history and lyrics on both your phone and computer. What's in this browser now comes along."),
      signIn(), el("p", { className: "soft small" }, "Listen works without an account too. It keeps your first name and an account number from Google, and never sees your password. ", el("a", { href: "/privacy.html" }, "Privacy")));
    if (me.state === "away") return box.replaceChildren(el("h3", {}, "Your account"), el("p", {}, me.problem), button("Try again", () => begin()));
    const status = me.state === "busy" ? "Saving…" : me.problem || `Everything is saved online. Checked ${ago(me.at)}.`;
    const run = (job, then) => async () => { try { await job(); then?.(); } catch (e) { toast(said(e)); } };
    const leave = (anyway) => run(async () => { if (!(await signOut(anyway))) { ask = "leave"; draw(); } else { ask = ""; toast("You're signed out. Your music is safe in your account."); } });
    box.replaceChildren(el("h3", {}, me.name ? `Hi, ${me.name}` : "You're signed in"), el("p", { role: "status" }, status),
      ask === "leave" ? el("div", {}, el("p", {}, "Your latest changes aren't saved online yet. If you sign out now, they're lost."), el("div", { className: "playbuttons" }, button("Stay signed in", () => { ask = ""; syncNow(); draw(); }), button("Sign out anyway", leave(true), "outline")))
      : ask === "delete" ? el("div", {}, el("p", {}, "This deletes your account and everything saved in it online, for good. What's in this browser stays here."), el("div", { className: "playbuttons" }, button("Keep my account", () => { ask = ""; draw(); }), button("Delete my account", run(async () => { ask = ""; await deleteAccount(); }, () => toast("Your account is deleted.")), "outline")))
      : el("div", { className: "playbuttons" }, button("Save now", () => syncNow(), "outline"), button("Sign out", leave(false), "outline"), button("Delete account", () => { ask = "delete"; draw(); }, "quiet")),
      el("p", { className: "soft small" }, "Signing out takes your music out of this browser. It stays in your account."));
  };
  box.redraw = draw;
  draw();
  return box;
}
function drawButton() {
  const b = $("person"), inside = ["in", "busy"].includes(me.state);
  b.hidden = !on;
  b.replaceChildren(inside && me.name ? el("span", {}, [...me.name][0].toUpperCase()) : icon("person"));
  b.classList.toggle("in", inside);
  b.setAttribute("aria-label", inside ? "Your account" : "Sign in");
}
addEventListener("accountchange", () => { drawButton(); $("account")?.redraw(); });

/** After the server says what it offers. `came` is how the person got back from Google, if they did. */
export async function startAccount(offered, came) {
  on = offered;
  drawButton();
  if (!on) return;
  if (came === "notsignedin") toast("You weren't signed in. Try again.");
  await begin(came === "signedin");
  if (came === "signedin" && me.id) toast(me.name ? `Welcome, ${me.name}.` : "You're signed in.");
}
