import { defineConfig } from "vite";
import { resolve } from "path";

export default defineConfig({
  build: {
    outDir: ".vite/build",
    emptyOutDir: true,
    lib: {
      entry: resolve(__dirname, "electron/main.ts"),
      formats: ["cjs"],
      fileName: () => "index.cjs",
    },
    rollupOptions: {
      external: [
        "electron",
        "child_process",
        "crypto",
        "fs",
        "http",
        "net",
        "os",
        "path",
      ],
    },
  },
});
