import { useState, useEffect, useCallback, useRef } from "react";

type Theme = "light" | "dark" | "system";

const LS_KEY = "paper-vault:theme";

function loadTheme(): Theme {
  try {
    const v = localStorage.getItem(LS_KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {
    // ignore
  }
  return "system";
}

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  if (theme === "dark") {
    root.setAttribute("data-theme", "dark");
  } else if (theme === "light") {
    root.setAttribute("data-theme", "light");
  } else {
    const prefersDark = window.matchMedia(
      "(prefers-color-scheme: dark)",
    ).matches;
    root.setAttribute("data-theme", prefersDark ? "dark" : "light");
  }
}

const ICONS: Record<Theme, string> = {
  light:
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>',
  dark: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
  system:
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>',
};

const OPTIONS: Theme[] = ["system", "light", "dark"];
const LABELS: Record<Theme, string> = {
  light: "Light mode",
  dark: "Dark mode",
  system: "System theme",
};
const ICON_MAP: Record<Theme, string> = {
  light: ICONS.light,
  dark: ICONS.dark,
  system: ICONS.system,
};

export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(loadTheme);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  // Apply theme on mount and when it changes
  useEffect(() => {
    applyTheme(theme);
    try {
      localStorage.setItem(LS_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // Listen for system color-scheme changes when in "system" mode
  const handleOSChange = useCallback(
    (e: MediaQueryListEvent) => {
      if (theme === "system") {
        document.documentElement.setAttribute(
          "data-theme",
          e.matches ? "dark" : "light",
        );
      }
    },
    [theme],
  );

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", handleOSChange);
    return () => mq.removeEventListener("change", handleOSChange);
  }, [handleOSChange]);

  // Close popover on outside click
  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open]);

  const select = (t: Theme) => {
    setTheme(t);
    setOpen(false);
  };

  const currentIcon = ICON_MAP[theme];

  return (
    <div className="theme-toggle-wrap" ref={wrapRef}>
      <button
        className="theme-toggle"
        onClick={() => setOpen((v) => !v)}
        title="Switch theme"
        aria-label="Switch theme"
        dangerouslySetInnerHTML={{ __html: currentIcon }}
      />
      {open && (
        <div className="theme-toggle-popup">
          {OPTIONS.map((opt) => (
            <button
              key={opt}
              className={`theme-toggle-option ${opt === theme ? "active" : ""}`}
              onClick={() => select(opt)}
            >
              <span
                className="theme-toggle-option-icon"
                dangerouslySetInnerHTML={{ __html: ICON_MAP[opt] }}
              />
              <span className="theme-toggle-option-label">{LABELS[opt]}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
