import { defineConfig } from "vitest/config";

// Office 3D wall screens: placement on all presets, data adapters, hit-testing, deep link.
//   pnpm -C ui vitest run --config vitest.office3d-wall-screens.config.ts
export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 60_000,
    include: ["src/ui/views/office3d/wall-screens/__tests__/*.test.ts"],
  },
});
