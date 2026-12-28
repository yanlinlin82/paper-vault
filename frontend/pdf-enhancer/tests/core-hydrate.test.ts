import { beforeEach, describe, expect, it } from "vitest";
import { PDFCore } from "../src/core";
import { PDFJS_HISTORY_KEY } from "../src/viewer-state";

describe("PDFCore state hydration", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("hydrates pdf.js history before the viewer is ready", () => {
    const core = new PDFCore();
    core.init();

    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "HYDRATE_PDF_STATE", data: { history: '{"files":[]}' } },
        source: window.parent,
      }),
    );

    expect(localStorage.getItem(PDFJS_HISTORY_KEY)).toBe('{"files":[]}');
    core.destroy();
  });
});
