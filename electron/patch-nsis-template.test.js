import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { patchTemplate } = require("./scripts/patch-nsis-template.cjs");

const SHIPPED = `    \${else}
      StrCpy $0 "$LocalAppData\\Programs"
      System::Store S
      # comment
      System::Call 'SHELL32::SHGetKnownFolderPath(g "\${FOLDERID_UserProgramFiles}", i \${KF_FLAG_CREATE}, p 0, *p .r2)i.r1'
      \${If} $1 == 0
        System::Call '*$2(&w\${NSIS_MAX_STRLEN} .s)'
        StrCpy $0 $1
        System::Call 'OLE32::CoTaskMemFree(p r2)'
      \${endif}
      System::Store L
      StrCpy $INSTDIR "$0\\\${APP_FILENAME}"
    \${endif}
`;

describe("installer template patch", () => {
  it("drops the out-of-bounds read and keeps the install folder", () => {
    expect(patchTemplate(SHIPPED)).toBe(`    \${else}
      StrCpy $0 "$LocalAppData\\Programs"
      StrCpy $INSTDIR "$0\\\${APP_FILENAME}"
    \${endif}
`);
  });
  it("is a no-op once patched and refuses a template it doesn't recognise", () => {
    const done = patchTemplate(SHIPPED);
    expect(patchTemplate(done)).toBe(done);
    expect(() => patchTemplate(SHIPPED.replace("System::Store L", "Pop $2"))).toThrow(/re-check/);
  });
  it("runs for every release build", () => {
    const cfg = readFileSync(new URL("./electron-builder.release.cjs", import.meta.url), "utf8");
    expect(cfg).toContain('require("./scripts/patch-nsis-template.cjs").patchInstalledTemplate()');
  });
});
