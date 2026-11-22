import { describe, it, expect, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { PAGE_SIZE_OPTIONS, usePageSize } from "../usePageSize";

beforeEach(() => {
  localStorage.clear();
});

describe("usePageSize", () => {
  it("reads a valid stored value", () => {
    localStorage.setItem("page-size", "50");

    const { result } = renderHook(() => usePageSize());

    expect(result.current[0]).toBe(50);
  });

  it("falls back for an invalid stored value", () => {
    localStorage.setItem("page-size", "999");

    const { result } = renderHook(() => usePageSize());

    expect(result.current[0]).toBe(10);
  });

  it("persists a valid change", () => {
    const { result } = renderHook(() => usePageSize());

    act(() => result.current[1](25));

    expect(result.current[0]).toBe(25);
    expect(localStorage.getItem("page-size")).toBe("25");
  });

  it("ignores a value outside the options", () => {
    const { result } = renderHook(() => usePageSize());

    act(() => result.current[1](13));

    expect(result.current[0]).toBe(10);
    expect(localStorage.getItem("page-size")).toBeNull();
  });

  it("exports the option list", () => {
    expect([...PAGE_SIZE_OPTIONS]).toEqual([10, 25, 50, 100]);
  });
});
