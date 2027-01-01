// Notifications for messages while Listen is closed. Off until someone turns them on, for this device only.
import { el, button, icon, toast } from "./ui.js";
import { apple, installed, add } from "./install.js";
import { me, look } from "./sync.js";
import { push } from "./api.js";
import * as store from "./store.js";

const can = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const wanted = () => !!me.id && store.settings.notify === me.id; // whoever turned it on here
const isOn = () => can && wanted() && Notification.permission === "granted";
let ready = null, working = false, problem = "", told = null;

// Fetched before the button is pressed, because an iPhone only lets a page ask right after a press.
const prepare = () => (ready ??= Promise.all([navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready), push.key()]).then(([reg, { key }]) => ({ reg, key }), (e) => { ready = null; throw e; }));
const bytes = (key) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const same = (sub, key) => { const has = sub.options?.applicationServerKey; return !has || btoa(String.fromCharCode(...new Uint8Array(has))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") === key; };

/** Makes sure this browser is listening and the server knows where. */
async function connect() {
  const { reg, key } = await prepare();
  let sub = await reg.pushManager.getSubscription();
  if (sub && !same(sub, key)) { await sub.unsubscribe(); sub = null; }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
  const { endpoint, keys } = sub.toJSON();
  await push.on({ endpoint, p256dh: keys.p256dh, auth: keys.auth });
  told = me.id;
}
async function disconnect() {
  store.set("notify", false);
  told = null;
  navigator.clearAppBadge?.().catch(() => {});
  const reg = await navigator.serviceWorker.getRegistration(), sub = await reg?.pushManager.getSubscription();
  await sub?.unsubscribe();
}

const job = (work) => async () => {
  if (working) return;
  working = true; problem = "";
  const doing = work(); // started inside the press itself
  redraw();
  try { await doing; } catch (e) { problem = e.code || e.name === "TypeError" ? (e.code ? e.message : "Couldn't reach the server. Check your connection and try again.") : `This browser couldn't turn them on (${e.name}). Close Listen, open it again and try once more.`; }
  working = false;
  redraw();
};
const turnOn = job(async () => {
  const answer = await Notification.requestPermission();
  if (answer !== "granted") return;
  await connect();
  store.set("notify", me.id);
  toast("Notifications are on for this device.");
});
const turnOff = job(async () => { await push.off(); await disconnect(); toast("Notifications are off on this device."); });
const test = job(async () => { await push.test(); toast("Sent. It should show up in a few seconds."); });

function blocked() {
  if (apple) return "They're blocked. Open the iPhone's Settings app, press Notifications, then Listen, and turn on Allow Notifications. Then come back here.";
  if (/Android/.test(navigator.userAgent)) return installed() ? "They're blocked. Press and hold the Listen icon, press App info, then Notifications, and allow them. Then come back here." : "They're blocked. Press the icon next to the web address, then Permissions, and allow notifications. Then come back here.";
  return "They're blocked. Press the icon next to the web address, allow notifications, and reload the page.";
}
function parts() {
  const words = (...text) => text.map((t) => el("p", {}, t));
  if (!can && apple && !installed()) return [...words("An iPhone or iPad only allows this for apps on the home screen. Add Listen there, open it from there, and turn notifications on in Settings."), button("Add to home screen", add, "outline")];
  if (!can) return words(apple ? "This needs iOS 16.4 or newer. You can update in the iPhone's Settings app, under General, Software Update." : "This browser can't show notifications. Chrome, Edge, Firefox and Safari can.");
  if (Notification.permission === "denied") return words(blocked());
  if (isOn()) return [...words("On for this device. You get one for a new message and for a friend request."), el("div", { className: "playbuttons" }, button("Send a test", test, "outline"), button("Turn off", turnOff, "quiet"))];
  return [...words("Get a notification for new messages and friend requests, also while Listen is closed."), button("Turn on notifications", turnOn)];
}
const redraw = () => { for (const box of document.querySelectorAll(".notify")) box.redraw(); };
const early = () => { if (can && !isOn() && Notification.permission !== "denied") prepare().catch(() => {}); };

export function notifyPanel() {
  const box = el("div", { className: "panel notify", id: "notifications" });
  box.redraw = () => {
    box.hidden = !me.id || !me.profile;
    if (box.hidden) return box.replaceChildren();
    early();
    box.replaceChildren(el("h3", {}, "Notifications"), ...parts(), problem ? el("p", { className: "problem", role: "alert" }, problem) : "", el("p", { className: "soft small" }, "They show who wrote and the start of the message. Messages from people you haven't accepted stay quiet."));
    for (const b of box.querySelectorAll("button")) b.disabled = working;
  };
  box.redraw();
  return box;
}
/** One line above the chats, until it's on or hidden. */
export function notifyOffer() {
  const box = el("div", { className: "panel notify offer" });
  box.redraw = () => {
    box.hidden = !me.profile || isOn() || store.settings.hideNotify === true || (!can && !apple) || (can && Notification.permission === "denied");
    if (box.hidden) return box.replaceChildren();
    early();
    const go = button(can ? "Turn on notifications" : "Get notifications", can ? turnOn : () => { location.hash = "#settings"; setTimeout(() => document.getElementById("notifications")?.scrollIntoView({ block: "center" }), 400); }, "outline");
    go.disabled = working;
    box.replaceChildren(el("p", {}, problem || "Know about messages and friend requests while Listen is closed."), go,
      el("button", { type: "button", className: "round", "aria-label": "Hide this", on: { click: () => { store.set("hideNotify", true); box.redraw(); } } }, icon("close")));
  };
  box.redraw();
  return box;
}

/** The chat is open, so its notification has done its job. */
export async function seen(name) {
  if (!isOn()) return;
  const reg = await navigator.serviceWorker.getRegistration();
  for (const n of (await reg?.getNotifications?.()) ?? []) if (!name || [`chat-${name}`, `react-${name}`].includes(n.tag)) n.close();
}
let who = "";
addEventListener("accountchange", () => {
  const now = `${me.id} ${me.profile?.username}`;
  if (now !== who) { who = now; redraw(); }
  if (!can) return;
  if (me.known && me.state === "out" && store.settings.notify) disconnect().catch(() => {});
  if (!isOn()) return;
  if (told !== me.id) { told = me.id; connect().catch(() => { told = null; }); }
  if (me.messages + me.asks) navigator.setAppBadge?.(me.messages + me.asks).catch(() => {}); else { navigator.clearAppBadge?.().catch(() => {}); if (me.known && !document.hidden) seen(); }
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) redraw(); }); // it may have been allowed in the phone's settings
if (can) navigator.serviceWorker.addEventListener("message", ({ data }) => {
  const url = String(data?.open ?? "");
  if (/^\/#((message|person)-\w+|chat|settings)$/.test(url)) location.hash = url.slice(1);
  if (data?.news) { if (data.say) toast(data.say); look(); dispatchEvent(new Event("pushed")); }
});
