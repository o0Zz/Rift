import { createEffect, createSignal, onCleanup } from "solid-js";
import type { TermLook } from "../terminal/TermView";
import { TERMINAL_THEMES } from "../terminal/themes";
import { resolveTheme, TAB_ROW_HEIGHT, type Settings } from "./settings";

/**
 * The look the settings ask for, applied to the page as they change: theme ("System" follows the OS live), the
 * documents' font, text scales and tab row height, all as CSS variables (no work per panel or document).
 * `look` is what a terminal takes (`TermView.setLook`).
 */
export function createLook(settings: () => Settings) {
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
  const [systemIsDark, setSystemIsDark] = createSignal(systemDark.matches);
  const onSystemTheme = (e: MediaQueryListEvent) => setSystemIsDark(e.matches);
  systemDark.addEventListener("change", onSystemTheme);
  onCleanup(() => systemDark.removeEventListener("change", onSystemTheme));
  const theme = () => resolveTheme(settings().theme, systemIsDark());
  const look = (): TermLook => ({
    theme: TERMINAL_THEMES[theme()],
    fontSize: settings().fontSize,
    fontFamily: settings().fontFamily,
  });
  createEffect(() => (document.documentElement.dataset.theme = theme()));
  // The document editor uses the terminal font (CSS variables: no work per open document).
  createEffect(() => {
    document.documentElement.style.setProperty("--doc-mono", settings().fontFamily);
    document.documentElement.style.setProperty("--doc-mono-size", `${settings().fontSize}px`);
  });
  // Panel and document text scales (Ctrl+wheel over one): CSS variables, no work per panel or document.
  createEffect(() => {
    for (const [area, scale] of Object.entries(settings().scale)) {
      document.documentElement.style.setProperty(`--scale-${area}`, String(scale));
    }
  });
  createEffect(() =>
    document.documentElement.style.setProperty("--tab-row", `${TAB_ROW_HEIGHT[settings().tabSize]}px`),
  );
  return { theme, systemIsDark, look };
}
