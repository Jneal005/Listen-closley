// Runs while Listen is closed, only to show a notification when a message comes in. It keeps no copies of the app or of messages.
const APPLE = /iPhone|iPad|Macintosh/.test(navigator.userAgent) && !/Chrome|Firefox/.test(navigator.userAgent);
addEventListener("install", () => skipWaiting());
addEventListener("activate", (e) => e.waitUntil(clients.claim()));
const windows = () => clients.matchAll({ type: "window", includeUncontrolled: true });

addEventListener("push", (e) => e.waitUntil((async () => {
  let what = {};
  try { what = e.data.json(); } catch { /* shown without words */ }
  const { title = "Listen", body = "You have a new message.", url = "/#chat", tag = "chat", count, told } = what, open = await windows();
  for (const c of open) c.postMessage({ news: url, say: told && `${title}: ${body}` });
  // Listen itself shows it if it's in front. Apple's browsers need a notification every time.
  if (!APPLE && tag !== "test" && open.some((c) => c.focused && c.visibilityState === "visible")) return;
  await registration.showNotification(title, { body, tag, renotify: true, icon: "/icon-192.png", data: { url } });
  if (count) await navigator.setAppBadge?.(count).catch(() => {});
})()));

addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data?.url ?? "/#chat";
  e.waitUntil((async () => {
    const [open] = await windows();
    if (!open) return clients.openWindow(url);
    open.postMessage({ open: url });
    await open.focus().catch(() => clients.openWindow(url));
  })());
});

// The browser swapped its address for a new one.
addEventListener("pushsubscriptionchange", (e) => e.waitUntil((async () => {
  const headers = { "X-Listen": "1", "Content-Type": "application/json" }, res = await fetch("/api/account/push", { headers });
  if (!res.ok) return;
  const sub = e.newSubscription ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: (await res.json()).key })), { endpoint, keys } = sub.toJSON();
  await fetch("/api/account/push", { method: "POST", headers, body: JSON.stringify({ endpoint, p256dh: keys.p256dh, auth: keys.auth }) });
})()));
