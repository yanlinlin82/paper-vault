import { afterEach, describe, expect, it, vi } from "vitest";

import {
  copyImageToClipboard,
  dataUrlToBlob,
  downloadDataUrl,
  imageFileName,
  sanitizeFileStem,
} from "../imageExport";

const clipboardDescriptor = Object.getOwnPropertyDescriptor(
  navigator,
  "clipboard",
);

function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value,
  });
}

function setClipboardItem(value: unknown): void {
  Object.defineProperty(window, "ClipboardItem", {
    configurable: true,
    value,
  });
}

afterEach(() => {
  if (clipboardDescriptor) {
    Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  } else {
    delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  }
  delete (window as unknown as { ClipboardItem?: unknown }).ClipboardItem;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("dataUrlToBlob", () => {
  it("decodes a base64 data URL", async () => {
    const blob = dataUrlToBlob(
      `data:image/png;base64,${btoa("abc")}`,
    );

    expect(blob).not.toBeNull();
    expect(blob!.type).toBe("image/png");
    expect(await blob!.text()).toBe("abc");
  });

  it("decodes a percent-encoded data URL", async () => {
    const blob = dataUrlToBlob("data:text/plain,hello%20world");

    expect(blob).not.toBeNull();
    expect(await blob!.text()).toBe("hello world");
  });

  it("rejects malformed data", () => {
    expect(dataUrlToBlob("not a data url")).toBeNull();
    expect(dataUrlToBlob("data:image/png;base64,@@@")).toBeNull();
  });
});

describe("file naming", () => {
  it("strips the extension and unsafe characters", () => {
    expect(sanitizeFileStem("paper.pdf")).toBe("paper");
    expect(sanitizeFileStem("a/b:c?.pdf")).toBe("a_b_c_");
    expect(sanitizeFileStem(".pdf")).toBe("page");
    expect(sanitizeFileStem("")).toBe("page");
  });

  it("builds a page image name", () => {
    expect(imageFileName("paper.pdf", 3)).toBe("paper-image-p3.png");
    expect(imageFileName("paper.pdf", 3, "capture")).toBe(
      "paper-capture-p3.png",
    );
  });
});

describe("downloadDataUrl", () => {
  it("clicks a download link and removes it", () => {
    let download = "";
    let href = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function (this: HTMLAnchorElement) {
        download = this.download;
        href = this.href;
      },
    );

    expect(downloadDataUrl("data:image/png;base64,AAAA", "out.png")).toBe(
      true,
    );
    expect(download).toBe("out.png");
    expect(href).toContain("data:image/png");
    expect(document.querySelector("a")).toBeNull();
  });
});

describe("copyImageToClipboard", () => {
  it("writes a PNG blob when the image clipboard is available", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    setClipboard({ write });
    setClipboardItem(
      class {
        blob: Blob;
        type: string;
        constructor(items: Record<string, Blob>) {
          this.type = Object.keys(items)[0];
          this.blob = items[this.type];
        }
      },
    );

    const ok = await copyImageToClipboard(
      `data:image/png;base64,${btoa("img")}`,
    );

    expect(ok).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    const [items] = write.mock.calls[0];
    expect(items).toHaveLength(1);
    expect(items[0].type).toBe("image/png");
  });

  it("reports failure without a ClipboardItem implementation", async () => {
    setClipboard({ write: vi.fn() });

    await expect(
      copyImageToClipboard(`data:image/png;base64,${btoa("img")}`),
    ).resolves.toBe(false);
  });

  it("reports failure when the clipboard write rejects", async () => {
    setClipboard({ write: vi.fn().mockRejectedValue(new Error("denied")) });
    setClipboardItem(class {});

    await expect(
      copyImageToClipboard(`data:image/png;base64,${btoa("img")}`),
    ).resolves.toBe(false);
  });

  it("reports failure for malformed image data", async () => {
    setClipboard({ write: vi.fn() });
    setClipboardItem(class {});

    await expect(copyImageToClipboard("nope")).resolves.toBe(false);
  });
});
