/**
 * Agent Office 3D harness — mounts <office-3d-view> with 12 mock live agents
 * (MeshWorldModel-shaped runs + agents.list rows) and a mock gateway client
 * (chat.history / chat.send / subagents.message; office.layout.get missing →
 * built-in layout). Query: ?light=day|sunset|night &quality=high|medium|low
 * &mode=walk &card=<agent id> &open=edit|rooms|settings|top &room=<id> &agent=<id> &team=0 &preset=<preset id> &agents=<0…60>
 *
 * Layout RPCs are backed by sessionStorage (save → reload works). Drivers may
 * seed `window.__officeLayout` before load to test a copy of a saved layout,
 * and read `window.__rpcLog` to assert which RPCs a control really sent.
 *
 *   pnpm -C ui exec vite --port 5199   →  http://localhost:5199/office3d-harness.html
 */
import "../styles/base.css";
import "../styles/glass/tokens.css";
import "../ui/views/office3d/office-3d-view";
import type { Office3DView } from "../ui/views/office3d/office-3d-view";
import { applyPreset } from "../ui/views/office3d/presets/index";
import type { OfficeLayout, OfficePresetId } from "../ui/views/office3d/types";

const q = new URLSearchParams(location.search);
if (q.get("light")) localStorage.setItem("infinibot.office3d.lighting", q.get("light")!);
else localStorage.removeItem("infinibot.office3d.lighting");
localStorage.setItem("infinibot.office3d.quality", q.get("quality") ?? "auto");
if (q.get("team")) localStorage.setItem("infinibot.office3d.team", q.get("team")!);
else localStorage.removeItem("infinibot.office3d.team");

const seedNames: Array<[string, string, string?]> = [
  ["main", "Olivia", "🦊"], ["coder", "Leo"], ["research", "Max"], ["design", "Mia"], ["ops", "Sam"], ["growth", "Ava"],
  ["sales", "Noah"], ["support", "Zoe"], ["finance", "Ethan"], ["legal", "Ivy"], ["content", "Luca"], ["data", "Nina"],
];
const wanted = q.get("agents") == null ? seedNames.length : Math.max(0, Number(q.get("agents")) || 0);
const EXTRA = ["Aria", "Theo", "Lena", "Omar", "Priya", "Yuki", "Diego", "Freya", "Kofi", "Hana", "Marco", "Elif", "Tariq"];
const names = Array.from({ length: wanted }, (_, i): [string, string, string?] => seedNames[i] ?? [`crew-${i}`, `${EXTRA[i % EXTRA.length]} ${Math.floor(i / EXTRA.length) + 1}`]);
const now = Date.now();
const tasks: Record<string, [string, string?, number?]> = {
  coder: ["working", "Refactor the checkout webhook + add retries", 2_000],
  research: ["working", "Compare 5 CRM vendors for the client brief", 4_000],
  design: ["working", "Hero section v3 — premium glass cards", 1_000],
  ops: ["thinking", "Planning the Fly.io rollout window", 60_000],
  growth: ["working", "Drafting 7 IG carousel hooks", 3_000],
  finance: ["waiting", "Needs approval: Q4 budget export"],
  data: ["working", "Backfilling funnel events (Nov 1–29)", 5_000],
  legal: ["error", "Contract PDF failed to parse"],
};
// Larger teams: a realistic share of the extra agents is busy.
for (let i = seedNames.length; i < wanted; i++) {
  if (i % 3 === 0) tasks[`crew-${i}`] = ["working", ["Summarising client calls", "Indexing the knowledge base", "Rendering product stills"][i % 3 === 0 ? (i / 3) % 3 : 0]!, 2_000];
  else if (i % 11 === 0) tasks[`crew-${i}`] = ["waiting", "Needs approval: send campaign"];
}
const runs = new Map<string, Record<string, unknown>>();
const tools = new Map<string, { kind: string; label: string; at: number }>();
for (const [id, label] of names) {
  const t = tasks[id];
  if (!t) continue;
  const key = `agent:${id}:main`;
  runs.set(key, { sessionKey: key, agentId: id, label, nodeId: "local", status: t[0] === "thinking" ? "working" : t[0] === "error" ? "failed" : t[0], progress: 0.4, currentTask: t[1], lastActivityAt: now - (t[2] ?? 0), startedAt: now - 600_000 });
  if (t[0] === "working") tools.set(key, { kind: "exec", label: id === "coder" ? "Bash: pnpm test src/checkout" : "Write: notes.md", at: now - (t[2] ?? 0) });
}
const listeners = new Set<() => void>();
// Live feed: working agents keep reporting tool calls (so they stay "Working", not "Thinking").
setInterval(() => {
  const t = Date.now();
  for (const [key, run] of runs) {
    const id = String(run.agentId);
    if (tasks[id]?.[0] !== "working") continue;
    run.lastActivityAt = t;
    const tool = tools.get(key);
    if (tool) tool.at = t;
  }
  for (const fn of listeners) fn();
}, 3000);
const model = { agents: runs, tools, lastEffectId: 0, effectsSince: () => [], subscribe: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn)) };

const history = new Map<string, Array<{ role: string; content: string }>>([
  ["agent:coder:main", [
    { role: "user", content: "Can you add retries to the checkout webhook?" },
    { role: "assistant", content: "On it — adding exponential backoff (3 tries) and an idempotency key. Tests next." },
  ]],
]);
// Gateway layout store stand-in: sessionStorage, so save → reload is testable.
const LAYOUT_STORE = "office3d-harness.layout";
const seeded = window as unknown as { __officeLayout?: OfficeLayout; __rpcLog?: Array<{ method: string; params: unknown }> };
seeded.__rpcLog = [];
if (!sessionStorage.getItem(LAYOUT_STORE)) {
  const preset = q.get("preset");
  const seed = seeded.__officeLayout ?? (preset ? applyPreset(preset as OfficePresetId, { agents: names.map(([id, name]) => ({ id, name })) }) : null);
  if (seed) sessionStorage.setItem(LAYOUT_STORE, JSON.stringify(seed));
}
/** Sample answers for the wall-screen sources (shapes from wall-screens/sources.ts). */
function sampleScreens(method: string): unknown {
  const t = Date.now();
  const H = 3_600_000;
  switch (method) {
    case "kanban.tasks.list":
      return { tasks: ["backlog", "todo", "todo", "in_progress", "in_progress", "in_progress", "review", "review", "done", "done", "done", "done"].map((status, i) => ({ id: `t${i}`, title: `Sample task ${i + 1}`, status, updatedAt: t - i * H })) };
    case "git.log":
      return { commits: Array.from({ length: 6 }, (_, i) => ({ subject: `Sample commit ${i + 1}`, short: `abc12${i}`, timestamp: t - i * H })) };
    case "subagents.list":
      return { subagents: names.slice(1, 7).map(([id, label], i) => ({ runId: id, label: `${label} run`, status: i === 4 ? "blocked" : "running", coderBackend: "claude", lastUpdateAt: t - i * 60_000, progress: 20 + i * 12 })) };
    case "verification.list":
      return { records: Array.from({ length: 9 }, (_, i) => ({ runId: `r${i}`, label: `Sample run ${i + 1}`, state: i === 3 ? "failed" : i === 5 ? "unverified" : "verified", updatedAt: t - i * H, result: { claims: [1, 2], checks_run: [1] } })) };
    case "approvals.list":
      return { pendingCount: 1, approvals: [{ title: "Sample approval", kind: "approval" }] };
    case "reports.list":
      return { total: 24, reports: Array.from({ length: 8 }, (_, i) => ({ title: `Sample report ${i + 1}`, category: ["research", "product", "audit"][i % 3], createdAt: t - i * 5 * H })) };
    case "ideas.list":
      return { ideas: [1, 2, 3], counts: { exploring: 2 } };
    case "health":
      return { ok: true, durationMs: 42, voice: { ready: true, configured: true, stt: "whisper", tts: "kokoro" }, channels: { telegram: { configured: true, running: true } }, channelLabels: { telegram: "Telegram" } };
    case "sessions.list":
      return { total: 31, sessions: Array.from({ length: 9 }, (_, i) => ({ updatedAt: t - i * 600_000 })) };
    default:
      return undefined;
  }
}

const client = {
  async request(method: string, raw?: unknown): Promise<unknown> {
    const params = raw as Record<string, unknown> | undefined;
    seeded.__rpcLog!.push({ method, params });
    await new Promise((r) => setTimeout(r, 60));
    if (method === "chat.history") return { messages: history.get(String(params?.sessionKey)) ?? [] };
    if (method === "chat.send" || method === "subagents.message") {
      const key = String(params?.sessionKey ?? "agent:coder:main");
      const h = history.get(key) ?? [];
      h.push({ role: "user", content: String(params?.message ?? "") });
      setTimeout(() => h.push({ role: "assistant", content: "Got it 👍 — I'll pick that up right after this task." }), 1500);
      history.set(key, h);
      return { ok: true };
    }
    if (method === "agents.list") return { defaultId: "main", mainKey: "main", agents: names.map(([id, name, emoji]) => ({ id, name, identity: { name, emoji } })) };
    if (method === "office.layout.get") {
      const l = sessionStorage.getItem(LAYOUT_STORE);
      if (l) return JSON.parse(l);
    }
    if (method === "office.layout.save") {
      sessionStorage.setItem(LAYOUT_STORE, JSON.stringify(params?.layout));
      return params?.layout;
    }
    if (method === "office.layout.list") {
      const l = JSON.parse(sessionStorage.getItem(LAYOUT_STORE) ?? "null") as OfficeLayout | null;
      return { layouts: l ? [{ id: l.id, name: l.name, preset: l.preset, updatedAt: l.updatedAt }] : [], activeId: l?.id ?? null };
    }
    const sample = sampleScreens(method);
    if (sample !== undefined) return sample;
    throw new Error(`unknown method ${method}`);
  },
};

const el = document.createElement("office-3d-view") as Office3DView;
el.client = client;
el.mobile = window.matchMedia("(max-width: 720px)").matches;
el.pinnedOverride = names.map(([id]) => id);
el.model = model as unknown as Office3DView["model"];
document.body.appendChild(el);
(window as unknown as { __harness: unknown }).__harness = { el, model, runs };

// Apply camera intents once the scene is up.
const ready = () => (window as unknown as { __office3d?: any }).__office3d;
const wait = setInterval(() => {
  const s = ready();
  if (!s) return;
  clearInterval(wait);
  setTimeout(() => {
    if (q.get("mode") === "walk") (el.renderRoot.querySelector('[data-mode="walk"]') as HTMLElement | null)?.click();
    if (q.get("room")) s.focusRoom(q.get("room"));
    if (q.get("agent")) (el as unknown as { openAgent: (id: string) => void }).openAgent(q.get("agent")!);
    if (q.get("card")) (el as unknown as { inspect: (id: string) => void }).inspect(q.get("card")!);
    if (q.get("open")) (el.renderRoot.querySelector(`[data-mode="${q.get("open")}"]`) as HTMLElement | null)?.click();
    if (q.get("look")) {
      const [yaw, pitch] = q.get("look")!.split(",").map(Number);
      (s.rig as any).yaw = yaw;
      (s.rig as any).pitch = pitch ?? 0;
      (s.rig as any).applyLook();
    }
    if (q.get("at")) {
      const [x, z] = q.get("at")!.split(",").map(Number);
      s.camera.position.x = x;
      s.camera.position.z = z;
    }
  }, 400);
}, 100);
