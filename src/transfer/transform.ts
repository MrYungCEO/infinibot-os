/**
 * Content transforms applied while exporting/importing:
 *  - splitConfigSecrets / mergeConfigSecrets: secrets never sit in the plaintext
 *    part of a bundle; they're replaced by a placeholder and carried encrypted.
 *  - path rewriting: absolute source paths (state dir, home, workspaces) are
 *    re-pointed at the target's equivalents in config + text files.
 *  - disarmLive: trading plugins (Infinitrade) always arrive with LIVE disarmed.
 */

export const SECRET_PLACEHOLDER = "__IB_TRANSFER_SECRET__";

// Key names that hold a credential (matched on the END of the key, so
// `maxTokens`, `tokenizer`, `refreshMs` or `cookieName` are left alone).
const SECRET_KEY =
  /(token|password|passwd|passphrase|secret|api.?key|private.?key|signing.?key|session.?key|cookies?|credentials?|webhook(url)?|dsn|pin)$/i;
// Value shapes that are credentials whatever the key is called.
const SECRET_VALUE =
  /^(sk-|sk_|rk_|pk_live_|xox[abprs]-|ghp_|gho_|ghs_|github_pat_|glpat-|AIza|ya29\.|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|ntn_|secret_|whsec_|tskey-)/;
const SECRET_CONTAINER = /^(env|headers)$/i;

export type ConfigSecret = { path: (string | number)[]; value: unknown };

function isEnvRef(v: string): boolean {
  return /^\$\{[A-Z0-9_]+\}$/.test(v.trim());
}

/** Returns a deep copy with secrets replaced, plus the extracted secrets. */
export function splitConfigSecrets(input: unknown): { redacted: unknown; secrets: ConfigSecret[] } {
  const secrets: ConfigSecret[] = [];
  const walk = (node: unknown, path: (string | number)[], inContainer: boolean): unknown => {
    if (Array.isArray(node)) return node.map((v, i) => walk(v, [...path, i], inContainer));
    if (node && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        const p = [...path, k];
        const sensitive =
          inContainer || SECRET_KEY.test(k) || (typeof v === "string" && SECRET_VALUE.test(v));
        if (
          sensitive &&
          typeof v === "string" &&
          v.length > 0 &&
          !isEnvRef(v) &&
          v !== SECRET_PLACEHOLDER
        ) {
          secrets.push({ path: p, value: v });
          out[k] = SECRET_PLACEHOLDER;
          continue;
        }
        out[k] = walk(v, p, SECRET_CONTAINER.test(k) || inContainer);
      }
      return out;
    }
    return node;
  };
  return { redacted: walk(input, [], false), secrets };
}

export function setPath(
  obj: Record<string, unknown>,
  path: (string | number)[],
  value: unknown,
): boolean {
  let cur: unknown = obj;
  for (let i = 0; i < path.length - 1; i += 1) {
    if (!cur || typeof cur !== "object") return false;
    cur = (cur as Record<string, unknown>)[path[i] as string];
  }
  if (!cur || typeof cur !== "object") return false;
  (cur as Record<string, unknown>)[path[path.length - 1] as string] = value;
  return true;
}

/** Put secrets back; any placeholder left without a secret is removed. Returns counts. */
export function mergeConfigSecrets(
  config: Record<string, unknown>,
  secrets: ConfigSecret[] | null,
): { restored: number; dropped: number; droppedPaths: (string | number)[][] } {
  let restored = 0;
  for (const s of secrets ?? []) if (setPath(config, s.path, s.value)) restored += 1;
  const droppedPaths: (string | number)[][] = [];
  const strip = (node: unknown, at: (string | number)[]) => {
    if (Array.isArray(node)) {
      node.forEach((v, i) => strip(v, [...at, i]));
      return;
    }
    if (node && typeof node === "object") {
      const rec = node as Record<string, unknown>;
      for (const [k, v] of Object.entries(rec)) {
        if (v === SECRET_PLACEHOLDER) {
          delete rec[k];
          droppedPaths.push([...at, k]);
        } else strip(v, [...at, k]);
      }
    }
  };
  strip(config, []);
  return { restored, dropped: droppedPaths.length, droppedPaths };
}

/**
 * A secret the schema REQUIRES (e.g. a Gmail account's refreshToken) can't just be
 * dropped, or the whole config stops loading. Put an empty value back at exactly
 * those paths (the feature then asks to reconnect) and say which ones.
 */
export function repairRequiredSecrets(
  config: Record<string, unknown>,
  droppedPaths: (string | number)[][],
  validate: (c: unknown) => { ok: boolean; issues?: { path: string; message: string }[] },
): string[] {
  const fixed: string[] = [];
  for (let round = 0; round < 3; round += 1) {
    const v = validate(config);
    if (v.ok || !v.issues?.length) break;
    let changed = false;
    for (const issue of v.issues) {
      const hit = droppedPaths.find((p) => p.join(".") === issue.path);
      if (hit && setPath(config, hit, "")) {
        fixed.push(issue.path);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return fixed;
}

/** Config keys that describe the host, not the user's setup: the target keeps its own. */
export const MACHINE_CONFIG_KEYS = [
  "gateway",
  "localRuntimes",
  "federation",
  "meta",
  "wizard",
  "browser",
] as const;

export type PathMap = { from: string; to: string }[];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Build a text rewriter for absolute paths. Longest prefixes first. Windows
 * sources (C:\Users\me\…) are also matched in their JSON-escaped form and the
 * remainder of the path is converted to forward slashes for POSIX targets.
 */
export function makePathRewriter(
  map: PathMap,
): ((text: string, json?: boolean) => { text: string; hits: number }) | null {
  const pairs = map
    .filter((m) => m.from && m.to && m.from !== m.to)
    .sort((a, b) => b.from.length - a.from.length);
  if (!pairs.length) return null;
  // A replacement written into JSON text must itself be JSON-escaped: a Windows
  // target like C:\Users\me written raw yields "\U…", an invalid escape that
  // breaks JSON.parse and rolls the whole import back.
  const jsonStr = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const rules: {
    re: RegExp;
    fn: (m: string, rest: string | undefined, json: boolean) => string;
  }[] = [];
  for (const { from, to } of pairs) {
    const win = /^[A-Za-z]:\\/.test(from) || from.includes("\\");
    const targetWin = /^[A-Za-z]:\\/.test(to);
    if (win) {
      const jsonEsc = from.replace(/\\/g, "\\\\");
      const seg = targetWin ? (r: string) => r : (r: string) => r.replace(/\\\\/g, "/");
      // Matched in its JSON-escaped form, so the result is always written escaped.
      rules.push({
        re: new RegExp(`${escapeRe(jsonEsc)}((?:\\\\\\\\[^\\\\"\\s]+)*)`, "g"),
        fn: (_m, rest = "") => `${jsonStr(to)}${seg(rest)}`,
      });
      const segRaw = targetWin ? (r: string) => r : (r: string) => r.replace(/\\/g, "/");
      rules.push({
        re: new RegExp(`${escapeRe(from)}((?:\\\\[^\\\\"\\s]+)*)`, "g"),
        fn: (_m, rest = "", json) => {
          const out = `${to}${segRaw(rest)}`;
          return json ? jsonStr(out) : out;
        },
      });
    } else {
      // Only rewrite on a path boundary: /home/a must not touch /home/ab.
      rules.push({
        re: new RegExp(`${escapeRe(from)}(?=$|[/"'\\s,)\\]}:;])`, "g"),
        fn: (_m, _rest, json) => (json ? jsonStr(to) : to),
      });
    }
  }
  return (text: string, json = false) => {
    let hits = 0;
    let out = text;
    for (const r of rules) {
      out = out.replace(r.re, (m, rest) => {
        hits += 1;
        return r.fn(m, typeof rest === "string" ? rest : undefined, json);
      });
    }
    return { text: out, hits };
  };
}

/** Files whose text is JSON (rewritten paths must be JSON-escaped). */
export function isJsonText(rel: string): boolean {
  return /\.(json|jsonl|json5)$/i.test(rel);
}

/** Text-like files we rewrite paths in (DBs/binaries are never touched). */
export function isRewritableText(rel: string, size: number): boolean {
  return size <= 32 * 1024 * 1024 && /\.(json|jsonl|json5|md|ya?ml|txt|toml|ini|env)$/i.test(rel);
}

/** Plugins whose data can place real-money orders. */
export const TRADING_PLUGINS = new Set(["infinitrade", "omnitrade"]);

/**
 * Force LIVE trading off in a parsed JSON document. Any `live: { armed: true }`
 * (copier sources/routes, auto-trade) and any `liveArmed`/`armed: true` flag is
 * cleared, along with the arming phrase/time, so the user must re-arm on the
 * target with the typed phrase. Returns how many flags were cleared.
 */
export function disarmLive(doc: unknown): number {
  let cleared = 0;
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== "object") return;
    const rec = node as Record<string, unknown>;
    for (const [k, v] of Object.entries(rec)) {
      if (k === "live" && v && typeof v === "object" && !Array.isArray(v)) {
        const live = v as Record<string, unknown>;
        if ("armed" in live) {
          if (live.armed === true) cleared += 1;
          live.armed = false;
          delete live.armedAt;
          delete live.phrase;
          live.disarmedBy = "instance-transfer";
        }
      } else if ((k === "liveArmed" || k === "armed" || k === "liveTradingArmed") && v === true) {
        rec[k] = false;
        cleared += 1;
      } else {
        walk(v);
      }
    }
  };
  walk(doc);
  return cleared;
}

/** Stable copy without arming state — used to prove copier state is otherwise identical. */
export function stripLiveState(doc: unknown): unknown {
  const copy = JSON.parse(JSON.stringify(doc ?? null)) as unknown;
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    const rec = node as Record<string, unknown>;
    for (const [k, v] of Object.entries(rec)) {
      if (
        k === "live" &&
        v &&
        typeof v === "object" &&
        !Array.isArray(v) &&
        "armed" in (v as object)
      ) {
        const live = v as Record<string, unknown>;
        delete live.armed;
        delete live.armedAt;
        delete live.phrase;
        delete live.disarmedBy;
      } else if (k === "liveArmed" || k === "armed" || k === "liveTradingArmed") {
        delete rec[k];
      } else walk(v);
    }
  };
  walk(copy);
  return copy;
}

/** Count armed flags without changing anything. */
export function countArmed(doc: unknown): number {
  return disarmLive(JSON.parse(JSON.stringify(doc ?? null)));
}
