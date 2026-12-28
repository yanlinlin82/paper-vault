import { useEffect } from "react";
import { applyTheme, loadTheme } from "./appUtils";
import type { Theme } from "./appUtils";
import { useUiStatePref } from "./uiStatePrefs";

const STORAGE_KEY = "paper-vault:theme";

function saveTheme(theme: Theme): void {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    /* ignore quota / disabled storage */
  }
}

function parseTheme(raw: unknown): Theme | null {
  return raw === "light" || raw === "dark" || raw === "system" ? raw : null;
}

/**
 * App theme (light/dark/system), persisted to Electron's UI state with
 * localStorage as the fallback.
 *
 * `system` follows `prefers-color-scheme` changes while the app is running.
 */
export function useTheme(): [Theme, (next: Theme) => void] {
  const [theme, setTheme] = useUiStatePref<Theme>({
    key: "theme",
    readLocal: loadTheme,
    writeLocal: saveTheme,
    parse: parseTheme,
  });

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = (event: MediaQueryListEvent) => {
      if (theme === "system") {
        document.documentElement.setAttribute(
          "data-theme",
          event.matches ? "dark" : "light",
        );
      }
    };
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, [theme]);

  return [theme, setTheme as (next: Theme) => void];
}
