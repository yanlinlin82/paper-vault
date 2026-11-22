import { useEffect, useState } from "react";
import { applyTheme, loadTheme } from "./appUtils";
import type { Theme } from "./appUtils";

const STORAGE_KEY = "paper-vault:theme";

/**
 * App theme (light/dark/system), persisted to localStorage.
 *
 * `system` follows `prefers-color-scheme` changes while the app is running.
 */
export function useTheme(): [Theme, (next: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(loadTheme);

  useEffect(() => {
    applyTheme(theme);
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      /* ignore quota / disabled storage */
    }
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

  return [theme, setTheme];
}
