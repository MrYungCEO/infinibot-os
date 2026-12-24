/**
 * ConfigStore deps over the RAW infinibot.json (unresolved `${ENV}` refs and
 * no runtime defaults), so a replicated write never bakes a node's resolved
 * secrets or defaults into the file.
 */

import fs from "node:fs";
import path from "node:path";
import type { ConfigStoreDeps } from "./stores/config-store.js";

export function rawConfigDeps(params: {
  file: string;
  parse: (raw: string) => unknown;
  validate: (cfg: unknown) => string[];
  pluginAvailable: (id: string) => boolean;
}): ConfigStoreDeps {
  const { file } = params;
  return {
    read() {
      try {
        const v = params.parse(fs.readFileSync(file, "utf-8"));
        return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    },
    validate: (cfg) => params.validate(cfg),
    write(cfg) {
      try {
        fs.copyFileSync(file, `${file}.replica.bak`);
      } catch {
        /* first write */
      }
      const tmp = path.join(path.dirname(file), `.infinibot.json.replica-${process.pid}.tmp`);
      fs.writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
      try {
        fs.renameSync(tmp, file);
      } catch {
        fs.copyFileSync(tmp, file);
        fs.rmSync(tmp, { force: true });
      }
    },
    pluginAvailable: params.pluginAvailable,
  };
}

/** "path: message" strings from a validateConfigObject* result. */
export function issuesFromValidation(res: unknown): string[] {
  const r = res as { ok?: boolean; issues?: Array<{ path?: string; message?: string }> } | null;
  if (!r || r.ok) return [];
  return (r.issues ?? []).map((i) => `${i.path ?? ""}: ${i.message ?? "invalid"}`);
}
