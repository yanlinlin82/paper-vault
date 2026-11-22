import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    // pdf-enhancer has its own vitest config; do not collect its tests here
    // (the root setup file and jsdom environment do not apply to them).
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./src/test-setup.ts"],
    css: true,
    pool: "forks",
    singleFork: false,
    // Node >= 25 defines an experimental `localStorage` getter on globalThis
    // (returns undefined without --localstorage-file). vitest's jsdom environment
    // then skips copying the real jsdom storage, so tests see `undefined`.
    // Disabling the experimental web storage restores jsdom's localStorage.
    execArgv: ["--no-experimental-webstorage"],
  },
});
