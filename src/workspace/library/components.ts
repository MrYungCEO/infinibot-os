/** Turns a registry record into an editable section for the user's app. */
import fs from "node:fs";
import path from "node:path";

import { forgeRoot } from "../forge/ui-forge.js";

type ComponentRecord = {
  id: string;
  library: string;
  name: string;
  license?: string;
  license_class?: string;
  category?: string | null;
  status?: string;
  source_url?: string;
  kit_group?: string;
  kit_path?: string;
  kit_export?: string;
  demo_props?: Record<string, unknown> | null;
};

export type SectionSource = {
  record: ComponentRecord;
  code: string;
  /** Component sources copied next to it, relative to ib-library/src. */
  vendor: Record<string, string>;
  bleed: boolean;
};

export const COMPONENT_ID_RE = /^[a-z0-9-]+\/[a-z0-9][a-z0-9._-]*$/i;

export function readComponentRecord(id: string): ComponentRecord {
  if (!COMPONENT_ID_RE.test(id)) throw new Error("Unknown component");
  const file = path.join(forgeRoot(), "registry", "data", "components", id, "record.json");
  let rec: ComponentRecord;
  try {
    rec = JSON.parse(fs.readFileSync(file, "utf8")) as ComponentRecord;
  } catch {
    throw new Error("This component is not in the library any more.");
  }
  if (rec.status !== "ok")
    throw new Error("This component did not pass the library's checks, so it can't be added.");
  return rec;
}

/** Only well-checked components can be added: the registry also keeps rejected ones. */
export function isUsable(id: string): boolean {
  try {
    readComponentRecord(id);
    return true;
  } catch {
    return false;
  }
}

/** Demo data sometimes carries a colour in a text prop ("accent": "#6366f1" is a word to highlight in the kit). */
export function cleanProps(props: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(props).filter(
      ([k, v]) =>
        !(
          typeof v === "string" &&
          /^#[0-9a-f]{3,8}$/i.test(v) &&
          !/colou?r|fill|stroke|from|to/i.test(k)
        ),
    ),
  );
}

const HEADLINE = `        <div className="pointer-events-none relative z-10 mx-auto max-w-3xl px-6 text-center">
          <h2 className="font-display text-4xl font-semibold tracking-tight text-ink sm:text-6xl">Your headline here</h2>
          <p className="mx-auto mt-4 max-w-xl text-base text-ink-muted sm:text-lg">One clear sentence about what you offer and who it is for.</p>
        </div>
`;

const FULL = new Set(["background", "hero", "footer", "navigation", "logo-cloud"]);

export function sectionSource(id: string): SectionSource {
  const record = readComponentRecord(id);
  const dir = path.join(forgeRoot(), "registry", "data", "components", id);
  const credit =
    `${record.name}${record.library === "kit" ? " (InfiniBot kit)" : ` from ${record.library}, ${record.license ?? "see source"}. ${record.source_url ?? ""}`}`.trim();
  const head = `// @ts-nocheck\n// ${credit}\n// Change the text and data here, then press "Rebuild" in App Builder > Library.\n`;
  const props = cleanProps(record.demo_props ?? {});
  const category = record.category ?? "";
  const vendor: Record<string, string> = {};

  if (record.library === "kit" && record.kit_path && category !== "background") {
    const name = record.kit_export ?? record.name;
    const website = record.kit_group === "website";
    return {
      record,
      vendor,
      bleed: website,
      code: `${head}import { ${name} } from ${JSON.stringify(record.kit_path)};\n\nconst content = ${JSON.stringify(props, null, 2)};\n\nexport default function Section() {\n  return <${name} {...content} />;\n}\n`,
    };
  }

  const demoFile = path.join(dir, "demo.tsx");
  if (!fs.existsSync(demoFile)) throw new Error("This component has no example to add yet.");
  let code = fs
    .readFileSync(demoFile, "utf8")
    .replace(
      'className="flex h-full w-full items-center justify-center"',
      'className="flex w-full items-center justify-center"',
    )
    .replace(
      /(className="relative flex) min-h-\[260px\] min-w-\[\d+px\] max-w-\[\d+px\] items-center justify-center p-8"/,
      '$1 w-full max-w-5xl items-center justify-center"',
    )
    .replace(/\bmin-w-\[\d{3,}px\]/g, "min-w-0");
  if (category === "background") {
    code = code
      .replace(
        'className="relative h-full w-full overflow-hidden"',
        'className="relative flex min-h-[520px] w-full items-center justify-center overflow-hidden"',
      )
      .replace(
        /(\n\s*)<\/div>(\s*<\/div>\s*\);)/,
        (_m, a: string, b: string) => `\n${HEADLINE}${a.replace(/^\n/, "")}</div>${b}`,
      );
  } else
    code = code.replace(
      'className="relative h-full w-full overflow-hidden"',
      'className="relative min-h-[440px] w-full overflow-hidden"',
    );

  // The component's own files are copied so the owner (or the agent) can change them.
  const base = path.join(dir, "src");
  const copy = (d: string, rel: string) => {
    for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) copy(f, `${rel}${e.name}/`);
      else if (/\.(tsx?|jsx?|css|json)$/.test(e.name)) {
        const src = fs.readFileSync(f, "utf8");
        vendor[`vendor/${record.library}/${rel}${e.name}`] =
          /\.(tsx?|jsx?)$/.test(e.name) && !src.startsWith("// @ts-nocheck")
            ? `// @ts-nocheck\n${src}`
            : src;
      }
    }
  };
  copy(base, "");
  return { record, code: head + code, vendor, bleed: FULL.has(category) };
}
