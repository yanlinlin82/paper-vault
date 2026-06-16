/**
 * Dev bootstrap for Electron.
 *
 * In development (npm run dev:electron), tsx loads TypeScript source directly
 * for hot-reload.
 * In production (npm start:electron or packaged), the pre-compiled dist/main.js
 * is loaded instead.
 */
const { app } = require("electron");
const path = require("path");

const distMain = path.join(__dirname, "dist", "main.js");
if (app.isPackaged || process.env.NODE_ENV === "production") {
  require(distMain);
} else {
  require("tsx/cjs");
  require("./main.ts");
}
