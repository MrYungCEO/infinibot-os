import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { listGatewayMethods } from "../../gateway/server-methods-list.js";
import { CORE_KNOWLEDGE } from "../generated/core-knowledge.generated.js";
import { EXPERT_KNOWLEDGE } from "../generated/expert-knowledge.generated.js";
import { composeKnowledgeBase } from "../runtime.js";
import { answerExpert, packsMentioned } from "./answer.js";
import ALLOWED_DROPPED from "./allowed-dropped-facts.json" with { type: "json" };
import BASELINE from "./coverage-baseline.json" with { type: "json" };
import {
  changelogChunks,
  extractTools,
  parseFacts,
  PRIVATE_PATTERNS,
  settingLeaves,
} from "./extract.js";
import { buildIndex, searchIndex, tokenize } from "./index.js";
import { composeExpertChunks } from "./runtime.js";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const snap = EXPERT_KNOWLEDGE;
const kb = composeKnowledgeBase({ snapshot: CORE_KNOWLEDGE, plugins: null });
const index = buildIndex(composeExpertChunks(kb));

describe("expert snapshot: description coverage (fails the build on gaps)", () => {
  it("every page, sub-tab and section has a real description", () => {
    const bare = CORE_KNOWLEDGE.entries
      .filter((e) => ["page", "subview", "section"].includes(e.kind))
      .filter((e) => !e.summary || e.summary.trim().toLowerCase() === e.title.trim().toLowerCase())
      .map((e) => e.id)
      .filter((id) => !BASELINE.pages.includes(id));
    expect(bare, "pages without a subtitle (ui/src/ui/navigation.ts subtitleForTab)").toEqual([]);
  });

  it("no NEW setting without a label/help (src/config/schema.ts FIELD_HELP or plugin configSchema description)", () => {
    const known = new Set(BASELINE.settings);
    const fresh = snap.coverage.settings.missing.filter((p) => !known.has(p));
    expect(fresh, "add FIELD_HELP / description for these settings").toEqual([]);
  });

  it("no NEW RPC group without a description (handler file doc comment or expert/rpc-docs.ts)", () => {
    const known = new Set(BASELINE.rpcGroups);
    const fresh = snap.coverage.rpcGroups.missing.filter((p) => !known.has(p));
    expect(fresh).toEqual([]);
  });

  it("no NEW plugin tool without a description", () => {
    const known = new Set(BASELINE.tools);
    const fresh = snap.coverage.tools.missing.filter((p) => !known.has(p));
    expect(fresh).toEqual([]);
  });

  it("the baseline only shrinks (remove fixed entries from coverage-baseline.json)", () => {
    const missingNow = new Set([
      ...snap.coverage.settings.missing,
      ...snap.coverage.rpcGroups.missing,
      ...snap.coverage.tools.missing,
    ]);
    const stale = [...BASELINE.settings, ...BASELINE.rpcGroups, ...BASELINE.tools].filter(
      (x) => !missingNow.has(x),
    );
    expect(stale, "now described — delete from coverage-baseline.json").toEqual([]);
  });

  it("covers every core gateway method", () => {
    const covered = new Set(snap.chunks.flatMap((c) => (c.kind === "rpc" ? (c.rpc ?? []) : [])));
    const missing = listGatewayMethods().filter((m) => !covered.has(m));
    expect(missing).toEqual([]);
  });
});

describe("expert facts: references are real", () => {
  const navIds = new Set<string>([
    ...CORE_KNOWLEDGE.entries.flatMap((e) => [e.id, ...e.targets]),
    ...(() => {
      const raw = JSON.parse(
        fs.readFileSync(path.join(ROOT, "src/ui-targets/ui-targets.json"), "utf8"),
      ) as { targets?: Array<{ id: string }> } | Array<{ id: string }>;
      return (Array.isArray(raw) ? raw : (raw.targets ?? [])).map((t) => t.id);
    })(),
  ]);
  const rpcs = new Set(snap.chunks.flatMap((c) => (c.kind === "rpc" ? (c.rpc ?? []) : [])));
  const tools = new Set([
    ...snap.chunks.filter((c) => c.kind === "tool").flatMap((c) => c.tools ?? []),
    ...Object.values(snap.packs).flatMap((p) => p.tools),
  ]);
  const settings = snap.chunks.filter((c) => c.kind === "setting").flatMap((c) => c.settings ?? []);
  const settingOk = (p: string) =>
    settings.some(
      (s) =>
        s === p ||
        s.startsWith(`${p}.`) ||
        s.startsWith(`${p}[]`) ||
        s.replace(/\[\]|\.\*/g, "") === p.replace(/\[\]|\.\*/g, ""),
    );
  const facts = snap.chunks.filter((c) => c.id.startsWith("fact:"));

  it("no curated fact was dropped unless this branch allows it (expert/allowed-dropped-facts.json)", () => {
    // Release branches behind the live line list the facts they leave out on
    // purpose (features they don't have); every other drop is a bad reference.
    const allowed = new Set<string>(ALLOWED_DROPPED.ids);
    const unexpected = (snap.coverage.droppedFacts ?? []).filter((d) => !allowed.has(d.id));
    expect(unexpected).toEqual([]);
  });

  it("has curated facts", () => {
    expect(facts.length).toBeGreaterThan(20);
  });
  for (const f of facts) {
    it(f.id, () => {
      expect(
        (f.nav ?? []).filter((n) => !navIds.has(n)),
        "unknown nav ids",
      ).toEqual([]);
      expect(
        (f.rpc ?? []).filter((r) => !rpcs.has(r)),
        "unknown RPCs",
      ).toEqual([]);
      expect(
        (f.tools ?? []).filter((t) => !tools.has(t)),
        "unknown tools",
      ).toEqual([]);
      expect(
        (f.settings ?? []).filter((s) => !settingOk(s)),
        "unknown settings",
      ).toEqual([]);
    });
  }

  it("fact files parse cleanly", () => {
    const dir = path.join(ROOT, "src/infinibot-knowledge/expert/facts");
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".md") && x !== "README.md")) {
      const { issues } = parseFacts(fs.readFileSync(path.join(dir, f), "utf8"), f);
      expect(issues, f).toEqual([]);
    }
  });
});

describe("expert snapshot: customer-safe", () => {
  it("contains no owner-private details (ships to Cloud tenants and desktop installs)", () => {
    const leaks: string[] = [];
    for (const c of snap.chunks) {
      const blob = `${c.title}\n${c.text}\n${c.keywords.join(" ")}`;
      for (const re of PRIVATE_PATTERNS) if (re.test(blob)) leaks.push(`${c.id} ~ ${re}`);
    }
    expect(leaks).toEqual([]);
  });

  it("chunks stay small (context budget)", () => {
    const big = snap.chunks
      .filter((c) => c.text.length > 2600)
      .map((c) => `${c.id} ${c.text.length}`);
    expect(big).toEqual([]);
  });

  it("ids are stable and unique", () => {
    const ids = snap.chunks.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("retrieval", () => {
  const top = (q: string, n = 3) =>
    answerExpert(index, snap, { question: q })
      .chunks.slice(0, n)
      .map((c) => c.id);

  it("tokenizes dotted ids into parts", () => {
    expect(tokenize("agents.defaults.model")).toEqual(
      expect.arrayContaining(["agents.defaults.model", "agent", "default", "model"]),
    );
  });

  it("finds an exact setting path", () => {
    const hits = searchIndex(index, "what does agents.defaults.model do", { limit: 3 });
    expect((hits[0]?.chunk.settings ?? []).some((p) => p.startsWith("agents.defaults.model"))).toBe(
      true,
    );
  });

  it("finds a gateway method by name", () => {
    const hits = searchIndex(index, "transfer.export", { limit: 3, kinds: ["rpc"] });
    expect(hits[0]?.chunk.rpc).toContain("transfer.export");
  });

  it("answers what changed in a plugin version", () => {
    const v = snap.chunks.find((c) => c.kind === "release" && c.pack === "matrix")?.version;
    expect(v).toBeTruthy();
    expect(top(`what changed in matrix ${v}`, 2).join(" ")).toContain(`release:matrix@${v}`);
  });

  it("stays within the token budget", () => {
    const a = answerExpert(index, snap, { question: "how do I move InfiniBot to another PC" });
    expect(a.tokens).toBeLessThan(1600);
    expect(a.chunks.length).toBeGreaterThan(0);
  });

  it("recognises a plugin from its vocabulary (lazy expert pack)", () => {
    expect(packsMentioned("my business agency hub revenue sync is empty", snap.packs)).toContain(
      "business-agency",
    );
    // Trading vocabulary only implies Infinitrade where that pack ships.
    expect(packsMentioned("my copier skipped a signal", snap.packs)).not.toContain("infinitrade");
    expect(
      answerExpert(index, snap, { question: "business agency hub connect stripe" }).pack,
    ).toMatch(/Business/);
  });
});

describe("extractors", () => {
  it("settingLeaves walks objects, arrays and records with hints", () => {
    const leaves = settingLeaves(
      {
        type: "object",
        properties: {
          a: {
            type: "object",
            properties: { b: { type: "string", enum: ["x", "y"], default: "x" } },
          },
          list: {
            type: "array",
            items: { type: "object", properties: { id: { type: "string" } } },
          },
          rec: {
            type: "object",
            additionalProperties: { type: "object", properties: { on: { type: "boolean" } } },
          },
        },
      },
      { "a.b": { label: "B", help: "Pick b." }, "list[].id": { label: "Id" } },
    );
    expect(leaves.map((l) => l.path)).toEqual(["a.b", "list[].id", "rec.*.on"]);
    expect(leaves[0]).toMatchObject({
      type: "enum",
      enumValues: ["x", "y"],
      default: "x",
      help: "Pick b.",
    });
  });

  it("extractTools reads string, array-join and quoted-key descriptions", () => {
    const src = `
      const a = { name: "foo_bar", label: "x", description: "Does the foo thing for the bar.", execute };
      const b = { name: "baz_qux", description: ["First part", "second part of it."].join(" "), parameters };
      export const c = [{ "name": "studio_x", "description": "Studio tool that does X things." }];
    `;
    expect(extractTools(src, "core", "f.ts").map((t) => [t.name, t.description])).toEqual([
      ["foo_bar", "Does the foo thing for the bar."],
      ["baz_qux", "First part second part of it."],
      ["studio_x", "Studio tool that does X things."],
    ]);
  });

  it("changelogChunks splits versions and records the needed host version", () => {
    const md =
      "# C\n\n## 2026.11.18\n\nNeeds InfiniBot 2026.10.23 or newer.\n\n- QR login.\n\n## 2026.11.17\n\n- Charts.\n";
    const cs = changelogChunks(md, { pack: "p", productName: "P", source: "x" });
    expect(cs.map((c) => c.id)).toEqual(["release:p@2026.11.18", "release:p@2026.11.17"]);
    expect(cs[0].keywords).toContain("needs infinibot 2026.10.23");
  });

  it("parseFacts reads fields and flags bad values", () => {
    const md = `---\npack: core\n---\n\n## core.x | X thing\nkind: troubleshoot\nnav: page:setup\nupdate: desktop\nappliesTo: desktop, cloud\n\nBody text here.\n\n## Bad Id | y\nkind: nope\n\nB.\n`;
    const { chunks, issues } = parseFacts(md, "f.md");
    expect(chunks[0]).toMatchObject({
      id: "fact:core.x",
      kind: "troubleshoot",
      nav: ["page:setup"],
      update: "desktop",
      appliesTo: ["desktop", "cloud"],
      text: "Body text here.",
    });
    expect(issues.map((i) => i.problem)).toEqual(["bad id", "bad kind nope"]);
  });
});
