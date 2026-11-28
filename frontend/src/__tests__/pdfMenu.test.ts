import { describe, expect, it, vi } from "vitest";

import {
  buildImageMenuItems,
  buildLinkMenuItems,
  buildTextMenuItems,
  type PdfMenuItem,
} from "../pdfMenu";

function labels(items: PdfMenuItem[]): string[] {
  return items.map((item) => item.label);
}

function noop(): void {
  // Stand-in for unused callbacks.
}

describe("buildLinkMenuItems", () => {
  it("offers open and copy for a web link", () => {
    const onOpenExternal = vi.fn();
    const onCopy = vi.fn();
    const items = buildLinkMenuItems({
      url: "https://example.org/paper.pdf",
      internal: false,
      onOpenInternal: noop,
      onOpenExternal,
      onCopy,
    });

    expect(labels(items)).toEqual(["Open Link", "Copy Link Address"]);
    items[0].onClick();
    items[1].onClick();
    expect(onOpenExternal).toHaveBeenCalledWith(
      "https://example.org/paper.pdf",
    );
    expect(onCopy).toHaveBeenCalledWith("https://example.org/paper.pdf");
  });

  it("offers a viewer jump for an internal destination", () => {
    const onOpenInternal = vi.fn();
    const onOpenExternal = vi.fn();
    const items = buildLinkMenuItems({
      url: "http://localhost/viewer.html#page=7",
      internal: true,
      onOpenInternal,
      onOpenExternal,
      onCopy: noop,
    });

    expect(labels(items)).toEqual(["Go to Link", "Copy Link Address"]);
    items[0].onClick();
    expect(onOpenInternal).toHaveBeenCalledTimes(1);
    expect(onOpenExternal).not.toHaveBeenCalled();
  });

  it("refuses to open a non-web scheme but still allows copying it", () => {
    const items = buildLinkMenuItems({
      url: "javascript:alert(1)",
      internal: false,
      onOpenInternal: noop,
      onOpenExternal: vi.fn(),
      onCopy: noop,
    });

    expect(labels(items)).toEqual(["Copy Link Address"]);
  });

  it("returns no items for a missing URL", () => {
    expect(
      buildLinkMenuItems({
        url: "",
        internal: false,
        onOpenInternal: noop,
        onOpenExternal: noop,
        onCopy: noop,
      }),
    ).toEqual([]);
  });
});

describe("buildTextMenuItems", () => {
  it("wires copy, highlight, and search to the selection text", () => {
    const onCopy = vi.fn();
    const onHighlight = vi.fn();
    const onSearch = vi.fn();
    const items = buildTextMenuItems({
      text: "selected passage",
      onCopy,
      onHighlight,
      onSearch,
    });

    expect(labels(items)).toEqual(["Copy Text", "Highlight", "Search in PDF"]);
    items[0].onClick();
    items[1].onClick();
    items[2].onClick();
    expect(onCopy).toHaveBeenCalledWith("selected passage");
    expect(onHighlight).toHaveBeenCalledTimes(1);
    expect(onSearch).toHaveBeenCalledWith("selected passage");
  });
});

describe("buildImageMenuItems", () => {
  it("offers region capture plus whole-page copy and save", () => {
    const onCaptureRegion = vi.fn();
    const onCopyImage = vi.fn();
    const onSaveImage = vi.fn();
    const items = buildImageMenuItems({
      pageNumber: 4,
      onCaptureRegion,
      onCopyImage,
      onSaveImage,
    });

    expect(labels(items)).toEqual([
      "Capture Region\u2026",
      "Copy Image",
      "Save Image As\u2026",
    ]);
    items[0].onClick();
    items[1].onClick();
    items[2].onClick();
    expect(onCaptureRegion).toHaveBeenCalledTimes(1);
    expect(onCopyImage).toHaveBeenCalledWith(4);
    expect(onSaveImage).toHaveBeenCalledWith(4);
  });
});
