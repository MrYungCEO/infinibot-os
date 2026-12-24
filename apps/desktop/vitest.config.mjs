import { defineConfig } from "vitest/config";

// Pure-logic tests for the desktop shell (dock math, etc.). Root config only scans src/.
export default defineConfig({
  test: {
    root: new URL(".", import.meta.url).pathname,
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
