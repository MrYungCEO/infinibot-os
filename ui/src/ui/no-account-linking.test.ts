/**
 * One product (2026-11-28): nothing in the app asks a member to link / connect
 * a separate content account, and no user-facing href points at the retired
 * content site. Greps every shipped source file under ui/src (tests and comment
 * lines skipped) for the forbidden phrases.
 *
 * ALLOW lists the few places that keep the old name on purpose (internal
 * envelope parsing, brand lists, owner-only analytics keys) — never UI copy.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");

const FORBIDDEN: Array<{ re: RegExp; why: string }> = [
  { re: /Connect\s+KinglyVault/i, why: '"Connect KinglyVault"' },
  { re: /link\s+(?:your|my)\s+KinglyVault/i, why: '"link your KinglyVault"' },
  { re: /KinglyVault\s+account/i, why: '"KinglyVault account"' },
  { re: /Connect your account/, why: '"Connect your account"' },
  { re: /Link your (?:InfiniBot )?account/i, why: '"Link your account"' },
  { re: /href=\$?\{?[^>\n]*kinglyvault\.com/i, why: "href to kinglyvault.com" },
  { re: /["'`]https:\/\/(?:www\.)?kinglyvault\.com/i, why: "kinglyvault.com URL literal" },
  { re: /<(?:kv-connect-card|ib-kv-connect|kv-connect-approval|kv-connect-settings)\b/, why: "account-link element" },
];

/** file (relative to ui/src) → why the old name may stay there. */
const ALLOW: Record<string, string> = {
  // Stream C (learn-content) resolves relative media paths; owned/reworked there.
  "ui/learn-content/blocks.ts": "stream C: relative media → content site",
  "ui/learn-content/client.ts": "stream C: relative media → content site",
  // "Connect your account" here is the Instagram account (Content Studio sync), not ours.
  "ui/views/content-connect-model.ts": "social account connect (Instagram)",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "verify" || e.name === "dev") continue;
      walk(p, out);
    } else if (/\.(ts|js)$/.test(e.name) && !/\.test\.(ts|js)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

function codeLines(src: string): Array<{ n: number; text: string }> {
  const out: Array<{ n: number; text: string }> = [];
  let inBlock = false;
  src.split("\n").forEach((line, i) => {
    let t = line;
    if (inBlock) {
      const end = t.indexOf("*/");
      if (end < 0) return;
      t = t.slice(end + 2);
      inBlock = false;
    }
    const trimmed = t.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) inBlock = true;
      return;
    }
    out.push({ n: i + 1, text: t });
  });
  return out;
}

describe("no account linking in the app", () => {
  it("no user-facing 'link / connect your content account' copy or kinglyvault.com href in ui/src", () => {
    const hits: string[] = [];
    for (const file of walk(ROOT)) {
      const rel = path.relative(ROOT, file).split(path.sep).join("/");
      if (ALLOW[rel]) continue;
      const src = fs.readFileSync(file, "utf8");
      for (const { n, text } of codeLines(src)) {
        for (const f of FORBIDDEN) if (f.re.test(text)) hits.push(`${rel}:${n} ${f.why}: ${text.trim().slice(0, 140)}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("the old account-link components are gone", () => {
    for (const f of ["kv-connect-card.ts", "kv-connect.ts", "kv-connect-approval.ts", "kv-connect-intent.ts"]) {
      expect(fs.existsSync(path.join(ROOT, "ui/components", f))).toBe(false);
    }
    expect(fs.existsSync(path.join(ROOT, "ui/views/kv-connect-settings.ts"))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, "ui/views/saas-onboarding-kinglyvault.ts"))).toBe(false);
  });
});
