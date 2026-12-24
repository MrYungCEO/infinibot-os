/**
 * Built-in command-modal providers. Every source is an EXISTING gateway RPC
 * (or the Content Studio editor HTTP list); the only new endpoint is the
 * read-only `commands.list` (gateway command registry). Each loader maps
 * defensively — a missing plugin or older gateway just yields an error row
 * for that one source, never a broken modal.
 */
import { ROUTE_COMMAND_HINTS } from "../chat/chat-route";
import type { CommandRegistry } from "./registry";
import type { CommandCategory, CommandItem, CommandProvider, PreviewData, ProviderContext } from "./types";

type Rec = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const num = (v: unknown): number | undefined => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
  return undefined;
};
const arr = (v: unknown): Rec[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Rec[]) : []);
const pick = (o: unknown, key: string): unknown => (o && typeof o === "object" ? (o as Rec)[key] : undefined);
const clip = (s: string, n = 1600): string => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);

export function relTime(ms?: number, now = Date.now()): string {
  if (!ms) return "";
  const d = Math.max(0, now - ms);
  const m = Math.round(d / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const days = Math.round(h / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export const CATEGORIES: CommandCategory[] = [
  { id: "commands", label: "Commands", description: "Slash commands from the gateway registry — run exactly as typed.", icon: "terminal", triggers: ["/"] },
  { id: "skills", label: "Skills", description: "Installed skills. Picking one tells the agent to follow it.", icon: "sparkles", triggers: ["/", "@"] },
  { id: "projects", label: "Projects", description: "Kanban projects and their tasks, attached with status and progress.", icon: "kanban", triggers: ["/", "@"] },
  { id: "files", label: "Files & Docs", description: "Workspace files, reports, documents, notes and knowledge-graph nodes.", icon: "fileText", triggers: ["/", "@"] },
  { id: "resources", label: "Resources", description: "MCP servers, canvas library, research and long-term memory.", icon: "database", triggers: ["/", "@"] },
  { id: "video", label: "Video", description: "Content video editor projects and composition templates.", icon: "clapperboard", triggers: ["/", "@"] },
  { id: "agents", label: "Agents & Sessions", description: "Agents to hand work to and past chat sessions to pull from.", icon: "bot", triggers: ["/", "@"] },
  { id: "workflows", label: "Workflows & Prompts", description: "Saved workflows, typed flows and prompt templates.", icon: "automation", triggers: ["/", "@"] },
  { id: "plugins", label: "Plugins", description: "Installed and available InfiniBot plugins.", icon: "puzzle", triggers: ["/", "@"] },
];

/** Used when the gateway predates `commands.list` (same registry keys). */
export const FALLBACK_COMMANDS: Array<{ name: string; description: string; category: string }> = [
  { name: "/help", description: "Show available commands", category: "status" },
  { name: "/commands", description: "List all slash commands", category: "status" },
  { name: "/status", description: "Show current status", category: "status" },
  { name: "/context", description: "Explain how context is built", category: "status" },
  { name: "/whoami", description: "Show your sender id", category: "status" },
  { name: "/new", description: "Start a new session", category: "session" },
  { name: "/reset", description: "Reset the current session", category: "session" },
  { name: "/compact", description: "Compact session context", category: "session" },
  { name: "/stop", description: "Stop the current run", category: "session" },
  { name: "/think", description: "Set thinking level", category: "options" },
  { name: "/reasoning", description: "Toggle reasoning visibility", category: "options" },
  { name: "/verbose", description: "Toggle verbose mode", category: "options" },
  { name: "/model", description: "Show or set the model", category: "options" },
  { name: "/models", description: "List providers and models", category: "options" },
  { name: "/queue", description: "Adjust queue settings", category: "options" },
  { name: "/tts", description: "Control text-to-speech", category: "media" },
  { name: "/subagents", description: "List or stop sub-agent runs", category: "management" },
  { name: "/approve", description: "Approve or deny exec requests", category: "management" },
  { name: "/project", description: "Show current project status", category: "project" },
  { name: "/project list", description: "List all projects", category: "project" },
  { name: "/project new", description: "Create a new project", category: "project" },
  { name: "/cmd pwd", description: "Show the working directory", category: "project" },
  { name: "/cmd context", description: "List context files", category: "project" },
];

const COMMAND_ICONS: Record<string, CommandItem["icon"]> = {
  session: "messageSquare",
  status: "activity",
  options: "sliders",
  management: "users",
  media: "image",
  project: "kanban",
  tools: "wrench",
  docks: "layout",
};

const NAME_ICONS: Record<string, CommandItem["icon"]> = {
  "/help": "lightbulb",
  "/commands": "layoutList",
  "/status": "pulse",
  "/new": "plus",
  "/reset": "refresh",
  "/stop": "stop",
  "/model": "brain",
  "/skill": "sparkles",
  "/skills": "sparkles",
};
const ROUTE_ICONS: Record<string, CommandItem["icon"]> = {
  "/cli claude": "sparkles",
  "/cli codex": "fileCode",
  "/cli opencode": "terminal",
  "/cli gemini": "star",
  "/cli grok": "zap",
  "/mcp reset": "refresh",
  "/mcp status": "plug",
  "/agent": "bot",
};

function commandItem(c: { name: string; description: string; category?: string; acceptsArgs?: boolean }): CommandItem {
  const name = c.name.startsWith("/") ? c.name : `/${c.name}`;
  return {
    key: `commands:${name}`,
    kind: "command",
    providerId: "commands",
    title: name,
    subtitle: c.description,
    description: c.description,
    keywords: [c.category ?? ""],
    badge: c.category,
    icon: NAME_ICONS[name] ?? COMMAND_ICONS[c.category ?? ""] ?? "terminal",
    insert: `${name} `,
  };
}

async function request<T>(ctx: ProviderContext, method: string, params: unknown = {}): Promise<T> {
  return ctx.request<T>(method, params);
}

// ── providers ─────────────────────────────────────────────────────
const commands: CommandProvider = {
  id: "commands",
  label: "Commands",
  icon: "terminal",
  categoryId: "commands",
  ttlMs: 5 * 60_000,
  async load(ctx) {
    try {
      const res = await request<{ commands?: Rec[] }>(ctx, "commands.list", {});
      const list = arr(res?.commands);
      if (list.length) {
        return list.map((c) =>
          commandItem({
            name: str(c.name),
            description: str(c.description),
            category: str(c.category),
            acceptsArgs: Boolean(c.acceptsArgs),
          }),
        );
      }
    } catch {
      /* older gateway: fall through to the static registry mirror */
    }
    return FALLBACK_COMMANDS.map(commandItem);
  },
};

/** Webchat's own route commands (`/cli codex`, `/mcp reset`, `/agent`) —
 * formerly a separate hint list above the webchat textarea. Webchat parses
 * them client-side (parseRouteCommand), so they only show there. */
const chatRoutes: CommandProvider = {
  id: "chat-routes",
  label: "Chat routes",
  icon: "terminal",
  categoryId: "commands",
  surfaces: ["webchat"],
  ttlMs: Number.POSITIVE_INFINITY,
  async load() {
    return ROUTE_COMMAND_HINTS.map((h) => ({
      key: `chat-routes:${h.command}`,
      kind: "command" as const,
      providerId: "chat-routes",
      title: h.command,
      subtitle: h.description,
      description: `${h.description}. Runs in this chat — ${h.command.startsWith("/cli") ? "add a folder after it, e.g. ~/project" : "no arguments needed"}.`,
      keywords: ["route", h.command.split(" ")[0].slice(1)],
      badge: "route",
      icon: ROUTE_ICONS[h.command] ?? "terminal",
      insert: `${h.command} `,
    }));
  },
};

const skills: CommandProvider = {
  id: "skills",
  label: "Skills",
  icon: "sparkles",
  categoryId: "skills",
  async load(ctx) {
    const res = await request<{ skills?: Rec[] }>(ctx, "skills.status", {});
    return arr(res?.skills)
      .filter((s) => !s.disabled)
      .map((s) => {
        const name = str(s.name) || str(s.skillKey);
        return {
          key: `skills:${name}`,
          kind: "skill" as const,
          providerId: "skills",
          title: name,
          subtitle: clip(str(s.description), 140),
          description: str(s.description),
          keywords: [str(s.source)],
          badge: s.eligible === false ? "needs setup" : undefined,
          icon: "sparkles" as const,
          ref: { kind: "skill" as const, value: name },
          data: { filePath: str(s.filePath), source: str(s.source) },
        };
      })
      .sort((a, b) => a.title.localeCompare(b.title));
  },
  async preview(ctx, item) {
    const filePath = str(pick(item.data, "filePath"));
    const meta: Array<[string, string]> = [["Skill", item.title]];
    if (filePath) meta.push(["File", filePath.replace(/^.*\/skills\//, "skills/")]);
    return { eyebrow: "Skill", title: item.title, body: item.description, meta };
  },
};

const projects: CommandProvider = {
  id: "projects",
  label: "Projects",
  icon: "kanban",
  categoryId: "projects",
  async load(ctx) {
    const res = await request<unknown>(ctx, "kanban.projects.list", {});
    const list = Array.isArray(res) ? arr(res) : arr(pick(res, "projects"));
    return list
      .map((p) => {
        const id = str(p.id);
        const progress = num(p.progress);
        const tasks = num(p.taskCount);
        return {
          key: `projects:${id}`,
          kind: "project" as const,
          providerId: "projects",
          title: str(p.name) || id,
          subtitle: [str(p.status), tasks != null ? `${tasks} tasks` : "", progress != null ? `${Math.round(progress)}%` : ""]
            .filter(Boolean)
            .join(" · "),
          description: str(p.description),
          keywords: [str(p.status), str(p.priority)],
          badge: str(p.status) || undefined,
          icon: "kanban" as const,
          thumbnail: str(p.coverUrl) || undefined,
          updatedAt: num(p.updatedAt),
          ref: { kind: "project" as const, value: id },
          data: p,
        };
      })
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  },
  async preview(_ctx, item) {
    const p = (item.data ?? {}) as Rec;
    const meta: Array<[string, string]> = [];
    if (str(p.status)) meta.push(["Status", str(p.status)]);
    if (str(p.priority)) meta.push(["Priority", str(p.priority)]);
    if (num(p.progress) != null) meta.push(["Progress", `${Math.round(num(p.progress)!)}%`]);
    if (num(p.taskCount) != null) meta.push(["Tasks", String(num(p.taskCount))]);
    if (str(p.dueDate)) meta.push(["Due", str(p.dueDate).slice(0, 10)]);
    return { eyebrow: "Project", title: item.title, body: item.description || "No description yet.", meta, image: item.thumbnail };
  },
};

const tasks: CommandProvider = {
  id: "tasks",
  label: "Tasks",
  icon: "squareCheck",
  categoryId: "projects",
  async load(ctx) {
    const res = await request<unknown>(ctx, "kanban.tasks.list", {});
    const list = Array.isArray(res) ? arr(res) : arr(pick(res, "tasks"));
    return list
      .filter((t) => str(t.status) !== "archived")
      .map((t) => ({
        key: `tasks:${str(t.id)}`,
        kind: "task" as const,
        providerId: "tasks",
        title: str(t.title) || str(t.id),
        subtitle: [str(t.status), str(t.assignee)].filter(Boolean).join(" · "),
        description: str(t.description),
        badge: str(t.status) || undefined,
        icon: "squareCheck" as const,
        updatedAt: num(t.updatedAt),
        ref: { kind: "task" as const, value: str(t.id) },
      }))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, 300);
  },
  async preview(_ctx, item) {
    return { eyebrow: "Task", title: item.title, body: item.description || "No description.", meta: item.subtitle ? [["Status", item.subtitle]] : [] };
  },
};

function fileItem(f: Rec, providerId = "files"): CommandItem {
  const p = str(f.path);
  const name = str(f.name) || p.split("/").pop() || p;
  const dir = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
  return {
    key: `files:${p}`,
    kind: "file",
    providerId,
    title: name,
    subtitle: str(f.matchPreview) || dir || "workspace",
    keywords: [p],
    icon: /\.(png|jpe?g|webp|gif|svg)$/i.test(name) ? "image" : /\.(mp4|mov|webm)$/i.test(name) ? "video" : /\.(ts|js|py|json|sh|css|html)$/i.test(name) ? "fileCode" : "fileText",
    updatedAt: num(f.modified) ?? num(f.mtime) ?? num(f.modifiedAt),
    ref: { kind: "file", value: p },
    data: f,
  };
}

const files: CommandProvider = {
  id: "files",
  label: "Workspace files",
  icon: "folder",
  categoryId: "files",
  async load(ctx) {
    const res = await request<{ files?: Rec[] }>(ctx, "files.recent", { count: 40 });
    return arr(res?.files).filter((f) => !f.isDirectory && str(f.type) !== "directory").map((f) => fileItem(f));
  },
  async search(ctx, query) {
    const res = await request<{ results?: Rec[] }>(ctx, "files.search", { query, limit: 40 });
    return arr(res?.results).filter((f) => !f.isDirectory && str(f.type) !== "directory").map((f) => fileItem(f));
  },
  async preview(ctx, item) {
    const p = item.ref?.value ?? "";
    if (/\.(png|jpe?g|webp|gif|mp4|mov|webm|pdf|zip)$/i.test(p)) return { eyebrow: "File", title: item.title, meta: [["Path", p]] };
    const res = await request<{ content?: string; size?: number }>(ctx, "files.read", { path: p });
    return { eyebrow: "File", title: item.title, body: clip(str(res?.content), 2400), mono: true, meta: [["Path", p]] };
  },
};

const reports: CommandProvider = {
  id: "reports",
  label: "Reports",
  icon: "barChart",
  categoryId: "files",
  async load(ctx) {
    const res = await request<{ reports?: Rec[] }>(ctx, "reports.list", { limit: 100 });
    return arr(res?.reports).map((r) => ({
      key: `reports:${str(r.id)}`,
      kind: "report" as const,
      providerId: "reports",
      title: str(r.title) || str(r.id),
      subtitle: [str(r.category) || str(r.kind), relTime(num(r.renderedAt) ?? num(r.createdAt))].filter(Boolean).join(" · "),
      description: str(r.summaryText),
      keywords: [str(r.kind), str(r.category)],
      badge: str(r.status) === "ready" ? undefined : str(r.status) || undefined,
      icon: "barChart" as const,
      updatedAt: num(r.renderedAt) ?? num(r.createdAt),
      ref: { kind: "report" as const, value: str(r.id) },
    }));
  },
  async preview(ctx, item) {
    const res = await request<{ report?: Rec }>(ctx, "reports.get", { id: item.ref?.value });
    const r = res?.report ?? {};
    return {
      eyebrow: "Report",
      title: item.title,
      body: clip(str(r.markdownBody) || str(r.summaryText) || item.description || ""),
      meta: [["Kind", str(r.kind)], ["File", str(r.filePath).replace(/^.*\/\.infinibot\//, "~/.infinibot/")]].filter(([, v]) => v) as Array<[string, string]>,
    };
  },
};

function libraryItem(d: Rec, providerId: string): CommandItem {
  const research = str(d.source) === "research";
  const kind = research ? ("research" as const) : ("doc" as const);
  return {
    key: `${providerId}:${str(d.id)}`,
    kind,
    providerId,
    title: str(d.title) || str(d.id),
    subtitle: [str(d.type) || str(d.kind), relTime(num(d.updatedAt))].filter(Boolean).join(" · "),
    description: str(d.preview),
    keywords: [...(Array.isArray(d.tags) ? (d.tags as unknown[]).map(str) : []), str(d.category)],
    icon: research ? "lightbulb" : "docs",
    updatedAt: num(d.updatedAt),
    ref: { kind, value: str(d.id) },
  };
}

async function documentPreview(ctx: ProviderContext, item: CommandItem, eyebrow: string): Promise<PreviewData> {
  const res = await request<{ body?: string; extracted?: string; node?: Rec }>(ctx, "documents.get", { id: item.ref?.value });
  return { eyebrow, title: item.title, body: clip(str(res?.body) || str(res?.extracted) || item.description || "") };
}

const docs: CommandProvider = {
  id: "docs",
  label: "Documents",
  icon: "docs",
  categoryId: "files",
  async load(ctx) {
    const res = await request<{ items?: Rec[] }>(ctx, "documents.library", { limit: 150 });
    return arr(res?.items).filter((d) => str(d.source) !== "research").map((d) => libraryItem(d, "docs"));
  },
  preview: (ctx, item) => documentPreview(ctx, item, "Document"),
};

const notes: CommandProvider = {
  id: "notes",
  label: "Notes",
  icon: "penLine",
  categoryId: "files",
  async load(ctx) {
    const res = await request<{ notes?: Rec[] }>(ctx, "notes.list", { limit: 150 });
    return arr(res?.notes).map((n) => ({
      key: `notes:${str(n.id)}`,
      kind: "note" as const,
      providerId: "notes",
      title: str(n.name) || str(n.id),
      subtitle: [relTime(num(n.updatedAt)), ...(Array.isArray(n.tags) ? (n.tags as unknown[]).slice(0, 2).map(str) : [])].filter(Boolean).join(" · "),
      description: str(n.preview) || str(n.description) || clip(str(n.body), 300),
      keywords: Array.isArray(n.tags) ? (n.tags as unknown[]).map(str) : [],
      icon: "penLine" as const,
      updatedAt: num(n.updatedAt),
      ref: { kind: "note" as const, value: str(n.id) },
    }));
  },
  async preview(ctx, item) {
    const n = await request<Rec>(ctx, "notes.get", { id: item.ref?.value });
    return { eyebrow: "Note", title: item.title, body: clip(str(n?.body) || item.description || "") };
  },
};

const kg: CommandProvider = {
  id: "kg",
  label: "Knowledge graph",
  icon: "network",
  categoryId: "files",
  async search(ctx, query) {
    const res = await request<{ hits?: Rec[] }>(ctx, "kg.search", { query, limit: 20 });
    return arr(res?.hits).map((h) => ({
      key: `kg:${str(h.id)}`,
      kind: "kg" as const,
      providerId: "kg",
      title: str(h.label) || str(h.id),
      subtitle: [str(h.kind), num(h.degree) != null ? `${num(h.degree)} links` : ""].filter(Boolean).join(" · "),
      keywords: Array.isArray(h.tags) ? (h.tags as unknown[]).map(str) : [],
      icon: "network" as const,
      badge: str(h.kind) || undefined,
      ref: { kind: "kg" as const, value: str(h.id) },
    }));
  },
  async preview(ctx, item) {
    const res = await request<{ text?: string }>(ctx, "kg.node.get", { id: item.ref?.value, hops: 1, limit: 12 });
    return { eyebrow: "Knowledge graph", title: item.title, body: clip(str(res?.text)) };
  },
};

const mcp: CommandProvider = {
  id: "mcp",
  label: "MCP servers",
  icon: "plug",
  categoryId: "resources",
  async load(ctx) {
    const res = await request<{ servers?: Rec[] }>(ctx, "mcp.servers.list", {});
    return arr(res?.servers).map((s) => {
      const toolsList = Array.isArray(s.tools) ? (s.tools as unknown[]).map(str) : [];
      const name = str(s.name);
      return {
        key: `mcp:${str(s.nodeId)}:${name}`,
        kind: "mcp" as const,
        providerId: "mcp",
        title: name,
        subtitle: [`${toolsList.length} tools`, str(s.nodeName), str(s.status)].filter(Boolean).join(" · "),
        description: toolsList.slice(0, 40).join(", "),
        keywords: toolsList.slice(0, 40),
        badge: str(s.status) || undefined,
        icon: "plug" as const,
        ref: { kind: "mcp" as const, value: name },
      };
    });
  },
  async preview(_ctx, item) {
    return { eyebrow: "MCP server", title: item.title, body: item.description ? `Tools: ${item.description}` : "No tools reported.", meta: item.subtitle ? [["Status", item.subtitle]] : [] };
  },
};

const canvas: CommandProvider = {
  id: "canvas",
  label: "Canvas library",
  icon: "layers",
  categoryId: "resources",
  async load(ctx) {
    const res = await request<{ entries?: Rec[] }>(ctx, "canvas-library.list", { limit: 100 });
    return arr(res?.entries).map((e) => ({
      key: `canvas:${str(e.id)}`,
      kind: "canvas" as const,
      providerId: "canvas",
      title: str(e.title) || str(e.id),
      subtitle: [num(e.sceneCount) != null ? `${num(e.sceneCount)} scenes` : "", relTime(num(e.updatedAt))].filter(Boolean).join(" · "),
      keywords: Array.isArray(e.tags) ? (e.tags as unknown[]).map(str) : [],
      icon: "layers" as const,
      thumbnail: str(e.thumbnailDataUrl) || undefined,
      updatedAt: num(e.updatedAt),
      ref: { kind: "canvas" as const, value: str(e.id) },
    }));
  },
  async preview(_ctx, item) {
    return { eyebrow: "Canvas", title: item.title, image: item.thumbnail, meta: item.subtitle ? [["Contents", item.subtitle]] : [] };
  },
};

const research: CommandProvider = {
  id: "research",
  label: "Research",
  icon: "lightbulb",
  categoryId: "resources",
  async load(ctx) {
    const res = await request<{ items?: Rec[] }>(ctx, "documents.library", { include: ["research"], limit: 120 });
    return arr(res?.items).filter((d) => str(d.source) === "research").map((d) => libraryItem(d, "research"));
  },
  preview: (ctx, item) => documentPreview(ctx, item, "Research"),
};

/** Memory has no list RPC: the item asks the gateway to search memory at send time. */
const memory: CommandProvider = {
  id: "memory",
  label: "Memory",
  icon: "brain",
  categoryId: "resources",
  async search(_ctx, query) {
    return [
      {
        key: `memory:${query.toLowerCase()}`,
        kind: "memory",
        providerId: "memory",
        title: `Search memory for “${query}”`,
        subtitle: "Top matches from long-term memory are attached when you send",
        icon: "brain",
        ref: { kind: "memory", value: query },
      },
    ];
  },
  async preview(_ctx, item) {
    return {
      eyebrow: "Memory",
      title: item.title,
      body: "InfiniBot searches long-term memory (all past sessions and notes) for this phrase when the message is sent and gives the agent the best matches.",
    };
  },
};

const videoProjects: CommandProvider = {
  id: "video-projects",
  label: "Editor projects",
  icon: "filmStrip",
  categoryId: "video",
  async load(ctx) {
    if (!ctx.fetchJson) throw new Error("Video editor not reachable");
    const res = await ctx.fetchJson<{ projects?: Rec[] }>("/api/studio/projects");
    return arr(res?.projects).map((p) => {
      const dur = num(p.duration);
      return {
        key: `video-projects:${str(p.id)}`,
        kind: "video" as const,
        providerId: "video-projects",
        title: str(p.name) || str(p.title) || str(p.id),
        subtitle: [str(p.aspect), dur ? `${Math.round(dur)}s` : "", relTime(num(p.lastEditedAt))].filter(Boolean).join(" · "),
        keywords: [str(p.format), ...(Array.isArray(p.origin) ? (p.origin as unknown[]).map(str) : [])],
        badge: str(p.aspect) || undefined,
        icon: "filmStrip" as const,
        thumbnail: str(p.thumbnailUrl) || undefined,
        updatedAt: num(p.lastEditedAt),
        ref: { kind: "video" as const, value: str(p.id) },
      };
    }).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  },
  async preview(_ctx, item) {
    return { eyebrow: "Video project", title: item.title, image: item.thumbnail, meta: item.subtitle ? [["Project", item.subtitle]] : [] };
  },
};

const templates: CommandProvider = {
  id: "templates",
  label: "Composition templates",
  icon: "layoutGrid",
  categoryId: "video",
  ttlMs: 5 * 60_000,
  async load(ctx) {
    const res = await request<{ templates?: Rec[] }>(ctx, "composition.templates.list", {});
    return arr(res?.templates).map((t) => ({
      key: `templates:${str(t.id)}`,
      kind: "template" as const,
      providerId: "templates",
      title: str(t.name) || str(t.id),
      subtitle: clip(str(t.description), 120),
      description: str(t.description),
      keywords: Array.isArray(t.tags) ? (t.tags as unknown[]).map(str) : [],
      icon: "layoutGrid" as const,
      thumbnail: str(t.thumbnail) || undefined,
      ref: { kind: "template" as const, value: str(t.id) },
    }));
  },
  async preview(_ctx, item) {
    return { eyebrow: "Template", title: item.title, body: item.description, image: item.thumbnail };
  },
};

const agents: CommandProvider = {
  id: "agents",
  label: "Agents",
  icon: "bot",
  categoryId: "agents",
  async load(ctx) {
    const res = await request<{ agents?: Rec[]; defaultId?: string }>(ctx, "agents.list", {});
    return arr(res?.agents).map((a) => {
      const identity = (a.identity ?? {}) as Rec;
      const name = str(identity.name) || str(a.name) || str(a.id);
      return {
        key: `agents:${str(a.id)}`,
        kind: "agent" as const,
        providerId: "agents",
        title: name,
        subtitle: [str(a.id), str(a.model)].filter(Boolean).join(" · "),
        keywords: [str(a.id)],
        badge: str(a.id) === str(res?.defaultId) ? "default" : undefined,
        icon: "bot" as const,
        thumbnail: str(identity.avatarUrl) || undefined,
        ref: { kind: "agent" as const, value: str(a.id) },
      };
    });
  },
  async preview(_ctx, item) {
    const meta: Array<[string, string]> = [["Id", item.ref?.value ?? ""]];
    const model = item.subtitle?.split(" · ")[1];
    if (model) meta.push(["Model", model]);
    return { eyebrow: "Agent", title: item.title, image: item.thumbnail, meta };
  },
};

const sessions: CommandProvider = {
  id: "sessions",
  label: "Sessions",
  icon: "messageSquare",
  categoryId: "agents",
  async load(ctx) {
    const res = await request<{ sessions?: Rec[] }>(ctx, "sessions.list", { limit: 60, includeDerivedTitles: true, includeLastMessage: true });
    return arr(res?.sessions).map((s) => ({
      key: `sessions:${str(s.key)}`,
      kind: "session" as const,
      providerId: "sessions",
      title: str(s.label) || str(s.derivedTitle) || str(s.displayName) || str(s.key),
      subtitle: [str(s.channel) || str(s.kind), relTime(num(s.updatedAt))].filter(Boolean).join(" · "),
      description: str(s.lastMessagePreview),
      keywords: [str(s.key)],
      icon: "messageSquare" as const,
      updatedAt: num(s.updatedAt),
      ref: { kind: "session" as const, value: str(s.key) },
    }));
  },
  async preview(_ctx, item) {
    return { eyebrow: "Session", title: item.title, body: item.description || "No messages yet.", meta: [["Key", item.ref?.value ?? ""]] };
  },
};

const workflows: CommandProvider = {
  id: "workflows",
  label: "Workflows",
  icon: "automation",
  categoryId: "workflows",
  async load(ctx) {
    const res = await request<{ workflows?: Rec[] }>(ctx, "workflows.list", { limit: 150 });
    return arr(res?.workflows).map((w) => ({
      key: `workflows:${str(w.id)}`,
      kind: "workflow" as const,
      providerId: "workflows",
      title: str(w.name) || str(w.id),
      subtitle: clip(str(w.description), 120),
      description: str(w.preview) || str(w.description),
      keywords: Array.isArray(w.tags) ? (w.tags as unknown[]).map(str) : [],
      icon: "automation" as const,
      updatedAt: num(w.createdAt),
      ref: { kind: "workflow" as const, value: str(w.id) },
    }));
  },
  async preview(ctx, item) {
    const w = await request<Rec>(ctx, "workflows.get", { id: item.ref?.value }).catch(() => null);
    return { eyebrow: "Workflow", title: item.title, body: clip(str(w?.body) || item.description || ""), mono: Boolean(w?.body) };
  },
};

const flows: CommandProvider = {
  id: "flows",
  label: "Flows",
  icon: "network",
  categoryId: "workflows",
  async load(ctx) {
    const res = await request<{ flows?: Rec[] }>(ctx, "flows.list", {});
    return arr(res?.flows).map((f) => ({
      key: `flows:${str(f.id)}`,
      kind: "workflow" as const,
      providerId: "flows",
      title: str(f.name) || str(f.id),
      subtitle: [str(f.version) ? `v${str(f.version)}` : "", relTime(num(f.updatedAt))].filter(Boolean).join(" · "),
      description: str(f.description),
      icon: "network" as const,
      updatedAt: num(f.updatedAt),
      ref: { kind: "workflow" as const, value: `flow:${str(f.id)}` },
    }));
  },
  async preview(_ctx, item) {
    return { eyebrow: "Flow", title: item.title, body: item.description };
  },
};

const prompts: CommandProvider = {
  id: "prompts",
  label: "Prompt templates",
  icon: "scrollText",
  categoryId: "workflows",
  async load(ctx) {
    const res = await request<{ templates?: Rec[] }>(ctx, "promptTemplates.list", {});
    return arr(res?.templates).map((t) => ({
      key: `prompts:${str(t.id)}`,
      kind: "prompt" as const,
      providerId: "prompts",
      title: str(t.name) || str(t.id),
      subtitle: [str(t.category), clip(str(t.description), 90)].filter(Boolean).join(" · "),
      description: str(t.body) || str(t.description),
      keywords: Array.isArray(t.tags) ? (t.tags as unknown[]).map(str) : [],
      icon: "scrollText" as const,
      updatedAt: num(t.updatedAt),
      ref: { kind: "prompt" as const, value: str(t.id) },
    }));
  },
  async preview(_ctx, item) {
    return { eyebrow: "Prompt template", title: item.title, body: clip(item.description ?? ""), mono: true };
  },
};

const plugins: CommandProvider = {
  id: "plugins",
  label: "Plugins",
  icon: "puzzle",
  categoryId: "plugins",
  ttlMs: 5 * 60_000,
  async load(ctx) {
    const res = await request<{ plugins?: Rec[] }>(ctx, "plugins.catalog", {});
    return arr(res?.plugins)
      .map((p) => ({
        key: `plugins:${str(p.id)}`,
        kind: "plugin" as const,
        providerId: "plugins",
        title: str(p.name) || str(p.id),
        subtitle: str(p.tagline) || str(p.category),
        description: str(p.description) || str(p.tagline),
        keywords: [str(p.category), ...(Array.isArray(p.tags) ? (p.tags as unknown[]).map(str) : [])],
        badge: p.enabled ? "enabled" : undefined,
        icon: "puzzle" as const,
        thumbnail: str(p.cover) || undefined,
        ref: { kind: "plugin" as const, value: str(p.id) },
      }))
      .sort((a, b) => Number(Boolean(b.badge)) - Number(Boolean(a.badge)) || a.title.localeCompare(b.title));
  },
  async preview(_ctx, item) {
    return { eyebrow: "Plugin", title: item.title, body: item.description, image: item.thumbnail, meta: [["Status", item.badge ?? "available"]] };
  },
};

export const BUILTIN_PROVIDERS: CommandProvider[] = [
  commands,
  chatRoutes,
  skills,
  projects,
  tasks,
  files,
  reports,
  docs,
  notes,
  kg,
  mcp,
  canvas,
  research,
  memory,
  videoProjects,
  templates,
  agents,
  sessions,
  workflows,
  flows,
  prompts,
  plugins,
];

export function registerBuiltins(reg: CommandRegistry): void {
  for (const c of CATEGORIES) reg.registerCategory(c);
  for (const p of BUILTIN_PROVIDERS) reg.registerProvider(p);
}
