import { describe, expect, it, vi } from "vitest";
import { fuzzyScore, rankItems } from "./fuzzy";
import { ROOT, initialNav, navKey } from "./nav";
import { BUILTIN_PROVIDERS, CATEGORIES, FALLBACK_COMMANDS, registerBuiltins } from "./providers";
import { CommandRegistry, PINS_KEY, RECENTS_KEY, type KeyValueStore } from "./registry";
import {
  clearTriggerQuery,
  decodeRefValue,
  detectTrigger,
  formatRef,
  insertAt,
  itemInsertText,
  parseRefs,
  readAnchoredQuery,
} from "./tokens";
import type { CommandItem, CommandProvider, ProviderContext } from "./types";
import { buildView } from "./view-model";

function memStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

const item = (key: string, title: string, extra: Partial<CommandItem> = {}): CommandItem => ({
  key,
  kind: "skill",
  providerId: "p",
  title,
  ref: { kind: "skill", value: title },
  ...extra,
});

// ── fuzzy ─────────────────────────────────────────────────────────
describe("fuzzy search", () => {
  it("ranks exact > prefix > word start > substring > subsequence", () => {
    const exact = fuzzyScore("coder", "coder")!.score;
    const prefix = fuzzyScore("cod", "coder")!.score;
    const word = fuzzyScore("cod", "claude coder")!.score;
    const sub = fuzzyScore("ode", "coder")!.score;
    const seq = fuzzyScore("cdr", "coder")!.score;
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(sub);
    expect(sub).toBeGreaterThan(seq);
  });

  it("returns null for a non-subsequence and highlight ranges for hits", () => {
    expect(fuzzyScore("xyz", "coder")).toBeNull();
    expect(fuzzyScore("vq", "visual-quality-gate")!.ranges).toEqual([
      [0, 1],
      [7, 8],
    ]);
  });

  it("multi-word queries need every word, in any order", () => {
    expect(fuzzyScore("plan content", "Content plan 12-21")).not.toBeNull();
    expect(fuzzyScore("plan zebra", "Content plan 12-21")).toBeNull();
  });

  it("rankItems filters + sorts, keywords count at a discount", () => {
    const items = [
      item("a", "deploy-infinibot-landing"),
      item("b", "coder", { keywords: ["deploy"] }),
      item("c", "weather"),
    ];
    const ranked = rankItems("deploy", items).map((r) => r.item.key);
    expect(ranked).toEqual(["a", "b"]);
    expect(rankItems("", items)).toHaveLength(3);
  });
});

// ── tokens ────────────────────────────────────────────────────────
it("a command outranks a same-prefix data hit when the user types after /", () => {
  const ranked = rankItems("cli", [
    item("p:clients", "Clients", { kind: "project", updatedAt: 9e12 }),
    item("c:cli", "/cli codex", { kind: "command", providerId: "chat-routes" }),
  ]);
  expect(ranked[0].item.key).toBe("c:cli");
  expect(ranked[0].match.ranges).toEqual([[1, 4]]);
});

describe("tokens", () => {
  it("detects / and @ only at the start of a token", () => {
    expect(detectTrigger("/", 1)).toEqual({ char: "/", start: 0, query: "" });
    expect(detectTrigger("hello /sk", 9)).toEqual({ char: "/", start: 6, query: "sk" });
    expect(detectTrigger("ping @pro", 9)).toEqual({ char: "@", start: 5, query: "pro" });
    expect(detectTrigger("src/foo", 7)).toBeNull();
    expect(detectTrigger("mail a@b.co", 11)).toBeNull();
    expect(detectTrigger("//comment", 9)).toBeNull();
    expect(detectTrigger("hello", 5)).toBeNull();
  });

  it("anchored query allows spaces but stops at newlines / broken anchors", () => {
    const anchor = { char: "/" as const, start: 4 };
    expect(readAnchoredQuery("hey /content plan", anchor, 17)).toBe("content plan");
    expect(readAnchoredQuery("hey /a\nb", anchor, 8)).toBeNull();
    expect(readAnchoredQuery("hey xa", anchor, 6)).toBeNull();
    expect(readAnchoredQuery("hey /", anchor, 4)).toBeNull();
  });

  it("formats, escapes and parses refs", () => {
    expect(formatRef("file", "docs/a]b.md")).toBe("[file:docs/a%5Db.md]");
    expect(decodeRefValue("docs/a%5Db.md")).toBe("docs/a]b.md");
    const refs = parseRefs("use [skill:coder] on [file:docs/a%5Db.md] and [skill:coder] [nope:x]");
    expect(refs.map((r) => `${r.kind}:${r.value}`)).toEqual(["skill:coder", "file:docs/a]b.md"]);
  });

  it("inserts a token replacing the trigger with exactly one trailing space", () => {
    expect(insertAt("fix /sk", 4, 7, "[skill:coder]")).toEqual({ value: "fix [skill:coder] ", caret: 18 });
    expect(insertAt("/new", 0, 4, "/new ")).toEqual({ value: "/new ", caret: 5 });
    // palette mode mid-text without surrounding space
    expect(insertAt("abc", 3, 3, "[project:p1]")).toEqual({ value: "abc [project:p1] ", caret: 17 });
    expect(insertAt("a  b", 2, 2, "[x:y]").value).toBe("a [x:y] b");
  });

  it("clears the trigger query when drilling in", () => {
    expect(clearTriggerQuery("hi /ski more", { char: "/", start: 3 }, 7)).toEqual({ value: "hi / more", caret: 4 });
  });

  it("itemInsertText: commands insert their text, data inserts a ref", () => {
    expect(itemInsertText({ key: "c", kind: "command", providerId: "commands", title: "/new", insert: "/new " })).toBe("/new ");
    expect(itemInsertText(item("s", "coder"))).toBe("[skill:coder]");
  });
});

// ── keyboard nav ──────────────────────────────────────────────────
describe("keyboard navigation", () => {
  const rows = [
    { key: "cat:skills", kind: "category", providerId: "categories", title: "Skills", categoryId: "skills" } as CommandItem,
    item("s1", "coder"),
    item("s2", "weather"),
  ];
  const ctx = { rows, query: "", filters: [] };

  it("arrows wrap, Home/End jump", () => {
    let s = initialNav();
    s = navKey(s, { key: "ArrowUp" }, ctx).state;
    expect(s.index).toBe(2);
    s = navKey(s, { key: "ArrowDown" }, ctx).state;
    expect(s.index).toBe(0);
    expect(navKey(s, { key: "End" }, ctx).state.index).toBe(2);
  });

  it("Enter / Tab drill into categories and pick items", () => {
    expect(navKey(initialNav(), { key: "Enter" }, ctx).effect).toBe("drill");
    expect(navKey(initialNav(), { key: "Tab" }, ctx).effect).toBe("drill");
    const onItem = { ...initialNav(), index: 1 };
    expect(navKey(onItem, { key: "Enter" }, ctx).effect).toBe("pick");
    expect(navKey(onItem, { key: "Tab" }, ctx).effect).toBe("pick");
    // Shift+Enter is a newline, not ours
    expect(navKey(onItem, { key: "Enter", shift: true }, ctx).handled).toBe(false);
  });

  it("Backspace on empty query goes back; with text it types", () => {
    const drilled = initialNav("skills");
    const back = navKey(drilled, { key: "Backspace" }, { ...ctx, query: "" });
    expect(back.effect).toBe("back");
    expect(back.state.level).toBe(ROOT);
    expect(navKey(drilled, { key: "Backspace" }, { ...ctx, query: "co" }).handled).toBe(false);
    expect(navKey(initialNav(), { key: "Backspace" }, ctx).handled).toBe(false);
  });

  it("Esc backs out of a category, then closes", () => {
    expect(navKey(initialNav("skills"), { key: "Escape" }, ctx).effect).toBe("back");
    expect(navKey(initialNav(), { key: "Escape" }, ctx).effect).toBe("close");
  });

  it("←/→ cycle source filters inside a category; Ctrl+P pins", () => {
    const fctx = { ...ctx, filters: ["all", "files", "reports"] };
    const s = navKey(initialNav("files"), { key: "ArrowRight" }, fctx).state;
    expect(s.filter).toBe("files");
    expect(navKey(initialNav("files"), { key: "ArrowLeft" }, fctx).state.filter).toBe("reports");
    expect(navKey(initialNav(), { key: "ArrowRight" }, fctx).handled).toBe(false);
    expect(navKey({ ...initialNav(), index: 1 }, { key: "p", mod: true }, ctx).effect).toBe("pin");
    expect(navKey({ ...initialNav(), index: 1 }, { key: "p" }, ctx).handled).toBe(false);
  });
});

// ── registry ──────────────────────────────────────────────────────
function ctxWith(handlers: Record<string, (p: unknown) => unknown>): ProviderContext {
  return {
    request: async <T,>(method: string, params?: unknown) => {
      const h = handlers[method];
      if (!h) throw new Error(`unknown method: ${method}`);
      return (await h(params)) as T;
    },
  };
}

describe("registry", () => {
  const cat = { id: "skills", label: "Skills", description: "", icon: "sparkles" as const, triggers: ["/" as const, "@" as const] };

  it("caches loads within the TTL, dedupes in-flight calls, refreshes when stale", async () => {
    const reg = new CommandRegistry(memStore());
    let t = 1000;
    reg.now = () => t;
    const load = vi.fn(async () => [item("p:a", "alpha")]);
    reg.registerCategory(cat);
    reg.registerProvider({ id: "p", label: "P", icon: "sparkles", categoryId: "skills", load, ttlMs: 500 });
    const ctx = ctxWith({});
    await Promise.all([reg.load("p", ctx), reg.load("p", ctx)]);
    expect(load).toHaveBeenCalledTimes(1);
    await reg.load("p", ctx);
    expect(load).toHaveBeenCalledTimes(1);
    t += 600;
    await reg.load("p", ctx);
    expect(load).toHaveBeenCalledTimes(2);
    expect(reg.providerState("p").status).toBe("ready");
  });

  it("keeps stale items and reports an error when a refresh fails", async () => {
    const reg = new CommandRegistry(memStore());
    let fail = false;
    reg.registerCategory(cat);
    reg.registerProvider({
      id: "p",
      label: "P",
      icon: "sparkles",
      categoryId: "skills",
      load: async () => {
        if (fail) throw new Error("boom");
        return [item("p:a", "alpha")];
      },
    });
    await reg.load("p", ctxWith({}));
    fail = true;
    await reg.load("p", ctxWith({}), true);
    expect(reg.providerState("p")).toMatchObject({ status: "error", error: "boom" });
    expect(reg.providerState("p").items).toHaveLength(1);
  });

  it("query-only providers search server-side with a per-query cache", async () => {
    const reg = new CommandRegistry(memStore());
    const search = vi.fn(async (_c: ProviderContext, q: string) => [item(`f:${q}`, `hit ${q}`)]);
    reg.registerCategory(cat);
    reg.registerProvider({ id: "f", label: "F", icon: "folder", categoryId: "skills", search });
    expect(await reg.searchProvider("f", ctxWith({}), "a")).toEqual([]); // < 2 chars
    await reg.searchProvider("f", ctxWith({}), "plan");
    await reg.searchProvider("f", ctxWith({}), "PLAN");
    expect(search).toHaveBeenCalledTimes(1);
    expect(reg.searchCategory("skills", "plan").map((r) => r.item.key)).toEqual(["f:plan"]);
  });

  it("recents are most-recent-first and capped; pins toggle; @ hides commands", () => {
    const store = memStore();
    const reg = new CommandRegistry(store);
    for (let i = 0; i < 10; i++) reg.recordUse(item(`k${i}`, `t${i}`));
    reg.recordUse(item("k3", "t3"));
    const rec = reg.recents();
    expect(rec).toHaveLength(8);
    expect(rec[0].key).toBe("k3");
    expect(JSON.parse(store.data.get(RECENTS_KEY)!)[0]).not.toHaveProperty("data");
    const cmd: CommandItem = { key: "commands:/new", kind: "command", providerId: "commands", title: "/new", insert: "/new " };
    expect(reg.togglePin(cmd)).toBe(true);
    expect(reg.isPinned("commands:/new")).toBe(true);
    expect(reg.pins("@")).toHaveLength(0);
    expect(reg.togglePin(cmd)).toBe(false);
    expect(JSON.parse(store.data.get(PINS_KEY)!)).toEqual([]);
  });
});

// ── view model ────────────────────────────────────────────────────
describe("view model", () => {
  async function seeded() {
    const reg = new CommandRegistry(memStore());
    registerBuiltins(reg);
    const ctx = ctxWith({
      "commands.list": () => ({ commands: [{ name: "/new", description: "Start a new session", category: "session" }] }),
      "skills.status": () => ({ skills: [{ name: "coder", description: "Expert coder", filePath: "/s/coder/SKILL.md" }, { name: "off", disabled: true }] }),
      "kanban.projects.list": () => [{ id: "p1", name: "Launch plan", status: "active", taskCount: 3, progress: 40, updatedAt: 5 }],
      "files.recent": () => ({ files: [{ name: "plan.md", path: "docs/plan.md" }] }),
      "reports.list": () => ({ reports: [{ id: "r1", title: "Weekly KPIs", kind: "kpi", createdAt: 1 }] }),
      "documents.library": () => ({ items: [] }),
      "notes.list": () => ({ notes: [] }),
    });
    await reg.loadCategory("commands", ctx);
    await reg.loadCategory("skills", ctx);
    await reg.loadCategory("projects", ctx).catch(() => undefined);
    await reg.loadCategory("files", ctx);
    return { reg, ctx };
  }

  it("root shows pinned/recent then every category; @ drops Commands", async () => {
    const { reg } = await seeded();
    reg.recordUse(item("skills:coder", "coder"));
    const v = buildView(reg, { level: ROOT, query: "", filter: "all", trigger: "/" });
    expect(v.sections.map((s) => s.id)).toEqual(["recent", "browse"]);
    expect(v.sections[1].rows.map((r) => r.categoryId)).toEqual(CATEGORIES.map((c) => c.id));
    const at = buildView(reg, { level: ROOT, query: "", filter: "all", trigger: "@" });
    expect(at.sections.at(-1)!.rows.some((r) => r.categoryId === "commands")).toBe(false);
  });

  it("root query searches across every loaded source and matching categories", async () => {
    const { reg } = await seeded();
    const v = buildView(reg, { level: ROOT, query: "plan", filter: "all", trigger: "/" });
    const keys = v.rows.map((r) => r.key);
    expect(keys).toContain("projects:p1");
    expect(keys).toContain("files:docs/plan.md");
    const cats = buildView(reg, { level: ROOT, query: "skil", filter: "all", trigger: "/" });
    expect(cats.sections[0]).toMatchObject({ id: "categories" });
    expect(cats.rows[0].categoryId).toBe("skills");
  });

  it("root query: matching commands lead, data follows under 'Also matching'", async () => {
    const { reg } = await seeded();
    const v = buildView(reg, { level: ROOT, query: "new", filter: "all", trigger: "/" });
    expect(v.sections.map((s) => s.id)).toEqual(["command-matches", "matches"]);
    expect(v.rows[0].key).toBe("commands:/new");
    expect(v.sections[1].label).toBe("Also matching");
  });

  it("drilled category groups by source with filter chips + counts and error rows", async () => {
    const { reg } = await seeded();
    const v = buildView(reg, { level: "files", query: "", filter: "all", trigger: "/" });
    expect(v.filters.map((f) => f.id)).toEqual(["all", "files", "reports", "docs", "notes", "kg"]);
    expect(v.filters[0].count).toBe(2);
    expect(v.rows.map((r) => r.key)).toEqual(["files:docs/plan.md", "reports:r1"]);
    const only = buildView(reg, { level: "files", query: "", filter: "reports", trigger: "/" });
    expect(only.rows.map((r) => r.key)).toEqual(["reports:r1"]);
    // tasks failed (no kanban.tasks.list handler) → error section, projects still listed
    const pv = buildView(reg, { level: "projects", query: "", filter: "all", trigger: "/" });
    expect(pv.rows.map((r) => r.key)).toEqual(["projects:p1"]);
    expect(pv.sections.find((s) => s.id === "tasks")).toMatchObject({ status: "error" });
  });
});

// ── providers ─────────────────────────────────────────────────────
describe("providers", () => {
  const get = (id: string): CommandProvider => BUILTIN_PROVIDERS.find((p) => p.id === id)!;

  it("commands come from commands.list, with the registry mirror as fallback", async () => {
    const live = await get("commands").load!(ctxWith({ "commands.list": () => ({ commands: [{ name: "/stop", description: "Stop" }] }) }));
    expect(live.map((c) => c.insert)).toEqual(["/stop "]);
    const old = await get("commands").load!(ctxWith({}));
    expect(old).toHaveLength(FALLBACK_COMMANDS.length);
  });

  it("webchat route commands (/cli, /mcp, /agent) live in Commands, only on the webchat composer", async () => {
    const reg = new CommandRegistry(memStore());
    registerBuiltins(reg);
    await reg.load("chat-routes", ctxWith({}));
    reg.setSurface("webchat");
    expect(reg.providersFor("commands").map((p) => p.id)).toContain("chat-routes");
    const hits = reg.searchAll("cli codex", "/").map((r) => r.item.insert);
    expect(hits[0]).toBe("/cli codex ");
    reg.setSurface("agent-chat");
    expect(reg.providersFor("commands").map((p) => p.id)).not.toContain("chat-routes");
    expect(reg.searchAll("cli codex", "/").some((r) => r.item.providerId === "chat-routes")).toBe(false);
  });

  it("every category has at least one provider and all providers map to a category", () => {
    for (const c of CATEGORIES) expect(BUILTIN_PROVIDERS.some((p) => p.categoryId === c.id)).toBe(true);
    for (const p of BUILTIN_PROVIDERS) expect(CATEGORIES.some((c) => c.id === p.categoryId)).toBe(true);
  });

  it("maps video projects and memory into refs", async () => {
    const vids = await get("video-projects").load!({
      request: async () => ({}) as never,
      fetchJson: async <T,>() => ({ projects: [{ id: "v1", name: "Reel", aspect: "9:16", thumbnailUrl: "/plugins/x", lastEditedAt: 9 }] }) as T,
    });
    expect(vids[0]).toMatchObject({ ref: { kind: "video", value: "v1" }, thumbnail: "/plugins/x", badge: "9:16" });
    const mem = await get("memory").search!(ctxWith({}), "pricing decision");
    expect(itemInsertText(mem[0])).toBe("[memory:pricing decision]");
  });
});
