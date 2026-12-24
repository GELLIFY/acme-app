// Runs before the first paint, so the page never flashes in the wrong theme.
// Keep it in step with src/components/theme-provider.tsx.
(() => {
  let theme = "system";
  try {
    theme = localStorage.getItem("theme") ?? theme;
  } catch {
    // The browser blocks storage
  }
  const dark =
    theme === "dark" ||
    (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.add(dark ? "dark" : "light");
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
})();

// Zod compiles parsers with `new Function`, which the Content-Security-Policy blocks. It falls back
// by itself, but every page would report a violation. Set here, because schemas are created while
// the app's files load, before any code in src/main.tsx.
globalThis.__zod_globalConfig = { jitless: true };
