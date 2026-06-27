import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  loadStatusFilter,
  saveStatusFilter,
  computePaginationInfo,
} from "../inboxUtils";
import type { StatusFilter } from "../inboxUtils";

describe("loadStatusFilter", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns "all" when nothing is saved', () => {
    expect(loadStatusFilter()).toBe("all");
  });

  it('returns "unread" when saved value is "unread"', () => {
    localStorage.setItem("inbox-status-filter", "unread");
    expect(loadStatusFilter()).toBe("unread");
  });

  it('returns "read" when saved value is "read"', () => {
    localStorage.setItem("inbox-status-filter", "read");
    expect(loadStatusFilter()).toBe("read");
  });

  it('returns "all" for invalid saved values', () => {
    localStorage.setItem("inbox-status-filter", "invalid");
    expect(loadStatusFilter()).toBe("all");

    localStorage.setItem("inbox-status-filter", "");
    expect(loadStatusFilter()).toBe("all");
  });

  it("handles localStorage throwing gracefully", () => {
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage error");
      });
    expect(loadStatusFilter()).toBe("all");
    getItem.mockRestore();
  });
});

describe("saveStatusFilter", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('saves "unread" to localStorage', () => {
    saveStatusFilter("unread");
    expect(localStorage.getItem("inbox-status-filter")).toBe("unread");
  });

  it('saves "read" to localStorage', () => {
    saveStatusFilter("read");
    expect(localStorage.getItem("inbox-status-filter")).toBe("read");
  });

  it("handles localStorage.setItem throwing gracefully", () => {
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("storage full");
      });
    expect(() => saveStatusFilter("unread")).not.toThrow();
    setItem.mockRestore();
  });
});

describe("loadStatusFilter + saveStatusFilter round-trip", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it.each<[StatusFilter]>([["all"], ["unread"], ["read"]])(
    "round-trips %s",
    (filter) => {
      saveStatusFilter(filter);
      expect(loadStatusFilter()).toBe(filter);
    },
  );
});

describe("computePaginationInfo", () => {
  it("returns correct values for the first page", () => {
    const info = computePaginationInfo({
      currentPage: 0,
      pageSize: 10,
      total: 47,
    });
    expect(info.totalPages).toBe(5);
    expect(info.hasPrev).toBe(false);
    expect(info.hasNext).toBe(true);
    expect(info.firstItem).toBe(1);
    expect(info.lastItem).toBe(10);
  });

  it("returns correct values for the last page", () => {
    const info = computePaginationInfo({
      currentPage: 4,
      pageSize: 10,
      total: 47,
    });
    expect(info.totalPages).toBe(5);
    expect(info.hasPrev).toBe(true);
    expect(info.hasNext).toBe(false);
    expect(info.firstItem).toBe(41);
    expect(info.lastItem).toBe(47);
  });

  it("returns correct values for a middle page", () => {
    const info = computePaginationInfo({
      currentPage: 2,
      pageSize: 10,
      total: 47,
    });
    expect(info.totalPages).toBe(5);
    expect(info.hasPrev).toBe(true);
    expect(info.hasNext).toBe(true);
    expect(info.firstItem).toBe(21);
    expect(info.lastItem).toBe(30);
  });

  it("handles a single page with exact item count", () => {
    const info = computePaginationInfo({
      currentPage: 0,
      pageSize: 20,
      total: 20,
    });
    expect(info.totalPages).toBe(1);
    expect(info.hasPrev).toBe(false);
    expect(info.hasNext).toBe(false);
    expect(info.firstItem).toBe(1);
    expect(info.lastItem).toBe(20);
  });

  it("handles empty total (zero items)", () => {
    const info = computePaginationInfo({
      currentPage: 0,
      pageSize: 10,
      total: 0,
    });
    // Math.ceil(0/10) = 0, so totalPages clamps to 1
    expect(info.totalPages).toBe(1);
    expect(info.hasPrev).toBe(false);
    expect(info.hasNext).toBe(false);
    expect(info.firstItem).toBe(1);
    expect(info.lastItem).toBe(0);
  });

  it("handles pageSize larger than total", () => {
    const info = computePaginationInfo({
      currentPage: 0,
      pageSize: 100,
      total: 25,
    });
    expect(info.totalPages).toBe(1);
    expect(info.hasPrev).toBe(false);
    expect(info.hasNext).toBe(false);
    expect(info.firstItem).toBe(1);
    expect(info.lastItem).toBe(25);
  });
});
