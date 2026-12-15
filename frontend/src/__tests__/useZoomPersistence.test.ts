import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useZoomPersistence } from "../useZoomPersistence";

beforeEach(() => {
  localStorage.clear();
  document.body.style.zoom = "";
});

afterEach(() => {
  document.body.style.zoom = "";
});

describe("useZoomPersistence", () => {
  it("applies a stored zoom on mount", () => {
    localStorage.setItem("zoom", "1.2");

    renderHook(() => useZoomPersistence("zoom"));

    expect(document.body.style.zoom).toBe("1.2");
  });

  it("applies the default 0.8 zoom when nothing is stored", () => {
    renderHook(() => useZoomPersistence("zoom"));

    expect(document.body.style.zoom).toBe("0.8");
  });

  it("applies and persists a new zoom", () => {
    const { result } = renderHook(() => useZoomPersistence("zoom"));

    act(() => result.current(1.5));

    expect(document.body.style.zoom).toBe("1.5");
    expect(localStorage.getItem("zoom")).toBe("1.5");
  });
});
