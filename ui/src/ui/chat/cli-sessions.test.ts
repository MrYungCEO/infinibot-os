import { describe, expect, it } from "vitest";

import {
  EMPTY_SESSIONS_QUERY,
  boundThreadFor,
  changeTouchesLink,
  filterSessions,
  groupSessionsByBackend,
  mergeChangedSessions,
  openBadge,
  parseLink,
  parseSessionsList,
  relativeTime,
  routeForSession,
  sessionSubtitle,
  type CliSessionRow,
} from "./cli-sessions";

const NOW = Date.parse("2026-11-03T12:00:00Z");
const row = (o: Partial<CliSessionRow> & Pick<CliSessionRow, "backend" | "id">): CliSessionRow => ({
  title: o.id,
  updatedAt: NOW - 60_000,
  messageCount: 2,
  open: false,
  resumeCommand: "",
  ...o,
});

const rows: CliSessionRow[] = [
  row({ backend: "claude-code", id: "c1", title: "Fix login bug", cwd: "/work/app", updatedAt: NOW - 3_600_000, model: "claude-opus-5-5", gitBranch: "main" }),
  row({ backend: "codex", id: "x1", title: "Health route", cwd: "/work/api", open: true, openVia: "process" }),
  row({ backend: "claude-code", id: "c2", title: "Docs pass", cwd: "/work/docs", status: "busy", open: true, openVia: "tmux" }),
  row({ backend: "gemini", id: "g1", title: "ok", cwd: "/work/app" }),
];

describe("cli sessions picker logic", () => {
  it("parses the gateway list payload, dropping unknown CLIs", () => {
    const list = parseSessionsList({
      sessions: [{ backend: "claude", id: "a", title: "T", updatedAt: 5, messageCount: 3, open: true, resumeCommand: "claude --resume a" }, { backend: "vim", id: "b" }, { backend: "codex" }],
      total: 1,
      nextOffset: null,
      backends: [{ backend: "claude-code", total: 1, open: 1 }, { backend: "nope", total: 3 }],
      projects: [{ cwd: "/w", count: 1 }],
    });
    expect(list.sessions).toHaveLength(1);
    expect(list.sessions[0]).toMatchObject({ backend: "claude-code", id: "a", messageCount: 3, open: true });
    expect(list.backends).toEqual([{ backend: "claude-code", total: 1, open: 1 }]);
    expect(list.projects).toEqual([{ cwd: "/w", count: 1 }]);
    expect(parseSessionsList(null).sessions).toEqual([]);
  });

  it("filters by text, CLI, project and open state", () => {
    expect(filterSessions(rows, { ...EMPTY_SESSIONS_QUERY, query: "login" }).map((r) => r.id)).toEqual(["c1"]);
    expect(filterSessions(rows, { ...EMPTY_SESSIONS_QUERY, query: "opus main" }).map((r) => r.id)).toEqual(["c1"]);
    expect(filterSessions(rows, { ...EMPTY_SESSIONS_QUERY, backend: "claude-code" }).map((r) => r.id)).toEqual(["c1", "c2"]);
    expect(filterSessions(rows, { ...EMPTY_SESSIONS_QUERY, cwd: "/work/app" }).map((r) => r.id)).toEqual(["c1", "g1"]);
    expect(filterSessions(rows, { ...EMPTY_SESSIONS_QUERY, openOnly: true }).map((r) => r.id)).toEqual(["x1", "c2"]);
  });

  it("groups under each CLI in switcher order", () => {
    const groups = groupSessionsByBackend(rows);
    expect(groups.map((g) => [g.backend, g.label, g.sessions.map((s) => s.id)])).toEqual([
      ["claude-code", "Claude Code", ["c1", "c2"]],
      ["codex", "Codex", ["x1"]],
      ["gemini", "Gemini CLI", ["g1"]],
    ]);
  });

  it("merges live pushes: updates rows, adds matching new ones, re-sorts open first", () => {
    const merged = mergeChangedSessions(rows, [
      row({ backend: "claude-code", id: "c1", title: "Fix login bug", open: true, openVia: "process", updatedAt: NOW }),
      row({ backend: "opencode", id: "o1", title: "new one", updatedAt: NOW }),
    ]);
    expect(merged.map((r) => r.id)).toEqual(["c1", "x1", "c2", "o1", "g1"]);
    expect(merged[0].cwd).toBe("/work/app"); // fields not in the push are kept
    const scoped = mergeChangedSessions(rows, [row({ backend: "opencode", id: "o2" })], { ...EMPTY_SESSIONS_QUERY, backend: "codex" });
    expect(scoped.some((r) => r.id === "o2")).toBe(false);
  });

  it("formats relative time, subtitles and open badges", () => {
    expect(relativeTime(NOW - 10_000, NOW)).toBe("now");
    expect(relativeTime(NOW - 5 * 60_000, NOW)).toBe("5m ago");
    expect(relativeTime(NOW - 3 * 3_600_000, NOW)).toBe("3h ago");
    expect(relativeTime(NOW - 2 * 86_400_000, NOW)).toBe("2d ago");
    expect(relativeTime(0, NOW)).toBe("");
    expect(sessionSubtitle(rows[0], NOW)).toBe("app · 1h ago · 2 msgs · claude-opus-5-5 · ⎇ main");
    expect(sessionSubtitle(row({ backend: "codex", id: "z", messageCount: null, updatedAt: NOW }), NOW)).toBe("now");
    expect(openBadge(rows[0])).toBeNull();
    expect(openBadge(rows[1])).toEqual({ text: "Open", tone: "open" });
    expect(openBadge(rows[2])).toEqual({ text: "Working", tone: "busy" });
  });

  it("reuses a thread already bound to the session, else binds a new one in the session folder", () => {
    const s = row({ backend: "codex", id: "x1", cwd: "/work/api", origins: [{ kind: "chat", sessionKey: "agent:main:webchat:k1" }] });
    expect(boundThreadFor(s, ["agent:main:webchat:k1"])).toBe("agent:main:webchat:k1");
    expect(boundThreadFor(s, ["other"])).toBeNull();
    expect(routeForSession(s)).toEqual({ mode: "cli", backend: "codex", cwd: "/work/api" });
  });

  it("knows when a push should reload the bound thread", () => {
    const link = parseLink({ backend: "claude", id: "c1", cwd: "/work/app" });
    expect(link).toEqual({ backend: "claude-code", id: "c1", cwd: "/work/app" });
    expect(changeTouchesLink(link, [rows[0]])).toBe(true);
    expect(changeTouchesLink(link, [rows[1]])).toBe(false);
    expect(changeTouchesLink(null, rows)).toBe(false);
    expect(parseLink({ backend: "x", id: "1" })).toBeNull();
  });
});
