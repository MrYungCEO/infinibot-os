import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// Only the agent UI-control DOM resolver suite, in real Chromium:
//   PLAYWRIGHT_CHROMIUM_PATH=/opt/google/chrome/chrome pnpm -C ui vitest run --config vitest.uicontrol.browser.config.ts
export default defineConfig({
  test: {
    include: ["src/ui/control-bus-dom.browser.test.ts"],
    testTimeout: 20_000,
    browser: {
      enabled: true,
      provider: playwright(
        process.env.PLAYWRIGHT_CHROMIUM_PATH
          ? { launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } }
          : {},
      ),
      instances: [{ browser: "chromium", name: "chromium" }],
      headless: true,
      ui: false,
    },
  },
});
