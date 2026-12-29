import { defineConfig } from "vite";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";
import fs from "fs";
import http from "http";
import os from "os";
import { resolve } from "path";

import { instanceFilePath } from "./shared/instancePath";

/**
 * Backend URL for the dev proxy.
 *
 * The Electron shell picks a free port at startup and publishes it in the
 * instance file, so the target is resolved per request instead of being fixed
 * to a port that another local service may already hold.  A missing or stale
 * file resolves to `VITE_API_URL` (default: the old fixed port 8000).
 */
function devApiTarget(): string {
  try {
    const file = instanceFilePath(process.env, os.homedir(), process.platform);
    const doc = JSON.parse(fs.readFileSync(file, "utf-8")) as {
      api_url?: unknown;
    };
    if (typeof doc.api_url === "string" && doc.api_url) {
      return doc.api_url;
    }
  } catch {
    // No instance file yet: fall through to the configured default.
  }
  return process.env.VITE_API_URL || "http://localhost:8000";
}

/**
 * Forward `/api` and `/static` to the dev backend.
 *
 * Vite 8's `server.proxy` resolves `target` once (its `router` option is gone),
 * which cannot follow a port picked at runtime, so this registers a small
 * per-request proxy middleware instead.  Dev needs it because the pdf.js
 * viewer iframe (same origin as the Vite page) asks for the PDF by a relative
 * path.
 */
function devApiProxy(): Plugin {
  return {
    name: "dev-api-proxy",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? "";
        if (!url.startsWith("/api") && !url.startsWith("/static")) {
          return next();
        }
        const target = new URL(devApiTarget());
        const headers = { ...req.headers, host: target.host };
        const proxyReq = http.request(
          {
            protocol: target.protocol,
            hostname: target.hostname,
            port: target.port || 80,
            path: url,
            method: req.method,
            headers,
          },
          (proxyRes) => {
            const responseHeaders = { ...proxyRes.headers };
            delete responseHeaders.connection;
            delete responseHeaders["transfer-encoding"];
            res.writeHead(proxyRes.statusCode ?? 502, responseHeaders);
            proxyRes.pipe(res);
          },
        );
        proxyReq.on("error", (err) => {
          if (!res.headersSent) {
            res.statusCode = 502;
            res.setHeader("content-type", "text/plain");
            res.end(`dev proxy: ${err.message}`);
          } else {
            res.end();
          }
        });
        req.pipe(proxyReq);
      });
    },
  };
}

// Packaged builds load the renderer over file://, where Electron's
// webRequest-based CSP does not reliably apply.  Inject a CSP <meta> into the
// built HTML so the shipped renderer is never policy-free.
const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: http://127.0.0.1:*",
  "font-src 'self' data:",
  "connect-src 'self' http://127.0.0.1:*",
  "frame-src 'self' http://127.0.0.1:*",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");

const injectCsp = {
  name: "inject-production-csp",
  apply: "build" as const,
  transformIndexHtml(html: string) {
    return html.replace(
      "<head>",
      `<head>\n    <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />`,
    );
  },
};

export default defineConfig({
  root: resolve(__dirname, "frontend"),
  base: "./",
  plugins: [react(), injectCsp, devApiProxy()],
  build: {
    outDir: resolve(__dirname, ".vite/renderer"),
    emptyOutDir: true,
  },
});
