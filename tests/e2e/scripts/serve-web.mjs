#!/usr/bin/env node
/**
 * A minimal static file server for e2e tests.
 *
 * Serves the production frontend (frontend/dist) and proxies /api/* requests
 * to the Python backend.  No extra dependencies beyond Node.js built-ins.
 *
 * Usage:
 *   node tests/e2e/scripts/serve-web.mjs \
 *     --frontend-dir ./frontend/dist \
 *     --api-target http://127.0.0.1:8000 \
 *     --port 4173
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
function getArg(name, fallback) {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : fallback;
}

const FRONTEND_DIR = path.resolve(getArg("--frontend-dir", "./frontend/dist"));
const API_TARGET = getArg("--api-target", "http://127.0.0.1:8000");
const PORT = parseInt(getArg("--port", "4173"), 10);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js":   "application/javascript; charset=utf-8",
  ".css":  "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png":  "image/png",
  ".jpg":  "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif":  "image/gif",
  ".svg":  "image/svg+xml",
  ".ico":  "image/x-icon",
  ".woff": "font/woff",
  ".woff2":"font/woff2",
  ".mjs":  "application/javascript; charset=utf-8",
  ".map":  "application/octet-stream",
};

function mimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || "application/octet-stream";
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // Proxy API requests to the Python backend
  if (url.pathname.startsWith("/api")) {
    const proxyReq = http.request(
      API_TARGET + url.pathname + url.search,
      {
        method: req.method,
        headers: { ...req.headers, host: new URL(API_TARGET).host },
      },
      (proxyRes) => {
        // Forward response headers (skip transfer-encoding for simplicity)
        res.writeHead(proxyRes.statusCode, proxyRes.statusMessage, proxyRes.headers);
        proxyRes.pipe(res);
      }
    );
    proxyReq.on("error", (err) => {
      console.error("[serve] Proxy error:", err.message);
      res.writeHead(502, { "Content-Type": "text/plain" });
      res.end(`Proxy error: ${err.message}`);
    });
    // Forward request body for POST/PUT/DELETE
    req.pipe(proxyReq);
    return;
  }

  // Serve static files from the frontend dist directory.
  // For SPA routing: if the path doesn't match a file, serve index.html.
  let filePath = path.join(FRONTEND_DIR, url.pathname === "/" ? "index.html" : url.pathname);

  if (!fs.existsSync(filePath)) {
    // SPA fallback
    filePath = path.join(FRONTEND_DIR, "index.html");
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": mimeType(filePath) });
    res.end(data);
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[serve-web] Serving ${FRONTEND_DIR} on http://127.0.0.1:${PORT}`);
  console.log(`[serve-web] API proxy -> ${API_TARGET}`);
});
