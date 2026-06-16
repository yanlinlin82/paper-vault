/**
 * Dev bootstrap for Electron.
 *
 * In development (npm run dev:electron), tsx loads TypeScript source directly
 * for hot-reload.
 * In production (npm start:electron or packaged), the pre-compiled dist/main.js
 * is loaded instead.
 */
const fs = require("fs");
const path = require("path");

// Development mode: always load TypeScript source via tsx for hot-reload.
// Production mode: load pre-compiled dist/main.js.
// Determined by whether NODE_ENV is explicitly set to "production".
if (process.env.NODE_ENV === "production") {
  require(path.join(__dirname, "dist", "main.js"));
} else {
  require("tsx/cjs");
  require("./main.ts");
}
