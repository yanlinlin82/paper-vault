/**
 * Dev bootstrap for Electron.
 *
 * In development, tsx loads TypeScript source directly.
 * In production, the pre-compiled dist/main.js is loaded instead.
 */
const fs = require("fs");
const path = require("path");

const distMain = path.join(__dirname, "dist", "main.js");

if (fs.existsSync(distMain)) {
  // Production mode: load pre-compiled JavaScript
  require(distMain);
} else {
  // Development mode: load TypeScript source via tsx
  require("tsx/cjs");
  require("./main.ts");
}
