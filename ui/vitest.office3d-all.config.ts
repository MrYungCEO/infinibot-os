import { defineConfig } from "vitest/config";

// Every Office 3D unit suite (engine, walk, binding, wall screens). Generous timeouts: the
// picking test builds a full office scene, which is slow when the machine is loaded.
//   pnpm -C ui vitest run --config vitest.office3d-all.config.ts
export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 60_000,
    include: ["src/ui/views/office3d/*.test.ts", "src/ui/views/office3d/wall-screens/__tests__/*.test.ts"],
  },
});
