import { afterEach, describe, expect, it, vi } from "vitest";

import { copyText, legacyCopyText } from "../clipboard";

const clipboardDescriptor = Object.getOwnPropertyDescriptor(
  navigator,
  "clipboard",
);
const execCommandDescriptor = Object.getOwnPropertyDescriptor(
  document,
  "execCommand",
);

function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value,
  });
}

function setExecCommand(value: unknown): void {
  Object.defineProperty(document, "execCommand", {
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
  if (execCommandDescriptor) {
    Object.defineProperty(document, "execCommand", execCommandDescriptor);
  } else {
    delete (document as unknown as { execCommand?: unknown }).execCommand;
  }
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("legacyCopyText", () => {
  it("copies through a focused textarea and removes it", () => {
    let selectedValue = "";
    setExecCommand(
      vi.fn(() => {
        const area = document.querySelector("textarea");
        selectedValue = area?.value ?? "";
        return true;
      }),
    );

    expect(legacyCopyText("hello world")).toBe(true);
    expect(selectedValue).toBe("hello world");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("reports failure when the copy command throws", () => {
    setExecCommand(
      vi.fn(() => {
        throw new Error("denied");
      }),
    );

    expect(legacyCopyText("x")).toBe(false);
    expect(document.querySelector("textarea")).toBeNull();
  });
});

describe("copyText", () => {
  it("uses the async clipboard API when available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });

    await expect(copyText("https://example.org")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("https://example.org");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("falls back to the legacy path when the async API rejects", async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error("denied")) });
    setExecCommand(vi.fn().mockReturnValue(true));

    await expect(copyText("fallback")).resolves.toBe(true);
    expect(document.execCommand).toHaveBeenCalledWith("copy");
  });

  it("falls back when the async API is unavailable", async () => {
    setClipboard(undefined);
    setExecCommand(vi.fn().mockReturnValue(true));

    await expect(copyText("no api")).resolves.toBe(true);
    expect(document.execCommand).toHaveBeenCalledWith("copy");
  });
});
