import { defineConfig } from "vitest/config";

// Every Office 3D suite, sub-folders included (engine, agent control, editor, presets, screens, voice).
//   pnpm -C ui vitest run --config vitest.office3d-redesign.config.ts
export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 60_000,
    include: ["src/ui/views/office3d/**/*.test.ts"],
  },
});
