import { defineConfig } from "vite";
import { resolve } from "path";

export default defineConfig({
  build: {
    lib: {
      entry: resolve(import.meta.dirname, "src/index.ts"),
      name: "PDFEnhancer",
      fileName: "pdf-enhancer",
      formats: ["iife"],
    },
    outDir: "../../frontend/public/vendor/pdfjs/inject",
    emptyOutDir: true,
    sourcemap: true,
    minify: true,
  },
  test: {
    environment: "jsdom",
    globals: true,
    include: ["tests/**/*.test.ts"],
    exclude: ["node_modules", "dist"],
  },
});
