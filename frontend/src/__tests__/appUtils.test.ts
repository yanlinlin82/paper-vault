import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  loadTheme,
  applyTheme,
  THEME_LABELS,
  THEME_ICONS,
  THEME_OPTIONS,
  loadNumber,
  parseJsonArray,
  loadOpenTabs,
  saveOpenTabs,
  loadActiveTabId,
  saveActiveTabId,
} from "../appUtils";

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

// ---------------------------------------------------------------------------
// loadTheme
// ---------------------------------------------------------------------------

describe("loadTheme", () => {
  it('returns "system" when no value is stored', () => {
    expect(loadTheme()).toBe("system");
  });

  it("returns the stored value when it is a valid theme", () => {
    localStorage.setItem("paper-vault:theme", "light");
    expect(loadTheme()).toBe("light");

    localStorage.setItem("paper-vault:theme", "dark");
    expect(loadTheme()).toBe("dark");

    localStorage.setItem("paper-vault:theme", "system");
    expect(loadTheme()).toBe("system");
  });

  it('returns "system" when the stored value is invalid', () => {
    localStorage.setItem("paper-vault:theme", "ocean");
    expect(loadTheme()).toBe("system");
  });

  it('returns "system" when localStorage throws', () => {
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage failure");
      });
    expect(loadTheme()).toBe("system");
    getItem.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// applyTheme
// ---------------------------------------------------------------------------

describe("applyTheme", () => {
  it('sets data-theme to "dark" when theme is dark', () => {
    applyTheme("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it('sets data-theme to "light" when theme is light', () => {
    applyTheme("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it('sets data-theme to "dark" when theme is system and prefers dark', () => {
    // jsdom does not provide matchMedia; define it before spying
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockReturnValue({ matches: true } as MediaQueryList),
    });
    applyTheme("system");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it('sets data-theme to "light" when theme is system and prefers light', () => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockReturnValue({ matches: false } as MediaQueryList),
    });
    applyTheme("system");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });
});

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

describe("THEME_LABELS", () => {
  it("contains a label for each theme option", () => {
    expect(THEME_LABELS).toEqual({
      system: "System theme",
      light: "Light mode",
      dark: "Dark mode",
    });
  });
});

describe("THEME_ICONS", () => {
  it("contains an SVG string for each theme option", () => {
    expect(Object.keys(THEME_ICONS)).toEqual(["system", "light", "dark"]);
    for (const icon of Object.values(THEME_ICONS)) {
      expect(icon).toContain("<svg");
    }
  });
});

describe("THEME_OPTIONS", () => {
  it("includes system, light, dark in that order", () => {
    expect(THEME_OPTIONS).toEqual(["system", "light", "dark"]);
  });
});

// ---------------------------------------------------------------------------
// loadNumber
// ---------------------------------------------------------------------------

describe("loadNumber", () => {
  it("returns the parsed number when the key exists", () => {
    localStorage.setItem("fontSize", "16");
    expect(loadNumber("fontSize", 14)).toBe(16);
  });

  it("returns the fallback when the key does not exist", () => {
    expect(loadNumber("nonexistent", 42)).toBe(42);
  });

  it("returns the fallback for a non-numeric stored value", () => {
    localStorage.setItem("fontSize", "abc");
    expect(loadNumber("fontSize", 14)).toBe(14);
  });

  it("returns the fallback when localStorage throws", () => {
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage failure");
      });
    expect(loadNumber("key", 99)).toBe(99);
    getItem.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// loadOpenTabs / saveOpenTabs
// ---------------------------------------------------------------------------

describe("loadOpenTabs", () => {
  it("returns an empty array when no tabs are stored", () => {
    expect(loadOpenTabs()).toEqual([]);
  });

  it("returns parsed JSON when valid data is stored", () => {
    const tabs = [
      { id: "paper-1", title: "Alpha" },
      { id: "paper-2", title: "Beta" },
    ];
    localStorage.setItem("paper-vault:openTabs", JSON.stringify(tabs));
    expect(loadOpenTabs()).toEqual(tabs);
  });

  it("returns an empty array when stored JSON is malformed", () => {
    localStorage.setItem("paper-vault:openTabs", "not-json");
    expect(loadOpenTabs()).toEqual([]);
  });

  it("returns an empty array when localStorage throws", () => {
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage failure");
      });
    expect(loadOpenTabs()).toEqual([]);
    getItem.mockRestore();
  });
});

describe("saveOpenTabs", () => {
  it("persists tabs that can be read back", () => {
    const tabs = [
      { id: "p1", title: "One", tags: ["math"] },
      { id: "p2", title: "Two", tags: [] },
    ];
    saveOpenTabs(tabs);
    expect(loadOpenTabs()).toEqual(tabs);
  });

  it("does not throw when localStorage.setItem fails", () => {
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("quota exceeded");
      });
    expect(() => saveOpenTabs([{ id: "x" }])).not.toThrow();
    setItem.mockRestore();
  });
});

describe("loadOpenTabs + saveOpenTabs (round-trip)", () => {
  it("round-trips an empty array", () => {
    saveOpenTabs([]);
    expect(loadOpenTabs()).toEqual([]);
  });

  it("round-trips a single tab", () => {
    saveOpenTabs([{ id: "only", title: "Lonely Paper" }]);
    expect(loadOpenTabs()).toEqual([{ id: "only", title: "Lonely Paper" }]);
  });

  it("round-trips multiple tabs preserving order", () => {
    const tabs = [
      { id: "a", title: "First" },
      { id: "b", title: "Second" },
      { id: "c", title: "Third" },
    ];
    saveOpenTabs(tabs);
    expect(loadOpenTabs()).toEqual(tabs);
  });

  it("replaces previous data on subsequent saves", () => {
    saveOpenTabs([{ id: "old" }]);
    saveOpenTabs([{ id: "new" }]);
    expect(loadOpenTabs()).toEqual([{ id: "new" }]);
  });
});

// ---------------------------------------------------------------------------
// loadActiveTabId / saveActiveTabId
// ---------------------------------------------------------------------------

describe("loadActiveTabId", () => {
  it("returns null when nothing is stored", () => {
    expect(loadActiveTabId()).toBeNull();
  });

  it("returns the stored value", () => {
    localStorage.setItem("paper-vault:activeTabId", "library");
    expect(loadActiveTabId()).toBe("library");

    localStorage.setItem("paper-vault:activeTabId", "paper-123");
    expect(loadActiveTabId()).toBe("paper-123");
  });

  it("returns null when the stored value is empty", () => {
    localStorage.setItem("paper-vault:activeTabId", "");
    expect(loadActiveTabId()).toBeNull();
  });

  it("returns null when localStorage throws", () => {
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage failure");
      });
    expect(loadActiveTabId()).toBeNull();
    getItem.mockRestore();
  });
});

describe("saveActiveTabId", () => {
  it("persists the active tab id that can be read back", () => {
    saveActiveTabId("paper-42");
    expect(loadActiveTabId()).toBe("paper-42");
  });

  it("does not throw when localStorage.setItem fails", () => {
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("quota exceeded");
      });
    expect(() => saveActiveTabId("library")).not.toThrow();
    setItem.mockRestore();
  });
});

describe("parseJsonArray", () => {
  it("returns the array for valid JSON", () => {
    expect(parseJsonArray("[1, 2]")).toEqual([1, 2]);
  });

  it("returns [] for missing, non-array, or malformed data", () => {
    expect(parseJsonArray(null)).toEqual([]);
    expect(parseJsonArray('{"a": 1}')).toEqual([]);
    expect(parseJsonArray("not json")).toEqual([]);
  });
});
