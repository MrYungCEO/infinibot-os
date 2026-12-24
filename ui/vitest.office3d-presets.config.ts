import { defineConfig } from "vitest/config";

// Office 3D presets + editor (branch B): pure logic, node env.
//   pnpm -C ui vitest run --config vitest.office3d-presets.config.ts
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/ui/views/office3d/presets/__tests__/*.test.ts", "src/ui/views/office3d/editor/__tests__/*.test.ts"],
  },
});
