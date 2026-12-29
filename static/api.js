// How the page talks to the recognizer. The demo page swaps this one file.
export const wording = {};

export async function loadConfig() { return (await fetch("/api/config")).json(); }

// The passcode someone typed, kept on this device. Sent only to this app's server.
const KEY = "passcode";
export const passcode = {
  get() { try { return localStorage.getItem(KEY) ?? this.now ?? ""; } catch { return this.now ?? ""; } },
  set(value) { this.now = value; try { localStorage.setItem(KEY, value); } catch { /* kept until reload */ } },
};

export async function identify(clip, mode) {
  const res = await fetch(`/api/identify?mode=${mode}`, {
    method: "POST", headers: { "Content-Type": "audio/wav", "X-Passcode": encodeURIComponent(passcode.get()) }, body: clip, signal: AbortSignal.timeout(45000),
  });
  const body = await res.json();
  return res.ok || body.error ? body : { error: { message: "Something went wrong on the server. Try again." } };
}
