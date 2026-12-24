/**
 * Composer refs → agent context.
 *
 * The chat composer command menu (ui/src/ui/command-modal) inserts tokens
 * such as `[skill:coder]`, `[project:p_123]`, `[file:docs/plan.md]`. chat.send
 * resolves them here — through the SAME read RPC handlers the UI uses, so
 * every permission/path guard still applies — and appends one bounded
 * <referenced_context> block to the agent's copy of the message. The user's
 * transcript keeps the short tokens.
 *
 * Grammar (mirrors ui/src/ui/command-modal/tokens.ts):
 *   [kind:value]   kind ∈ REF_KINDS, value without "]" or newline ("%5D" escapes "]").
 */
import fs from "node:fs/promises";

export const REF_KINDS = [
  "skill",
  "project",
  "task",
  "file",
  "report",
  "doc",
  "note",
  "kg",
  "research",
  "memory",
  "mcp",
  "canvas",
  "video",
  "template",
  "prompt",
  "agent",
  "session",
  "workflow",
  "plugin",
] as const;
export type RefKind = (typeof REF_KINDS)[number];

export interface CommandRef {
  kind: RefKind;
  value: string;
  raw: string;
}

const REF_RE = new RegExp(`\\[(${REF_KINDS.join("|")}):([^\\]\\n]{1,400})\\]`, "g");
export const MAX_REFS = 12;
export const MAX_ITEM_CHARS = 6000;
export const MAX_TOTAL_CHARS = 24000;
const RESOLVE_TIMEOUT_MS = 4000;

export function parseCommandRefs(text: string): CommandRef[] {
  const out: CommandRef[] = [];
  const seen = new Set<string>();
  if (!text || !text.includes("[")) return out;
  for (const m of text.matchAll(REF_RE)) {
    const kind = m[1] as RefKind;
    const value = m[2].trim().replace(/%5D/gi, "]").replace(/%25/g, "%");
    const key = `${kind}:${value}`;
    if (!value || seen.has(key)) continue;
    seen.add(key);
    out.push({ kind, value, raw: m[0] });
    if (out.length >= MAX_REFS) break;
  }
  return out;
}

export interface RefResolverDeps {
  /** In-process call to a read-only gateway handler. */
  call: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  /** Long-term memory search (memory_search tool backend). */
  memorySearch?: (
    query: string,
  ) => Promise<Array<{ path: string; snippet: string; score?: number }>>;
  readFile?: (path: string) => Promise<string>;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const s = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
const list = (v: unknown, key?: string): Rec[] => {
  const arr = Array.isArray(v) ? v : key && isRec(v) ? v[key] : undefined;
  return Array.isArray(arr) ? (arr.filter(isRec) as Rec[]) : [];
};
const clip = (text: string, n = MAX_ITEM_CHARS): string =>
  text.length > n ? `${text.slice(0, n)}\n…[truncated ${text.length - n} chars]` : text;

/** Paths that must never be pulled into a transcript, even if readable. */
const SECRET_PATH =
  /(^|\/)(\.env(\..*)?|\.ssh|id_[a-z0-9]+|.*\.pem|.*\.key|credentials(\.json)?|secrets?(\.json|\.ya?ml)?|auth-profiles\.json|\.npmrc|\.netrc)(\/|$)/i;

export interface ResolvedRef {
  ref: CommandRef;
  title: string;
  body: string;
  ok: boolean;
}

async function withTimeout<T>(p: Promise<T>, ms = RESOLVE_TIMEOUT_MS): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<T>((_, rej) => {
        t = setTimeout(() => rej(new Error("timed out")), ms);
      }),
    ]);
  } finally {
    if (t) clearTimeout(t);
  }
}

async function resolveOne(ref: CommandRef, deps: RefResolverDeps): Promise<ResolvedRef> {
  const { kind, value } = ref;
  const done = (title: string, body: string): ResolvedRef => ({
    ref,
    title,
    body: clip(body.trim()),
    ok: true,
  });
  const read = deps.readFile ?? ((p: string) => fs.readFile(p, "utf8"));
  switch (kind) {
    case "skill": {
      const res = await deps.call("skills.status", {});
      const sk = list(res, "skills").find((x) => s(x.name) === value || s(x.skillKey) === value);
      if (!sk) throw new Error("skill not installed");
      let body = "";
      const fp = s(sk.filePath);
      if (fp) body = await read(fp).catch(() => "");
      return done(
        `Skill: ${value}`,
        `The user invoked this skill — follow its instructions for this request.\n${s(sk.description)}\n${fp ? `SKILL.md (${fp}):\n` : ""}${body}`,
      );
    }
    case "project": {
      const res = await deps.call("kanban.projects.list", { includeArchived: true });
      const p = list(res, "projects").find((x) => s(x.id) === value);
      if (!p) throw new Error("project not found");
      const tasks = list(
        await deps.call("kanban.tasks.list", { projectId: value }).catch(() => []),
        "tasks",
      );
      const lines = [
        `id: ${value}`,
        `status: ${s(p.status) || "-"} · priority: ${s(p.priority) || "-"} · progress: ${s(p.progress) || "0"}%`,
        s(p.description) ? `description: ${s(p.description)}` : "",
        tasks.length ? `tasks (${tasks.length}):` : "tasks: none",
        ...tasks.slice(0, 30).map((t) => `- [${s(t.status) || "todo"}] ${s(t.title)} (${s(t.id)})`),
        "Use the kanban tool with this project id to read or update it.",
      ];
      return done(`Project: ${s(p.name) || value}`, lines.filter(Boolean).join("\n"));
    }
    case "task": {
      const t = list(await deps.call("kanban.tasks.list", {}), "tasks").find(
        (x) => s(x.id) === value,
      );
      if (!t) throw new Error("task not found");
      return done(
        `Task: ${s(t.title) || value}`,
        [
          `id: ${value}`,
          `project: ${s(t.projectId)}`,
          `status: ${s(t.status)}`,
          s(t.assignee) ? `assignee: ${s(t.assignee)}` : "",
          s(t.description),
        ]
          .filter(Boolean)
          .join("\n"),
      );
    }
    case "file": {
      if (SECRET_PATH.test(value)) throw new Error("refused: looks like a secrets file");
      const res = (await deps.call("files.read", { path: value })) as Rec;
      const content = s(res?.content);
      if (content.includes("\u0000"))
        return done(`File: ${value}`, `Binary file (${s(res?.size)} bytes) at ${value}.`);
      return done(`File: ${s(res?.path) || value}`, content);
    }
    case "report": {
      const r = (await deps.call("reports.get", { id: value })) as Rec;
      const rep = isRec(r?.report) ? r.report : r;
      return done(
        `Report: ${s(rep.title) || value}`,
        [
          s(rep.filePath) ? `pdf: ${s(rep.filePath)}` : "",
          s(rep.markdownBody) || s(rep.summaryText),
        ]
          .filter(Boolean)
          .join("\n"),
      );
    }
    case "doc":
    case "research": {
      const d = (await deps.call("documents.get", { id: value })) as Rec;
      const node = isRec(d?.node) ? d.node : {};
      return done(
        `${kind === "research" ? "Research" : "Document"}: ${s(node.title) || value}`,
        s(d.body) || s(d.extracted) || s(node.preview),
      );
    }
    case "note": {
      const n = (await deps.call("notes.get", { id: value })) as Rec;
      return done(`Note: ${s(n?.name) || value}`, s(n?.body) || s(n?.preview));
    }
    case "kg": {
      const k = (await deps.call("kg.node.get", { id: value, hops: 1, limit: 20 })) as Rec;
      const node = isRec(k?.node) ? k.node : {};
      return done(`Knowledge-graph node: ${s(node.label) || value}`, s(k?.text));
    }
    case "memory": {
      if (!deps.memorySearch) throw new Error("memory search unavailable");
      const hits = await deps.memorySearch(value);
      return done(
        `Memory search: "${value}"`,
        hits.length
          ? hits
              .slice(0, 6)
              .map((h) => `- ${h.path}: ${h.snippet.replace(/\s+/g, " ").slice(0, 600)}`)
              .join("\n")
          : "No matches in long-term memory.",
      );
    }
    case "mcp": {
      const m = list(await deps.call("mcp.servers.list", {}), "servers").find(
        (x) => s(x.name) === value,
      );
      if (!m) throw new Error("MCP server not connected");
      const tools = Array.isArray(m.tools) ? (m.tools as unknown[]).map(s) : [];
      return done(
        `MCP server: ${value}`,
        `status: ${s(m.status)}\ntools: ${tools.join(", ") || "none"}\nCall these through the mcp tool (server "${value}").`,
      );
    }
    case "canvas": {
      const c = (await deps.call("canvas-library.get", { id: value })) as Rec;
      const e = isRec(c?.entry) ? c.entry : {};
      const payload = isRec(e.payload) ? e.payload : {};
      const scenes = Array.isArray(payload.scenes) ? payload.scenes.length : 0;
      const nodes = Array.isArray(payload.nodes) ? payload.nodes.length : 0;
      return done(
        `Canvas: ${s(e.title) || value}`,
        `id: ${value}\n${scenes} scenes, ${nodes} nodes. Load it with the canvas_library tool.`,
      );
    }
    case "video":
      return done(
        `Video editor project: ${value}`,
        `projectId: ${value}\nOpen, read or edit it with the video_editor tool.`,
      );
    case "template": {
      const t = list(await deps.call("composition.templates.list", {}), "templates").find(
        (x) => s(x.id) === value,
      );
      if (!t) throw new Error("template not found");
      return done(
        `Composition template: ${s(t.name) || value}`,
        `id: ${value}\n${s(t.description)}`,
      );
    }
    case "prompt": {
      const p = (await deps.call("promptTemplates.get", { id: value })) as Rec;
      return done(`Prompt template: ${s(p?.name) || value}`, s(p?.body) || s(p?.description));
    }
    case "agent": {
      const a = list(await deps.call("agents.list", {}), "agents").find((x) => s(x.id) === value);
      if (!a) throw new Error("agent not found");
      const ident = isRec(a.identity) ? a.identity : {};
      return done(
        `Agent: ${s(ident.name) || s(a.name) || value}`,
        `agentId: ${value}${s(a.model) ? `\nmodel: ${s(a.model)}` : ""}\nHand work to it with sessions_spawn {agentId: "${value}"} or message it.`,
      );
    }
    case "session": {
      const h = (await deps.call("chat.history", { sessionKey: value, limit: 12 })) as Rec;
      const msgs = list(h, "messages");
      const text = msgs
        .map((m) => {
          const c = m.content;
          const body =
            typeof c === "string"
              ? c
              : Array.isArray(c)
                ? c.map((p) => (isRec(p) ? s(p.text) : "")).join(" ")
                : s(m.text);
          return body.trim()
            ? `${s(m.role) || "message"}: ${body.replace(/\s+/g, " ").slice(0, 500)}`
            : "";
        })
        .filter(Boolean)
        .join("\n");
      return done(`Chat session: ${value}`, text || "No messages.");
    }
    case "workflow": {
      if (value.startsWith("flow:")) {
        const f = (await deps.call("flows.get", { id: value.slice(5) })) as Rec;
        const flow = isRec(f?.flow) ? f.flow : f;
        return done(
          `Flow: ${s(flow.name) || value}`,
          `${s(flow.description)}\nRun it with the workflows tool (flow id ${value.slice(5)}).`,
        );
      }
      const w = (await deps.call("workflows.get", { id: value })) as Rec;
      const wf = isRec(w?.workflow) ? w.workflow : w;
      return done(
        `Workflow: ${s(wf.name) || value}`,
        `id: ${value}\n${s(wf.body) || s(wf.description)}`,
      );
    }
    case "plugin": {
      const p = list(await deps.call("plugins.catalog", {}), "plugins").find(
        (x) => s(x.id) === value,
      );
      if (!p) throw new Error("plugin not found");
      return done(
        `Plugin: ${s(p.name) || value}`,
        [`id: ${value} · ${p.enabled ? "enabled" : "not enabled"}`, s(p.tagline), s(p.description)]
          .filter(Boolean)
          .join("\n"),
      );
    }
  }
}

export async function resolveCommandRefs(
  refs: CommandRef[],
  deps: RefResolverDeps,
): Promise<ResolvedRef[]> {
  return Promise.all(
    refs.map((ref) =>
      withTimeout(resolveOne(ref, deps)).catch(
        (err): ResolvedRef => ({
          ref,
          title: `${ref.kind}: ${ref.value}`,
          body: `Could not load (${err instanceof Error ? err.message : String(err)}).`,
          ok: false,
        }),
      ),
    ),
  );
}

export function renderCommandRefBlock(resolved: ResolvedRef[]): string {
  if (!resolved.length) return "";
  let budget = MAX_TOTAL_CHARS;
  const parts: string[] = [];
  for (const r of resolved) {
    const head = `### ${r.title}  ${r.ref.raw}`;
    let body = r.body;
    if (body.length > budget)
      body = `${body.slice(0, Math.max(0, budget))}\n…[context budget reached]`;
    budget -= body.length;
    parts.push(`${head}\n${body}`);
    if (budget <= 0) break;
  }
  return [
    "<referenced_context>",
    "The user attached these InfiniBot items from the composer menu. Each [kind:value] token in their message refers to the matching section below.",
    "",
    parts.join("\n\n"),
    "</referenced_context>",
  ].join("\n");
}

/** Parse + resolve + render in one step. Returns "" when the message has no refs. */
export async function buildCommandRefContext(
  message: string,
  deps: RefResolverDeps,
): Promise<string> {
  const refs = parseCommandRefs(message);
  if (!refs.length) return "";
  return renderCommandRefBlock(await resolveCommandRefs(refs, deps));
}
