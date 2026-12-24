import { defineConfig } from "vitest/config";

// Agent UI control: document resolver + item deep links (node), and the
// shadow-DOM element resolver / guards (real Chromium):
//   pnpm -C ui vitest run --config vitest.uicontrol.config.ts --maxWorkers 2
//   PLAYWRIGHT_CHROMIUM_PATH=/opt/google/chrome/chrome pnpm -C ui vitest run --config vitest.browser.config.ts src/ui/control-bus-dom.browser.test.ts
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/ui/views/documents/doc-resolve.test.ts", "src/ui/deep-link-query.test.ts"],
  },
});
