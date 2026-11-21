import fs from "fs";
import os from "os";
import path from "path";

import { describe, it, expect } from "vitest";

import { cookieMatchesHost, isPathInside } from "../../../shared/security";

function makeRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pv-security-"));
}

describe("isPathInside", () => {
  it("accepts the root and descendants", () => {
    const root = makeRoot();
    const inside = path.join(root, "papers", "demo", "paper.pdf");
    fs.mkdirSync(path.dirname(inside), { recursive: true });
    fs.writeFileSync(inside, "x");

    try {
      expect(isPathInside(root, root)).toBe(true);
      expect(isPathInside(inside, root)).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects parents, traversal, symlinks, and missing paths", () => {
    const root = makeRoot();
    const outside = path.join(root, "..", "outside.txt");
    fs.writeFileSync(outside, "x");
    const link = path.join(root, "link");
    fs.symlinkSync(outside, link);

    try {
      expect(isPathInside(outside, root)).toBe(false);
      expect(isPathInside(link, root)).toBe(false);
      expect(isPathInside(path.join(root, "missing.txt"), root)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(outside, { force: true });
    }
  });
});

describe("cookieMatchesHost", () => {
  it("matches the exact host and subdomains, not lookalikes", () => {
    expect(cookieMatchesHost("publisher.com", "publisher.com")).toBe(true);
    expect(cookieMatchesHost(".publisher.com", "www.publisher.com")).toBe(true);
    expect(cookieMatchesHost(".publisher.com", "evilpublisher.com")).toBe(false);
    expect(cookieMatchesHost("other.com", "publisher.com")).toBe(false);
    expect(cookieMatchesHost("", "publisher.com")).toBe(false);
  });

  it("rejects a bare top-level domain", () => {
    expect(cookieMatchesHost("com", "example.com")).toBe(false);
    expect(cookieMatchesHost(".com", "example.com")).toBe(false);
  });

  it("normalizes trailing dots", () => {
    expect(cookieMatchesHost("publisher.com.", "publisher.com")).toBe(true);
    expect(cookieMatchesHost("publisher.com", "publisher.com.")).toBe(true);
  });

  it("matches IP hosts exactly only", () => {
    expect(cookieMatchesHost("127.0.0.1", "127.0.0.1")).toBe(true);
    expect(cookieMatchesHost("0.0.1", "127.0.0.1")).toBe(false);
  });
});
