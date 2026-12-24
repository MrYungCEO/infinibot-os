import { describe, expect, it, vi } from "vitest";
import {
  MAX_REFS,
  MAX_TOTAL_CHARS,
  buildCommandRefContext,
  parseCommandRefs,
  renderCommandRefBlock,
  resolveCommandRefs,
  type RefResolverDeps,
} from "./command-refs.js";

function deps(
  handlers: Record<string, (p: Record<string, unknown>) => unknown>,
  extra: Partial<RefResolverDeps> = {},
): RefResolverDeps {
  return {
    call: vi.fn(async (method: string, params: Record<string, unknown>) => {
      const h = handlers[method];
      if (!h) throw new Error(`no handler ${method}`);
      return h(params);
    }),
    ...extra,
  };
}

describe("parseCommandRefs", () => {
  it("parses known kinds, decodes escapes, dedupes, ignores unknown kinds", () => {
    const refs = parseCommandRefs(
      "do [skill:coder] with [file:a%5Db.md] [skill:coder] [bogus:x] [project: p1 ]",
    );
    expect(refs.map((r) => `${r.kind}=${r.value}`)).toEqual([
      "skill=coder",
      "file=a]b.md",
      "project=p1",
    ]);
  });

  it("caps the number of refs", () => {
    const msg = Array.from({ length: 30 }, (_, i) => `[note:n${i}]`).join(" ");
    expect(parseCommandRefs(msg)).toHaveLength(MAX_REFS);
  });

  it("plain messages (incl. markdown links) have no refs", () => {
    expect(parseCommandRefs("see [the docs](https://x) and [1]")).toEqual([]);
  });
});

describe("resolveCommandRefs (send-path attachment)", () => {
  it("skill → SKILL.md contents + follow instruction", async () => {
    const d = deps(
      {
        "skills.status": () => ({
          skills: [{ name: "coder", description: "Expert", filePath: "/sk/coder/SKILL.md" }],
        }),
      },
      { readFile: async (p) => `# body of ${p}` },
    );
    const [r] = await resolveCommandRefs(parseCommandRefs("[skill:coder]"), d);
    expect(r.ok).toBe(true);
    expect(r.body).toContain("follow its instructions");
    expect(r.body).toContain("# body of /sk/coder/SKILL.md");
  });

  it("project → status + tasks via the kanban read handlers", async () => {
    const d = deps({
      "kanban.projects.list": () => [{ id: "p1", name: "Launch", status: "active", progress: 40 }],
      "kanban.tasks.list": (p) =>
        p.projectId === "p1" ? [{ id: "t1", title: "Write copy", status: "todo" }] : [],
    });
    const [r] = await resolveCommandRefs(parseCommandRefs("[project:p1]"), d);
    expect(r.title).toBe("Project: Launch");
    expect(r.body).toContain("- [todo] Write copy (t1)");
  });

  it("file → files.read content; secret-looking paths are refused without a read", async () => {
    const d = deps({ "files.read": (p) => ({ path: p.path, content: "hello world" }) });
    const [ok, env] = await resolveCommandRefs(
      parseCommandRefs("[file:docs/a.md] [file:app/.env]"),
      d,
    );
    expect(ok.body).toBe("hello world");
    expect(env.ok).toBe(false);
    expect(env.body).toContain("refused");
    expect(d.call).toHaveBeenCalledTimes(1);
  });

  it("memory → memory search hits; failures degrade to a note, never throw", async () => {
    const d = deps(
      {},
      { memorySearch: async (q) => [{ path: "memory/pricing.md", snippet: `decided ${q}` }] },
    );
    const [mem, missing] = await resolveCommandRefs(
      parseCommandRefs("[memory:pricing] [report:r9]"),
      d,
    );
    expect(mem.body).toContain("memory/pricing.md: decided pricing");
    expect(missing.ok).toBe(false);
    expect(missing.body).toContain("Could not load");
  });

  it("covers every data kind the composer can insert", async () => {
    const d = deps(
      {
        "reports.get": () => ({ report: { title: "KPIs", markdownBody: "# KPIs" } }),
        "documents.get": () => ({ node: { title: "Brief" }, body: "doc body" }),
        "notes.get": () => ({ name: "N", body: "note body" }),
        "kg.node.get": () => ({ node: { label: "ED-ROM" }, text: "kg text" }),
        "mcp.servers.list": () => ({
          servers: [{ name: "canva", tools: ["a", "b"], status: "connected" }],
        }),
        "canvas-library.get": () => ({
          entry: { title: "Board", payload: { scenes: [1, 2], nodes: [1] } },
        }),
        "composition.templates.list": () => ({ templates: [{ id: "t1", name: "Lower third" }] }),
        "promptTemplates.get": () => ({ name: "Hook", body: "Write a hook" }),
        "agents.list": () => ({ agents: [{ id: "coder", identity: { name: "Coder" } }] }),
        "chat.history": () => ({
          messages: [{ role: "user", content: [{ type: "text", text: "hi there" }] }],
        }),
        "workflows.get": () => ({ name: "Daily", body: "steps" }),
        "flows.get": () => ({ flow: { name: "Lead flow", description: "d" } }),
        "plugins.catalog": () => ({ plugins: [{ id: "flypic", name: "FlyPic", enabled: true }] }),
        "kanban.tasks.list": () => [{ id: "t9", title: "Ship", status: "doing", projectId: "p1" }],
      },
      { memorySearch: async () => [] },
    );
    const msg =
      "[report:r] [doc:d] [research:x] [note:n] [kg:k] [mcp:canva] [canvas:c] [style:noir] [video:v1] [template:t1] [prompt:p] [agent:coder]";
    const msg2 = "[session:agent:main] [workflow:w] [workflow:flow:f1] [plugin:flypic] [task:t9]";
    const all = [
      ...(await resolveCommandRefs(parseCommandRefs(msg), d)),
      ...(await resolveCommandRefs(parseCommandRefs(msg2), d)),
    ];
    expect(all.filter((r) => !r.ok).map((r) => r.ref.raw)).toEqual([]);
    const by = (raw: string) => all.find((r) => r.ref.raw === raw)!;
    expect(by("[video:v1]").body).toContain("video_editor");
    expect(by("[session:agent:main]").body).toContain("user: hi there");
    expect(by("[workflow:flow:f1]").title).toBe("Flow: Lead flow");
    expect(by("[canvas:c]").body).toContain("2 scenes, 1 nodes");
  });
});

describe("renderCommandRefBlock / buildCommandRefContext", () => {
  it("wraps sections in one referenced_context block and enforces the total budget", () => {
    const big = "x".repeat(MAX_TOTAL_CHARS);
    const block = renderCommandRefBlock([
      { ref: { kind: "note", value: "a", raw: "[note:a]" }, title: "Note: a", body: big, ok: true },
      {
        ref: { kind: "note", value: "b", raw: "[note:b]" },
        title: "Note: b",
        body: "second",
        ok: true,
      },
    ]);
    expect(block.startsWith("<referenced_context>")).toBe(true);
    expect(block.endsWith("</referenced_context>")).toBe(true);
    expect(block).toContain("### Note: a  [note:a]");
    expect(block).not.toContain("second");
  });

  it("returns empty for messages without refs and never calls handlers", async () => {
    const d = deps({});
    expect(await buildCommandRefContext("hello", d)).toBe("");
    expect(d.call).not.toHaveBeenCalled();
  });
});
