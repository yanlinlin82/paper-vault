import { describe, it, expect } from "vitest";
import { parseHash, buildHash } from "../urlState";

describe("parseHash", () => {
  it("returns default state for empty hash", () => {
    window.location.hash = "";
    expect(parseHash()).toEqual({
      view: "library",
      filterYear: null,
      filterType: null,
      filterLabel: null,
      filterPreset: null,
      selectedKey: null,
    });
  });

  it("returns default state for #all", () => {
    window.location.hash = "#all";
    expect(parseHash().view).toBe("library");
  });

  it("parses #calendar", () => {
    window.location.hash = "#calendar";
    expect(parseHash().view).toBe("calendar");
  });

  it("parses #inbox", () => {
    window.location.hash = "#inbox";
    expect(parseHash().view).toBe("inbox");
  });

  it("parses #trash with selected key", () => {
    window.location.hash = "#trash/my-paper-key";
    const state = parseHash();
    expect(state.view).toBe("trash");
    expect(state.selectedKey).toBe("my-paper-key");
  });

  it("parses #label with encoded value", () => {
    window.location.hash = "#label/AI%2FDeep%20Learning";
    const state = parseHash();
    expect(state.filterLabel).toBe("AI/Deep Learning");
  });

  it("parses #year with selected key", () => {
    window.location.hash = "#year/2024/some-key";
    const state = parseHash();
    expect(state.filterYear).toBe("2024");
    expect(state.selectedKey).toBe("some-key");
  });
});

describe("buildHash", () => {
  it("builds #calendar", () => {
    expect(
      buildHash({
        view: "calendar",
        filterYear: null,
        filterType: null,
        filterLabel: null,
        filterPreset: null,
        selectedKey: null,
      }),
    ).toBe("#calendar");
  });

  it("builds #inbox", () => {
    expect(
      buildHash({
        view: "inbox",
        filterYear: null,
        filterType: null,
        filterLabel: null,
        filterPreset: null,
        selectedKey: null,
      }),
    ).toBe("#inbox");
  });

  it("builds #trash with selected key", () => {
    expect(
      buildHash({
        view: "trash",
        filterYear: null,
        filterType: null,
        filterLabel: null,
        filterPreset: null,
        selectedKey: "paper-123",
      }),
    ).toBe("#trash/paper-123");
  });

  it("builds #label with encoded value", () => {
    expect(
      buildHash({
        view: "library",
        filterYear: null,
        filterType: null,
        filterLabel: "AI/Deep Learning",
        filterPreset: null,
        selectedKey: null,
      }),
    ).toBe("#label/AI%2FDeep%20Learning");
  });

  it("round-trips inbox and inbox-archived hashes", () => {
    const cases = [
      {
        view: "inbox",
        filterYear: null,
        filterType: null,
        filterLabel: null,
        filterPreset: null,
        selectedKey: null,
      },
      {
        view: "inbox-archived",
        filterYear: null,
        filterType: null,
        filterLabel: null,
        filterPreset: null,
        selectedKey: null,
      },
    ] as const;

    for (const c of cases) {
      const hash = buildHash(c);
      expect(hash).toBe(`#${c.view}`);
      window.location.hash = hash;
      expect(parseHash()).toEqual(c);
    }
  });

  it("round-trips correctly", () => {
    const cases = [
      { view: "library", filterYear: null, filterType: null, filterLabel: null, filterPreset: null, selectedKey: null },
      { view: "calendar", filterYear: null, filterType: null, filterLabel: null, filterPreset: null, selectedKey: null },
      { view: "trash", filterYear: null, filterType: null, filterLabel: null, filterPreset: null, selectedKey: "k" } as const,
      { view: "library", filterYear: "2024", filterType: null, filterLabel: null, filterPreset: null, selectedKey: "k" } as const,
      { view: "library", filterYear: null, filterType: null, filterLabel: "My Label", filterPreset: null, selectedKey: null } as const,
    ] as const;
    for (const c of cases) {
      const hash = buildHash(c as any);
      window.location.hash = hash;
      expect(parseHash()).toEqual(c);
    }
  });
});

describe("parseHash robustness", () => {
  it("does not throw on a malformed percent escape", () => {
    window.location.hash = "#label/%E0";

    expect(parseHash().filterLabel).toBe("%E0");
  });
});
