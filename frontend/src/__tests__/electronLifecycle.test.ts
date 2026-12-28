import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const mainSource = readFileSync(
  resolve(__dirname, "../../../electron/main.ts"),
  "utf8",
);

/** Extract the body of the handler whose declaration starts at *marker*. */
function extractHandlerBody(source: string, marker: string): string {
  const markerIndex = source.indexOf(marker);
  expect(markerIndex, `missing handler: ${marker}`).toBeGreaterThanOrEqual(0);
  const openIndex = source.indexOf("{", markerIndex + marker.length);
  expect(openIndex, `missing body for: ${marker}`).toBeGreaterThanOrEqual(0);

  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(openIndex + 1, index);
    }
  }
  throw new Error(`unterminated handler body for: ${marker}`);
}

describe("Electron lifecycle and quit handlers", () => {
  it("marks the app as quitting before before-quit cleans up child processes", () => {
    const body = extractHandlerBody(mainSource, 'app.on("before-quit"');
    const quittingIndex = body.search(/\bisQuitting\s*=\s*true\b/);
    const cleanupIndex = body.search(/\bcleanup\s*\(\s*\)/);

    expect(quittingIndex).toBeGreaterThanOrEqual(0);
    expect(cleanupIndex).toBeGreaterThan(quittingIndex);
  });

  it("guards quit-app with the main-window sender check", () => {
    const body = extractHandlerBody(mainSource, 'ipcMain.handle("quit-app"');
    const guardIndex = body.search(/isMainWindowSender\(event\)/);
    const quitIndex = body.search(/app\.quit\(\)/);

    expect(body).toMatch(/if\s*\(\s*!isMainWindowSender\(event\)\s*\)\s*return\b/);
    expect(guardIndex).toBeGreaterThanOrEqual(0);
    expect(quitIndex).toBeGreaterThan(guardIndex);
  });

  it("creates a window on second-instance when no window exists", () => {
    const body = extractHandlerBody(mainSource, 'app.on("second-instance"');
    const nullBranch = body.match(/if\s*\(\s*!mainWindow\s*\)\s*\{([\s\S]*?)\}/);

    expect(nullBranch, "second-instance has no !mainWindow branch").not.toBeNull();
    expect(nullBranch![1]).toMatch(/createWindow\s*\(/);
  });

  it("restores the saved URL hash in packaged builds as well as dev", () => {
    const packagedLoad = mainSource.match(/mainWindow\.loadFile\(([\s\S]*?)\);/);
    expect(packagedLoad, "missing packaged loadFile call").not.toBeNull();
    expect(packagedLoad![1]).toContain("saved?.hash");

    const devLoad = mainSource.match(/mainWindow\.loadURL\(`\$\{devUrl\}\$\{hash\}`\)/);
    expect(devLoad).not.toBeNull();
  });
});
