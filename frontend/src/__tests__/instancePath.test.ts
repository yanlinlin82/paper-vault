import { describe, expect, it } from "vitest";

import { instanceFilePath } from "../../../shared/instancePath";

describe("instanceFilePath", () => {
  it("prefers the explicit override", () => {
    expect(
      instanceFilePath(
        { PAPER_VAULT_INSTANCE_FILE: "/tmp/custom-instance.json" },
        "/home/user",
      ),
    ).toBe("/tmp/custom-instance.json");
  });

  it("uses the XDG runtime directory when present", () => {
    expect(
      instanceFilePath({ XDG_RUNTIME_DIR: "/run/user/1000" }, "/home/user"),
    ).toBe("/run/user/1000/paper-vault/instance.json");
  });

  it("falls back to the user state directory", () => {
    expect(instanceFilePath({}, "/home/user")).toBe(
      "/home/user/.local/state/paper-vault/instance.json",
    );
  });

  it("uses the Windows separator for a win32 platform", () => {
    expect(instanceFilePath({}, "C:\\Users\\user", "win32")).toBe(
      "C:\\Users\\user\\.local\\state\\paper-vault\\instance.json",
    );
  });
});
