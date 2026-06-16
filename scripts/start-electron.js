#!/usr/bin/env node
/**
 * Start the production Electron app.
 *
 * If the Electron TypeScript code or frontend is not built yet,
 * it will be built automatically before launching.
 *
 * Usage: npm run start:electron
 */

const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const ELECTRON_DIST = path.join(PROJECT_ROOT, "electron", "dist", "main.js");
const FRONTEND_DIST = path.join(PROJECT_ROOT, "frontend", "dist");

let needsBuild = false;

if (!fs.existsSync(ELECTRON_DIST)) {
  console.log("[start] Electron dist not found, building TypeScript...");
  execSync("npx tsc -p electron/tsconfig.json", {
    cwd: PROJECT_ROOT,
    stdio: "inherit",
  });
  needsBuild = true;
}

if (
  !fs.existsSync(path.join(FRONTEND_DIST, "index.html"))
) {
  console.log("[start] Frontend dist not found, building frontend...");
  execSync("npm --prefix frontend run build", {
    cwd: PROJECT_ROOT,
    stdio: "inherit",
  });
  needsBuild = true;
}

if (needsBuild) {
  console.log("[start] Build complete, starting Electron...");
}

// Run the Electron app in production mode (no Vite dev server)
const env = { ...process.env, NODE_ENV: "production" };
execSync("npx electron .", { cwd: PROJECT_ROOT, stdio: "inherit", env });
