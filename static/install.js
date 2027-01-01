// "Add to home screen". Android browsers can do it from the button; on an iPhone only the person can, so the button shows how.
import { $, el, button, icon, toast } from "./ui.js";
import { sheet } from "./playlists.js";
import * as store from "./store.js";

const UA = navigator.userAgent;
export const apple = /iPhone|iPad|iPod/.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1); // an iPad says it's a Mac
const phone = apple || /Android/.test(UA);
export const installed = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

let prompt = null; // the browser's own "install" question, when it offers one
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); prompt = e; drawAdd(); });
addEventListener("appinstalled", () => { prompt = null; $("addhome").hidden = true; toast("Listen is on your home screen."); });

const NAME = "Add to Home Screen";
function steps() {
  if (/FBAN|FBAV|Instagram|Line\/|Snapchat|TikTok|musical_ly|; wv\)/.test(UA)) return [[icon("more"), "Open this app's menu and choose to open the page in your browser."], [icon("plus"), `Then press "${NAME}" here again.`]];
  if (apple && /CriOS|FxiOS|EdgiOS/.test(UA)) return [[icon("share"), "Press the Share button. In Chrome it's in the address bar. In other browsers, look in the menu."], [icon("plus"), `Scroll down and press "${NAME}".`], [icon("check"), "Press Add."]];
  if (apple) return [[icon("more"), "Press the three dots beside the address bar. If you see a Share button instead, skip to step 2."], [icon("share"), "Press Share."], [icon("plus"), `Scroll down and press "${NAME}". If it isn't there, press More or View More first.`], [icon("check"), "Leave \"Open as Web App\" on, if you see it, and press Add."]];
  if (/Android/.test(UA)) return [[icon("list"), "Open your browser's menu, at the top right or bottom right."], [icon("plus"), "Press \"Add to Home screen\" or \"Install app\". In Samsung Internet it's under \"Add page to\"."], [icon("check"), "Press Add or Install."]];
  return [[icon("list"), "Open your browser's menu, or look for an install icon in the address bar."], [icon("plus"), "Choose Install, or Add to Dock on a Mac."]];
}
const showSteps = () => sheet(phone ? "Add Listen to your home screen" : "Install Listen",
  el("ol", { className: "steps homesteps" }, steps().map(([picture, words]) => el("li", {}, picture, el("span", {}, words)))));

export async function add() {
  if (!prompt) return showSteps();
  const asked = prompt;
  prompt = null; // a browser lets a page ask only once
  try { asked.prompt(); await asked.userChoice; } catch { showSteps(); }
}

/** How to allow a blocked microphone here. A home screen app has no address bar, so the way there differs. */
export function micSteps() {
  if (apple) return [
    ...(installed() ? ["Close Listen all the way: open the app switcher and swipe Listen up. Then open it again, press the big button, and choose Allow if you're asked."]
      : ["Press the page button at the side of the web address, then the three dots or Website Settings, and set Microphone to Allow. Then try again."]),
    "Still blocked? Open the iPhone's Settings app, then Apps, Safari, Microphone, and choose Ask or Allow. On older iPhones, Safari is in the main Settings list.",
    installed() ? "Close Listen all the way again and open it. If it's still blocked, use Listen in Safari." : "Come back here and reload the page."];
  if (/Android/.test(UA) && installed()) return ["Press and hold the Listen icon on your home screen, then press App info.", "Press Permissions, Microphone, and choose Allow.", "Open Listen again and press the big button."];
  return ["Press the icon next to the web address.", /Android/.test(UA) ? "Press Permissions, and turn the microphone on." : "Allow the microphone for this page.", "Try again."];
}

/** The button on the Listen screen, for phones that don't have the app yet. */
export function drawAdd() {
  const box = $("addhome");
  box.hidden = !phone || installed() || store.settings.hideAdd === true;
  if (box.hidden || box.childElementCount) return;
  const open = button("", add, "outline");
  open.append(icon("plus"), "Add to home screen");
  box.replaceChildren(open, el("button", { type: "button", className: "round", "aria-label": "Hide this button", on: { click: () => {
    store.set("hideAdd", true);
    box.hidden = true;
    toast("Hidden. You can still add it from Settings.");
  } } }, icon("close")));
}
export const addPanel = () => !installed() && el("div", { className: "panel" }, el("h3", {}, phone ? "Put Listen on your home screen" : "Install Listen"),
  el("p", {}, "It opens full screen, like an app."), button(phone ? "Add to home screen" : "Install", add));
