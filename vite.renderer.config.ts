import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "path";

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
  plugins: [react(), injectCsp],
  build: {
    outDir: resolve(__dirname, ".vite/renderer"),
    emptyOutDir: true,
  },
  server: {
    proxy: {
      "/api": {
        target: "http://localhost:8000",
        changeOrigin: true,
      },
      "/static": {
        target: "http://localhost:8000",
        changeOrigin: true,
      },
    },
  },
});
