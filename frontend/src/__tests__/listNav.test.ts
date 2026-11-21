import { describe, it, expect } from "vitest";
import {
  computeListNavAction,
  focusIdForPageSentinel,
  nextIdAfterRemoval,
} from "../listNav";
import type { ListNavContext } from "../listNav";

interface Item {
  id: string;
  label: string;
}

const items: Item[] = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Beta" },
  { id: "c", label: "Gamma" },
];

const getKey = (item: Item): string => item.id;

function makeCtx(overrides?: Partial<ListNavContext<Item>>): ListNavContext<Item> {
  return {
    items,
    getKey,
    focusedKey: null,
    currentPage: 0,
    pageSize: 10,
    total: 3,
    ...overrides,
  };
}

function ke(key: string): KeyboardEvent {
  return { key } as KeyboardEvent;
}

describe("computeListNavAction", () => {
  describe("ArrowDown", () => {
    it("moves to next item within the same page", () => {
      const ctx = makeCtx({ focusedKey: "a" });
      expect(computeListNavAction(ke("ArrowDown"), ctx)).toEqual({
        type: "same-page",
        newKey: "b",
      });
    });

    it("with j key moves to next item within the same page", () => {
      const ctx = makeCtx({ focusedKey: "a" });
      expect(computeListNavAction(ke("j"), ctx)).toEqual({
        type: "same-page",
        newKey: "b",
      });
    });

    it("at last item on page with more pages returns page-down", () => {
      const ctx = makeCtx({
        focusedKey: "c",
        currentPage: 0,
        pageSize: 3,
        total: 6,
      });
      expect(computeListNavAction(ke("ArrowDown"), ctx)).toEqual({
        type: "page-down",
      });
    });

    it("with no focus moves to first item", () => {
      const ctx = makeCtx({ focusedKey: null });
      expect(computeListNavAction(ke("ArrowDown"), ctx)).toEqual({
        type: "same-page",
        newKey: "a",
      });
    });

    it("at last item on last page returns none", () => {
      const ctx = makeCtx({
        focusedKey: "c",
        currentPage: 0,
        pageSize: 3,
        total: 3,
      });
      expect(computeListNavAction(ke("ArrowDown"), ctx)).toEqual({
        type: "none",
      });
    });

    it("with empty items list returns none", () => {
      const ctx = makeCtx({ items: [], focusedKey: null });
      expect(computeListNavAction(ke("ArrowDown"), ctx)).toEqual({
        type: "none",
      });
    });
  });

  describe("ArrowUp", () => {
    it("moves to previous item within the same page", () => {
      const ctx = makeCtx({ focusedKey: "b" });
      expect(computeListNavAction(ke("ArrowUp"), ctx)).toEqual({
        type: "same-page",
        newKey: "a",
      });
    });

    it("with k key moves to previous item within the same page", () => {
      const ctx = makeCtx({ focusedKey: "b" });
      expect(computeListNavAction(ke("k"), ctx)).toEqual({
        type: "same-page",
        newKey: "a",
      });
    });

    it("at first item on page 0 returns none when no previous pages", () => {
      const ctx = makeCtx({
        focusedKey: "a",
        currentPage: 0,
        pageSize: 3,
        total: 3,
      });
      expect(computeListNavAction(ke("ArrowUp"), ctx)).toEqual({
        type: "none",
      });
    });

    it("at first item returns page-up when there is a previous page", () => {
      const ctx = makeCtx({
        focusedKey: "a",
        currentPage: 1,
        pageSize: 3,
        total: 6,
      });
      expect(computeListNavAction(ke("ArrowUp"), ctx)).toEqual({
        type: "page-up",
      });
    });

    it("with no focus selects last item", () => {
      const ctx = makeCtx({ focusedKey: null });
      expect(computeListNavAction(ke("ArrowUp"), ctx)).toEqual({
        type: "same-page",
        newKey: "c",
      });
    });

    it("with empty items list returns none", () => {
      const ctx = makeCtx({ items: [], focusedKey: null });
      expect(computeListNavAction(ke("ArrowUp"), ctx)).toEqual({
        type: "none",
      });
    });
  });

  describe("Enter / o", () => {
    it("opens the focused item with Enter", () => {
      const ctx = makeCtx({ focusedKey: "b" });
      expect(computeListNavAction(ke("Enter"), ctx)).toEqual({
        type: "open",
        key: "b",
      });
    });

    it("opens the focused item with o", () => {
      const ctx = makeCtx({ focusedKey: "b" });
      expect(computeListNavAction(ke("o"), ctx)).toEqual({
        type: "open",
        key: "b",
      });
    });

    it("returns none when no item is focused", () => {
      const ctx = makeCtx({ focusedKey: null });
      expect(computeListNavAction(ke("Enter"), ctx)).toEqual({
        type: "none",
      });
    });

    it("returns none when focused key does not match any item", () => {
      const ctx = makeCtx({ focusedKey: "nonexistent" });
      expect(computeListNavAction(ke("Enter"), ctx)).toEqual({
        type: "none",
      });
    });
  });

  describe("other keys", () => {
    it("returns none for unrelated keys", () => {
      const ctx = makeCtx({ focusedKey: "a" });
      expect(computeListNavAction(ke("Escape"), ctx)).toEqual({
        type: "none",
      });
      expect(computeListNavAction(ke("a"), ctx)).toEqual({
        type: "none",
      });
      expect(computeListNavAction(ke(" "), ctx)).toEqual({
        type: "none",
      });
      expect(computeListNavAction(ke("Tab"), ctx)).toEqual({
        type: "none",
      });
    });
  });

  describe("getKey identification", () => {
    it("uses getKey to find items, not array index", () => {
      // Items with the same getKey values but different positions
      const dupItems: Item[] = [
        { id: "x", label: "First" },
        { id: "y", label: "Second" },
        { id: "z", label: "Third" },
      ];

      const ctx = makeCtx({
        items: dupItems,
        focusedKey: "y",
        getKey: (item) => item.id,
      });

      // ArrowDown from "y" should go to "z"
      expect(computeListNavAction(ke("ArrowDown"), ctx)).toEqual({
        type: "same-page",
        newKey: "z",
      });
    });

    it("supports numeric keys from getKey", () => {
      interface NumItem {
        id: number;
        label: string;
      }
      const numItems: NumItem[] = [
        { id: 10, label: "Ten" },
        { id: 20, label: "Twenty" },
      ];
      const numGetKey = (item: NumItem): number => item.id;

      const ctx: ListNavContext<NumItem> = {
        items: numItems,
        getKey: numGetKey,
        focusedKey: 10,
        currentPage: 0,
        pageSize: 10,
        total: 2,
      };

      expect(computeListNavAction(ke("ArrowDown"), ctx)).toEqual({
        type: "same-page",
        newKey: 20,
      });

      expect(computeListNavAction(ke("o"), ctx)).toEqual({
        type: "open",
        key: 10,
      });
    });
  });
});

describe("nextIdAfterRemoval", () => {
  const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];

  it("returns the next id in the middle", () => {
    expect(nextIdAfterRemoval(rows, 2)).toBe(3);
  });

  it("falls back to the previous id at the end", () => {
    expect(nextIdAfterRemoval(rows, 3)).toBe(2);
  });

  it("returns null for the only row", () => {
    expect(nextIdAfterRemoval([{ id: 1 }], 1)).toBeNull();
  });

  it("returns null when the id is absent", () => {
    expect(nextIdAfterRemoval(rows, 99)).toBeNull();
  });
});

describe("focusIdForPageSentinel", () => {
  const rows = [{ id: 10 }, { id: 20 }, { id: 30 }];

  it("focuses the last item when coming from the next page", () => {
    expect(focusIdForPageSentinel(-1, rows)).toBe(30);
  });

  it("focuses the first item when coming from the previous page", () => {
    expect(focusIdForPageSentinel(-2, rows)).toBe(10);
  });

  it("focuses a concrete id only when it is on the page", () => {
    expect(focusIdForPageSentinel(20, rows)).toBe(20);
    expect(focusIdForPageSentinel(99, rows)).toBeNull();
  });

  it("returns null for an empty page", () => {
    expect(focusIdForPageSentinel(-1, [])).toBeNull();
    expect(focusIdForPageSentinel(-2, [])).toBeNull();
  });
});
