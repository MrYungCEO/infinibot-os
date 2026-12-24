import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RuntimeDeps } from "./drivers.js";
import type { LocalLoadSettings } from "./model-params.js";

const DROP_IN = "infinibot-load.conf";

const FLAGS: Array<[keyof LocalLoadSettings, string]> = [
  ["contextLength", "--max-model-len"],
  ["gpuMemoryFraction", "--gpu-memory-utilization"],
  ["batchSize", "--max-num-batched-tokens"],
];

/** The effective ExecStart: last non-empty one, continuation lines joined. */
export function extractExecStart(unitText: string): string | null {
  const lines = unitText.split("\n");
  let found: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i]!.match(/^ExecStart=(.*)$/);
    if (!m) continue;
    let cmd = m[1]!;
    while (cmd.trimEnd().endsWith("\\") && i + 1 < lines.length) {
      i += 1;
      cmd = `${cmd.trimEnd().slice(0, -1).trimEnd()} ${lines[i]!.trim()}`;
    }
    if (cmd.trim()) found = cmd.trim();
  }
  return found;
}

export function rewriteExecStart(cmd: string, load: LocalLoadSettings): string {
  let out = cmd;
  for (const [key, flag] of FLAGS) {
    const value = load[key];
    if (value === undefined) continue;
    const re = new RegExp(`${flag}[\\s=]+\\S+`);
    out = re.test(out) ? out.replace(re, `${flag} ${value}`) : `${out} ${flag} ${value}`;
  }
  return out;
}

export function readExecFlag(cmd: string | null, flag: string): number | undefined {
  const m = cmd?.match(new RegExp(`${flag}[\\s=]+([\\d.]+)`));
  const v = m ? Number(m[1]) : Number.NaN;
  return Number.isFinite(v) ? v : undefined;
}

function unitDir(home = os.homedir()): string {
  return path.join(home, ".config/systemd/user");
}

function unitName(unit: string): string {
  return unit.endsWith(".service") ? unit : `${unit}.service`;
}

/** Base unit + drop-ins except ours: the command the owner wrote. */
export function readBaseExecStart(unit: string, home?: string): string | null {
  const dir = unitDir(home);
  const name = unitName(unit);
  let text = "";
  try {
    text = fs.readFileSync(path.join(dir, name), "utf8");
  } catch {
    return null;
  }
  try {
    const drop = path.join(dir, `${name}.d`);
    for (const f of fs
      .readdirSync(drop)
      .filter((x) => x.endsWith(".conf") && x !== DROP_IN)
      .sort()) {
      text += `\n${fs.readFileSync(path.join(drop, f), "utf8")}`;
    }
  } catch {
    // no drop-ins
  }
  return extractExecStart(text);
}

/**
 * vLLM's load settings are server flags, so they live in a systemd drop-in that
 * re-declares ExecStart. The owner's unit file is never edited; removing the
 * drop-in is a full reset. Takes effect at the engine's next start.
 */
export async function applyVllmLoadSettings(
  deps: RuntimeDeps,
  unit: string,
  load: LocalLoadSettings | undefined,
  home?: string,
): Promise<void> {
  const name = unitName(unit);
  const dir = path.join(unitDir(home), `${name}.d`);
  const file = path.join(dir, DROP_IN);
  const relevant = FLAGS.some(([k]) => load?.[k] !== undefined);
  if (!relevant) {
    fs.rmSync(file, { force: true });
  } else {
    const base = readBaseExecStart(unit, home);
    if (!base) throw new Error(`can't read ExecStart of ${name}`);
    fs.mkdirSync(dir, { recursive: true });
    const body = `# Written by InfiniBot (model settings). Delete to go back to the unit's own values.\n[Service]\nExecStart=\nExecStart=${rewriteExecStart(base, load!)}\n`;
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, file);
  }
  const r = await deps.exec("systemctl", ["--user", "daemon-reload"], { timeoutMs: 30_000 });
  if (r.code !== 0) throw new Error(`systemctl daemon-reload failed: ${r.stderr.trim()}`);
}
