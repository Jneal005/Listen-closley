// Runs before the page is drawn, so a dark screen never flashes light.
(() => {
  const device = matchMedia("(prefers-color-scheme: dark)");
  self.applyTheme = () => {
    let choice = "auto";
    try { choice = JSON.parse(localStorage.getItem("settings"))?.theme ?? "auto"; } catch { /* use the device's */ }
    const dark = choice === "auto" ? device.matches : choice === "dark";
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.querySelector("meta[name=theme-color]").content = dark ? "#0c1b17" : "#e9f0ea";
    dispatchEvent(new Event("themechange"));
  };
  device.addEventListener("change", self.applyTheme);
  self.applyTheme();
})();
