import { describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useFileDrop } from "../useFileDrop";

function fileDrag(
  type: string,
  files: File[] = [],
  types: string[] = ["Files"],
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const dataTransfer = { types, files, dropEffect: "none" };
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  window.dispatchEvent(event);
  return { event, dataTransfer };
}

const makePdf = () =>
  new File(["%PDF-1.4"], "paper.pdf", { type: "application/pdf" });
const makeTxt = () => new File(["x"], "notes.txt", { type: "text/plain" });

describe("useFileDrop", () => {
  it("marks a file drag active on dragenter and clears it on drop", () => {
    const { result } = renderHook(() => useFileDrop(vi.fn()));

    act(() => {
      fileDrag("dragenter");
    });
    expect(result.current).toBe(true);

    act(() => {
      fileDrag("drop", [makePdf()]);
    });
    expect(result.current).toBe(false);
  });

  it("ignores drags that carry no files", () => {
    const { result } = renderHook(() => useFileDrop(vi.fn()));

    act(() => {
      fileDrag("dragenter", [], []);
    });

    expect(result.current).toBe(false);
  });

  it("calls onPdf with the first dropped PDF", () => {
    const onPdf = vi.fn();
    renderHook(() => useFileDrop(onPdf));
    const pdf = makePdf();

    act(() => {
      fileDrag("drop", [makeTxt(), pdf]);
    });

    expect(onPdf).toHaveBeenCalledWith(pdf);
  });

  it("ignores drops without a PDF", () => {
    const onPdf = vi.fn();
    renderHook(() => useFileDrop(onPdf));

    act(() => {
      fileDrag("drop", [makeTxt()]);
    });

    expect(onPdf).not.toHaveBeenCalled();
  });

  it("ignores drops while disabled", () => {
    const onPdf = vi.fn();
    renderHook(() => useFileDrop(onPdf, { disabled: true }));

    act(() => {
      fileDrag("drop", [makePdf()]);
    });

    expect(onPdf).not.toHaveBeenCalled();
  });

  it("tracks nested dragenter/dragleave depth", () => {
    const { result } = renderHook(() => useFileDrop(vi.fn()));

    act(() => {
      fileDrag("dragenter");
      fileDrag("dragenter");
    });
    expect(result.current).toBe(true);

    act(() => {
      fileDrag("dragleave");
    });
    expect(result.current).toBe(true);

    act(() => {
      fileDrag("dragleave");
    });
    expect(result.current).toBe(false);
  });

  it("sets the copy drop effect on dragover", () => {
    renderHook(() => useFileDrop(vi.fn()));
    let captured: ReturnType<typeof fileDrag> | undefined;

    act(() => {
      captured = fileDrag("dragover");
    });

    expect(captured?.event.defaultPrevented).toBe(true);
    expect(captured?.dataTransfer.dropEffect).toBe("copy");
  });
});
