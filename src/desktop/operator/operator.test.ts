import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import type { DesktopAdapter, WindowRef } from "../control/adapter.js";
import { ALL_CAPABILITIES } from "../control/adapter.js";
import { swayWindows, wtypeChordArgs } from "../control/sway.js";
import { fixCentredChildOrigin, frameOffset, rawToSnapshot } from "./atspi.js";
import { LineSplitter, parseActionLine, streamActions } from "./brain.js";
import { CdpBackend, cdpToSnapshot, chromeOffset } from "./cdp.js";
import { detectEarlyIntent } from "./early.js";
import { execute, type ExecContext } from "./executor.js";
import { JsonLineWorker } from "./json-worker.js";
import { runOperator, type OperatorDeps } from "./operator.js";
import { describeSnapshot, Perception, rankElements } from "./perception.js";
import {
  actionRisk,
  guardConfig,
  isAffirmative,
  isStopUtterance,
  needsExplicitConfirm,
  secretFieldReason,
  secretTextReason,
  sensitiveWindowReason,
} from "./safety.js";
import { TurnTrace } from "./trace.js";
import type { OpElement, OpSnapshot, PerceptionBackend } from "./types.js";
import { UiaBackend, uiaToSnapshot } from "./uia.js";
import { pngSize, visionLinesToElements } from "./vision.js";

// ── fakes ────────────────────────────────────────────────────────────────────

const WIN: WindowRef = {
  id: "7",
  app: "org.gnome.texteditor",
  title: "notes.txt",
  pid: 42,
  rect: { x: 100, y: 50, width: 800, height: 600 },
  focused: true,
};

function fakeAdapter(log: string[]): DesktopAdapter {
  const noop = async () => {};
  return {
    platform: "sway",
    supported: true,
    capabilities: ALL_CAPABILITIES,
    monitors: async () => [],
    listWindows: async () => [WIN],
    windowRect: async () => WIN.rect,
    screenshot: async () => ({ path: "/tmp/x.png" }),
    launch: async () => ({ window: WIN }),
    focus: noop,
    maximize: noop,
    fullscreen: noop,
    minimize: noop,
    close: noop,
    moveToMonitor: noop,
    clickAt: async (x, y) => {
      log.push(`pointer ${x},${y}`);
    },
    typeText: async (t) => {
      log.push(`os-type ${t}`);
    },
    key: async (k) => {
      log.push(`os-key ${k}`);
    },
    scroll: noop,
  };
}

function fakeBackend(
  els: OpElement[],
  log: string[],
  t0 = Date.now(),
): PerceptionBackend & { rev: number } {
  const b = {
    source: "atspi" as const,
    rev: 1,
    covers: async () => true,
    snapshot: async (): Promise<OpSnapshot> => ({
      source: "atspi",
      window: { id: "w1", title: WIN.title, app: WIN.app, pid: 42 },
      elements: els,
      rev: b.rev,
      truncated: false,
      ms: 1,
    }),
    act: async (_w: WindowRef, el: OpElement, action: string, text?: string) => {
      log.push(`act ${action} ${el.id}${text ? ` ${text}` : ""} @${Date.now() - t0}`);
      b.rev++;
      return { done: true, via: `fake:${action}` };
    },
    waitChange: async (_w: WindowRef, since: number) => ({ changed: b.rev > since, rev: b.rev }),
  };
  return b;
}

const EL = (id: string, role: string, name: string, extra: Partial<OpElement> = {}): OpElement => ({
  id,
  role,
  name,
  rect: { x: 200, y: 100, width: 80, height: 30 },
  ...extra,
});

function ctxFor(els: OpElement[], log: string[], over: Partial<ExecContext> = {}): ExecContext {
  const adapter = fakeAdapter(log);
  const backend = fakeBackend(els, log);
  const perception = new Perception({
    adapter,
    brain: async () => ({ baseUrl: "x", model: "m" }),
    platform: "linux",
    backends: { atspi: backend, cdp: { ...backend, covers: async () => false }, vision: backend },
  });
  return {
    adapter,
    perception,
    trace: new TurnTrace("t", Date.now(), null),
    guard: guardConfig(),
    signal: new AbortController().signal,
    runId: "r",
    highlight: (ev) =>
      log.push(`ring ${ev.phase}${ev.target ? ` ${ev.target.x},${ev.target.y}` : ""}`),
    highlightMs: 150,
    platform: "linux",
    env: {},
    isFinal: () => true,
    confirmed: new Set(),
    window: WIN,
    snap: null,
    backend: null,
    seen: new Map(),
    ...over,
  };
}

// ── safety ───────────────────────────────────────────────────────────────────

describe("safety", () => {
  const cfg = guardConfig({ denyClasses: ["MyVault"], denyTitles: ["secret project"] });
  it("guards password managers, sign-in / 2FA windows, banking sites and orb privacy lists", () => {
    expect(sensitiveWindowReason({ app: "org.keepassxc.KeePassXC", title: "db" }, cfg)).toMatch(
      /protected/,
    );
    expect(sensitiveWindowReason({ app: "myvault", title: "x" }, cfg)).toMatch(/protected/);
    expect(
      sensitiveWindowReason({ app: "chrome", title: "Sign in - Google Accounts" }, cfg),
    ).toMatch(/sign-in/);
    expect(
      sensitiveWindowReason({ app: "chrome", title: "Enter your 2-Step code" }, cfg),
    ).toBeTruthy();
    expect(
      sensitiveWindowReason({ app: "chrome", title: "Secret Project board" }, cfg),
    ).toBeTruthy();
    expect(
      sensitiveWindowReason({ app: "chrome", title: "Home" }, cfg, "https://www.chase.com/x"),
    ).toMatch(/banking/);
    expect(
      sensitiveWindowReason({ app: "chrome", title: "Inbox" }, cfg, "https://mail.google.com/"),
    ).toBeNull();
  });
  it("never types secrets", () => {
    expect(secretTextReason("sk-proj-abcdefghijklmnop1234567890")).toBeTruthy(); // made-up key, gitleaks:allow
    expect(secretTextReason("4111 1111 1111 1111")).toBeTruthy();
    expect(secretTextReason("123456")).toMatch(/one-time/);
    expect(secretTextReason("call mom")).toBeNull();
    expect(secretFieldReason({ role: "password text", name: "", secret: true })).toBeTruthy();
    expect(secretFieldReason({ role: "entry", name: "Verification code" })).toBeTruthy();
    expect(secretFieldReason({ role: "entry", name: "Search mail" })).toBeNull();
  });
  it("classifies risk: prep / normal / side effect / destructive", () => {
    expect(actionRisk({ do: "open_url", url: "x" })).toBe("prep");
    expect(actionRisk({ do: "click", id: "e1" }, { name: "Export", role: "push button" })).toBe(
      "normal",
    );
    expect(actionRisk({ do: "click", id: "e1" }, { name: "Send", role: "button" })).toBe(
      "side_effect",
    );
    expect(actionRisk({ do: "click", id: "e1" }, { name: "Delete forever", role: "button" })).toBe(
      "destructive",
    );
    expect(actionRisk({ do: "click", id: "e1" }, { name: "Place order", role: "button" })).toBe(
      "destructive",
    );
    expect(actionRisk({ do: "key", keys: "ctrl+s" })).toBe("side_effect");
    expect(actionRisk({ do: "key", keys: "alt+f4" })).toBe("destructive");
    expect(needsExplicitConfirm("side_effect", { name: "Send" })).toBe(true);
    expect(needsExplicitConfirm("side_effect", { name: "Save" })).toBe(false);
    expect(isAffirmative("yes, send it")).toBe(true);
    expect(isAffirmative("maybe later")).toBe(false);
    expect(isStopUtterance("stop")).toBe(true);
    expect(isStopUtterance("stop the music in spotify and play")).toBe(true);
    expect(isStopUtterance("open chrome")).toBe(false);
  });
});

// ── brain stream ─────────────────────────────────────────────────────────────

describe("brain", () => {
  it("parses action lines, ignores prose / fences, validates shape", () => {
    expect(parseActionLine('{"do":"click","id":"e3"}')).toEqual({ do: "click", id: "e3" });
    expect(parseActionLine('- {"action":"key","keys":"ctrl+s"},')).toEqual({
      do: "key",
      keys: "ctrl+s",
    });
    expect(parseActionLine("```json")).toBeNull();
    expect(parseActionLine("Sure, I'll click it")).toBeNull();
    expect(parseActionLine('{"do":"click"}')).toBeNull();
    expect(parseActionLine('{"do":"rm -rf"}')).toBeNull();
    expect(parseActionLine('{"do":"wait","ms":99999}')).toEqual({ do: "wait", ms: 3000 });
  });
  it("splits a token stream into lines", () => {
    const s = new LineSplitter();
    expect(s.push('{"do":')).toEqual([]);
    expect(s.push('"done"}\n{"do"')).toEqual(['{"do":"done"}']);
    expect(s.flush()).toEqual(['{"do"']);
  });
  it("hands each action over as soon as its line is complete (before the stream ends)", async () => {
    const chunks = [
      '{"do":"click",',
      '"id":"e1"}\n{"do":"ty',
      'pe","text":"hi"}\n',
      '{"do":"done"}',
    ];
    const enc = new TextEncoder();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const body = new ReadableStream<Uint8Array>({
      async start(c) {
        for (const [i, ch] of chunks.entries()) {
          c.enqueue(
            enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: ch } }] })}\n\n`),
          );
          if (i === 1) await gate; // the rest of the plan is still "generating"
        }
        c.enqueue(enc.encode("data: [DONE]\n\n"));
        c.close();
      },
    });
    const fetchFn = vi.fn(
      async () => new Response(body, { status: 200 }),
    ) as unknown as typeof fetch;
    const got: string[] = [];
    const p = streamActions(
      { baseUrl: "http://b/v1", model: "m" },
      [],
      (a) => {
        got.push(a.do);
        if (a.do === "click") release();
        return true;
      },
      undefined,
      fetchFn,
    );
    const r = await p;
    expect(got).toEqual(["click", "type", "done"]);
    expect(r.firstTokenMs).not.toBeNull();
  });
});

// ── perception ───────────────────────────────────────────────────────────────

describe("perception", () => {
  it("AT-SPI window-relative bounds + compositor origin, CSD shadow trimmed", () => {
    expect(frameOffset([0, 0, 800, 600], WIN.rect)).toEqual({ dx: 100, dy: 50 });
    expect(frameOffset([0, 0, 852, 652], WIN.rect)).toEqual({ dx: 74, dy: 24 });
    const s = rawToSnapshot(
      {
        window: { wid: "e1", name: "n", pid: 42, app: "a", frame: [0, 0, 800, 600] },
        rev: 3,
        truncated: false,
        elements: [
          { id: "e2", role: "push button", name: "Save", x: 10, y: 20, w: 50, h: 30 },
          { id: "e3", role: "password text", name: "", x: 0, y: 0, w: 9, h: 9 },
        ],
      },
      WIN,
      2,
    );
    expect(s.elements[0].rect).toEqual({ x: 110, y: 70, width: 50, height: 30 });
    expect(s.elements[1].secret).toBe(true);
  });
  it("GTK4 button origin reported at its centred label → corrected to the real widget", () => {
    // Measured in the nested session: Export is really at 231,79 (79x34); AT-SPI said 248,84.
    const [btn, lbl] = fixCentredChildOrigin([
      { id: "e7", role: "push button", name: "Export", x: 248, y: 84, w: 79, h: 34, st: "" },
      { id: "e8", role: "label", name: "Export", x: 248, y: 84, w: 45, h: 24, st: "" },
    ] as never);
    expect([btn.x, btn.y]).toEqual([231, 79]);
    expect([lbl.x, lbl.y]).toEqual([248, 84]);
    // Unrelated neighbours are untouched.
    const [a] = fixCentredChildOrigin([
      { id: "e2", role: "push button", name: "Save", x: 10, y: 10, w: 80, h: 30, st: "" },
      { id: "e3", role: "label", name: "Other", x: 10, y: 10, w: 40, h: 20, st: "" },
    ] as never);
    expect(a.x).toBe(10);
  });
  it("CDP viewport rects + browser chrome offset → global", () => {
    const s = cdpToSnapshot(
      {
        url: "http://x/",
        title: "Inbox",
        rev: 5,
        chromeTop: 80,
        chromeLeft: 0,
        truncated: false,
        els: [
          {
            id: "d1",
            role: "link",
            name: "Invoice",
            x: 10,
            y: 10,
            w: 100,
            h: 20,
            st: "",
            href: "http://x/1",
          },
        ],
      },
      WIN,
      1,
    );
    expect(s.elements[0].rect).toEqual({ x: 110, y: 140, width: 100, height: 20 });
    expect(s.url).toBe("http://x/");
  });
  it("Wayland CSD: Chrome outer size includes the shadow → inset removed from the chrome offset", () => {
    // Measured in nested sway: window 800x900, outer 820x920, inner 800x810 → real toolbar 90 px, no side border.
    const raw = { chromeTop: 110, chromeLeft: 10, outerW: 820, outerH: 920 } as never;
    expect(chromeOffset(raw, { x: 800, y: 0, width: 800, height: 900 })).toEqual({
      left: 0,
      top: 90,
    });
    // Outer == window (X11 / Windows): unchanged.
    expect(
      chromeOffset({ chromeTop: 80, chromeLeft: 0, outerW: 800, outerH: 900 } as never, {
        x: 0,
        y: 0,
        width: 800,
        height: 900,
      }),
    ).toEqual({ left: 0, top: 80 });
  });
  it("after Enter: waits out a started navigation, returns fast when nothing navigates", async () => {
    const backend = new CdpBackend("http://x");
    const seq = (states: Array<{ u: string; l: boolean; r: string } | null>) => {
      let i = 0;
      (backend as unknown as { sessionFor: () => Promise<unknown> }).sessionFor = async () => ({
        eval: async () => {
          const v = states[Math.min(i++, states.length - 1)];
          if (!v) throw new Error("context destroyed");
          return v;
        },
      });
    };
    const A = "http://h/mail";
    const B = "http://h/mail?q=stripe";
    seq([
      { u: A, l: true, r: "complete" },
      null,
      { u: B, l: false, r: "loading" },
      { u: B, l: false, r: "complete" },
    ]);
    expect(await backend.afterSubmit(WIN, A, 250, 2_000)).toBe(true);
    seq([{ u: A, l: false, r: "complete" }]);
    const t0 = Date.now();
    expect(await backend.afterSubmit(WIN, A, 100, 2_000)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(400);
  });
  it("UIA physical px pass through unchanged", () => {
    const s = uiaToSnapshot(
      {
        window: { wid: "u1", name: "Notepad", pid: 9, rect: [0, 0, 1920, 1080] },
        elements: [
          { id: "u4", role: "button", name: "Save", x: 2000, y: 40, w: 90, h: 30, st: "" },
        ],
        rev: 1,
        truncated: false,
      },
      { id: "123", app: "notepad", title: "x" },
      3,
    );
    expect(s.elements[0].rect.x).toBe(2000);
    expect(s.window?.rect?.width).toBe(1920);
  });
  it("vision lines scale from image px to the window region", () => {
    const els = visionLinesToElements(
      '{"role":"button","name":"OK","x":100,"y":50,"w":40,"h":20}\njunk',
      { x: 1000, y: 0, width: 400, height: 300 },
      800,
      600,
    );
    expect(els).toEqual([
      { id: "v1", role: "button", name: "OK", rect: { x: 1050, y: 25, width: 20, height: 10 } },
    ]);
    const png = Buffer.alloc(24);
    png.writeUInt32BE(0x49484452, 12);
    png.writeUInt32BE(640, 16);
    png.writeUInt32BE(480, 20);
    expect(pngSize(png)).toEqual({ width: 640, height: 480 });
  });
  it("ranks elements by task words and keeps screen order; compact lines", () => {
    const els = Array.from({ length: 100 }, (_, i) =>
      EL(`e${i}`, "push button", i === 70 ? "Export" : `Btn ${i}`),
    );
    const top = rankElements(els, "click the blue export button", 10);
    expect(top.map((e) => e.id)).toContain("e70");
    expect(top.length).toBe(10);
    const text = describeSnapshot(
      {
        source: "atspi",
        window: { id: "1", title: "T", app: "a" },
        elements: [EL("e1", "entry", "To", { value: "x@y", st: "fe" })],
        rev: 1,
        truncated: false,
        ms: 1,
      },
      "x",
    );
    expect(text).toContain('e1 entry "To" ="x@y" [fe]');
  });
});

// ── UIA worker (mocked PowerShell) ───────────────────────────────────────────

describe("UIA helper over JSON lines (mocked PowerShell, NOT real Windows)", () => {
  it("snapshot + act round-trip through the worker protocol", async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const proc = Object.assign(new EventEmitter(), { stdin, stdout, stderr, kill: () => true });
    stdin.on("data", (d: Buffer) => {
      for (const line of d.toString().split("\n").filter(Boolean)) {
        const req = JSON.parse(line) as { id: number; op: string; el?: string };
        let res: Record<string, unknown> = {};
        if (req.op === "snapshot")
          res = {
            window: { wid: "u1", name: "Untitled - Notepad", pid: 77, rect: [0, 0, 1600, 900] },
            elements: [
              {
                id: "u2",
                role: "edit",
                name: "Text editor",
                x: 10,
                y: 60,
                w: 1500,
                h: 800,
                st: "fe",
              },
              { id: "u3", role: "button", name: "Save", x: 20, y: 5, w: 60, h: 30, st: "" },
            ],
            rev: 4,
            truncated: false,
          };
        if (req.op === "act") res = { done: true, via: "uia:invoke" };
        stdout.write(`${JSON.stringify({ id: req.id, ok: true, ...res })}\n`);
      }
    });
    setTimeout(() => stdout.write(`${JSON.stringify({ id: 0, ok: true, ready: true })}\n`), 5);
    const b = new UiaBackend(new JsonLineWorker(() => proc as never, "UIA"));
    const w: WindowRef = { id: "4242", app: "notepad", title: "Untitled - Notepad", pid: 77 };
    expect(await b.covers(w)).toBe(true);
    const s = await b.snapshot(w);
    expect(s.source).toBe("uia");
    expect(s.elements.map((e) => e.name)).toEqual(["Text editor", "Save"]);
    expect(await b.act(w, s.elements[1], "click")).toEqual({ done: true, via: "uia:invoke" });
    await expect(b.act(w, { ...s.elements[0], secret: true }, "set_text", "x")).rejects.toThrow(
      /password/,
    );
  });
});

// ── executor ─────────────────────────────────────────────────────────────────

describe("executor", () => {
  it("rings the target, waits ~150 ms, then acts element-level and verifies by tree delta", async () => {
    const log: string[] = [];
    const ctx = ctxFor([EL("e5", "push button", "Export")], log);
    const t0 = Date.now();
    const out = await execute(ctx, { do: "click", id: "e5" });
    expect(out).toMatchObject({ status: "ok", changed: true, via: "fake:click" });
    const ringIdx = log.findIndex((l) => l.startsWith("ring start 200,100"));
    const actIdx = log.findIndex((l) => l.startsWith("act click e5"));
    expect(ringIdx).toBeGreaterThanOrEqual(0);
    expect(actIdx).toBeGreaterThan(ringIdx);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(145);
    expect(ctx.trace.entries.map((e) => e.kind).slice(0, 4)).toEqual([
      "perceive",
      "highlight",
      "act",
      "verify",
    ]);
  });
  it("blocks side effects before the final transcript and asks before destructive / external acts", async () => {
    const log: string[] = [];
    const early = ctxFor([EL("e1", "push button", "Send")], log, { isFinal: () => false });
    expect((await execute(early, { do: "click", id: "e1" })).status).toBe("needs_final");
    const fin = ctxFor([EL("e1", "push button", "Send")], log);
    const ask = await execute(fin, { do: "click", id: "e1" });
    expect(ask).toMatchObject({ status: "needs_confirm" });
    fin.confirmed.add(JSON.stringify({ do: "click", id: "e1" }));
    expect((await execute(fin, { do: "click", id: "e1" })).status).toBe("ok");
    expect(log.filter((l) => l.startsWith("act click e1"))).toHaveLength(1);
  });
  it("refuses secrets and password fields; guarded windows are never perceived", async () => {
    const log: string[] = [];
    const ctx = ctxFor([EL("e9", "password text", "", { secret: true })], log);
    expect((await execute(ctx, { do: "type", id: "e9", text: "hunter2" })).status).toBe("blocked");
    expect(
      (await execute(ctx, { do: "type", text: "ghp_abcdefghijklmnopqrstuvwxyz123456" })).status,
    ).toBe("blocked");
    const vault = ctxFor([EL("e1", "push button", "Copy")], log, {
      window: { ...WIN, app: "org.keepassxc.KeePassXC" },
    });
    const r = await execute(vault, { do: "click", id: "e1" });
    expect(r.status).toBe("missing");
    expect(vault.trace.entries.some((e) => e.kind === "blocked")).toBe(true);
    expect(log.some((l) => l.startsWith("act"))).toBe(false);
  });
  it("falls back to a pointer click at the element centre when there is no element action", async () => {
    const log: string[] = [];
    const ctx = ctxFor([EL("e5", "push button", "Export")], log);
    const b = await ctx.perception.backendFor(WIN);
    b.act = async () => {
      throw new Error("no action");
    };
    await execute(ctx, { do: "click", id: "e5" });
    expect(log).toContain("pointer 240,115");
  });
  it("abort stops before acting", async () => {
    const log: string[] = [];
    const ac = new AbortController();
    const ctx = ctxFor([EL("e5", "push button", "Export")], log, { signal: ac.signal });
    const p = execute(ctx, { do: "click", id: "e5" });
    setTimeout(() => ac.abort(new Error("barge-in")), 30);
    await expect(p).rejects.toThrow(/barge-in/);
    expect(log.some((l) => l.startsWith("act"))).toBe(false);
  });
});

// ── operator loop ────────────────────────────────────────────────────────────

function sse(lines: string[]): Response {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        for (const l of lines)
          c.enqueue(
            enc.encode(
              `data: ${JSON.stringify({ choices: [{ delta: { content: `${l}\n` } }] })}\n\n`,
            ),
          );
        c.enqueue(enc.encode("data: [DONE]\n\n"));
        c.close();
      },
    }),
    { status: 200 },
  );
}

describe("operator loop", () => {
  function deps(els: OpElement[], log: string[], replies: string[][]): OperatorDeps {
    const adapter = fakeAdapter(log);
    const backend = fakeBackend(els, log);
    let call = 0;
    const prompts: string[] = [];
    const fetchFn = (async (_u: string, init: RequestInit) => {
      prompts.push(String(init.body));
      return sse(replies[Math.min(call++, replies.length - 1)]);
    }) as unknown as typeof fetch;
    return {
      adapter,
      perception: new Perception({
        adapter,
        brain: async () => ({ baseUrl: "x", model: "m" }),
        platform: "linux",
        backends: {
          atspi: backend,
          cdp: { ...backend, covers: async () => false },
          vision: backend,
        },
      }),
      brain: { baseUrl: "http://b/v1", model: "m" },
      highlight: (ev) => log.push(`ring ${ev.phase}`),
      traceDir: null,
      env: { INFINIBOT_OPERATOR_HIGHLIGHT_MS: "5" },
      platform: "linux",
      fetchFn,
      prompts,
    } as OperatorDeps & { prompts: string[] };
  }

  it("multi-action plan in one model call: type + save → done", async () => {
    const log: string[] = [];
    const d = deps([EL("e2", "text", "", { st: "fe" }), EL("e3", "push button", "Save")], log, [
      [
        '{"do":"type","id":"e2","text":"call mom"}',
        '{"do":"key","keys":"ctrl+s"}',
        '{"do":"done","say":"Saved."}',
      ],
    ]);
    const r = await runOperator({ task: "in notes type 'call mom' and save" }, d);
    expect(r.status).toBe("done");
    expect(r.say).toBe("Saved.");
    expect(r.modelCalls).toBe(1);
    expect(log).toContain("os-key ctrl+s");
    expect(log.some((l) => l.startsWith("act insert_text e2 call mom"))).toBe(true);
    expect(r.firstActionMs).not.toBeNull();
    const body = JSON.parse((d as unknown as { prompts: string[] }).prompts[0]);
    expect(body.messages[0].content.length).toBeLessThan(1500); // lean profile prompt
    expect(body.stream).toBe(true);
  });
  it("destructive act → needs_confirm with the pending action; confirmed resume runs it", async () => {
    const log: string[] = [];
    const els = [EL("e4", "push button", "Delete")];
    const d = deps(els, log, [['{"do":"click","id":"e4"}'], ['{"do":"done","say":"Deleted."}']]);
    const r = await runOperator({ task: "click delete" }, d);
    expect(r.status).toBe("needs_confirm");
    expect(r.pending?.action).toEqual({ do: "click", id: "e4" });
    expect(log.some((l) => l.startsWith("act"))).toBe(false);
    const r2 = await runOperator(
      { task: "click delete", confirmedActions: [r.pending!.action] },
      d,
    );
    expect(r2.status).toBe("done");
    expect(log.filter((l) => l.startsWith("act click e4"))).toHaveLength(1);
  });
  it('degenerate decode ("!!!!…") → cut short and re-planned once with sampling', async () => {
    const log: string[] = [];
    const d = deps([EL("e6", "push button", "Export")], log, [
      ['{"do":"' + "!".repeat(200)],
      ['{"do":"click","id":"e6"}', '{"do":"done","say":"Exported."}'],
    ]);
    const r = await runOperator({ task: "click the export button" }, d);
    expect(r.status).toBe("done");
    expect(r.modelCalls).toBe(2);
    const p = (d as unknown as { prompts: string[] }).prompts;
    expect(JSON.parse(p[0]).temperature).toBe(0);
    expect(JSON.parse(p[1]).temperature).toBe(0.4);
    expect(log.filter((l) => l.startsWith("act click e6"))).toHaveLength(1);
  });
  it("cancel mid-run → cancelled, nothing more acts", async () => {
    const log: string[] = [];
    const d = deps([EL("e5", "push button", "Export")], log, [
      ['{"do":"wait","ms":2000}', '{"do":"click","id":"e5"}'],
    ]);
    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error("barge-in")), 50);
    const r = await runOperator({ task: "click export", signal: ac.signal }, d);
    expect(r.status).toBe("cancelled");
    expect(log.some((l) => l.startsWith("act"))).toBe(false);
  });
});

// ── act while talking + sway ─────────────────────────────────────────────────

describe("early intent + sway helpers", () => {
  it("detects stable app / site targets only when complete", () => {
    expect(detectEarlyIntent("open gmail in chrome and")).toMatchObject({
      url: "https://mail.google.com/",
    });
    expect(detectEarlyIntent("in notes type")).toMatchObject({ app: { label: "Text Editor" } });
    expect(detectEarlyIntent("open example.com and")).toMatchObject({ url: "https://example.com" });
    expect(detectEarlyIntent("open the")).toBeNull();
    expect(detectEarlyIntent("what is the weather")).toBeNull();
    expect(
      detectEarlyIntent("open mail in", {
        INFINIBOT_OPERATOR_SITES: '{"mail":"http://127.0.0.1:8977/"}',
      }),
    ).toMatchObject({ url: "http://127.0.0.1:8977/" });
  });
  it("sway tree → windows; wtype chords", () => {
    const tree = {
      id: 1,
      type: "root",
      name: "root",
      rect: { x: 0, y: 0, width: 0, height: 0 },
      nodes: [
        {
          id: 2,
          type: "output",
          name: "HEADLESS-1",
          rect: { x: 0, y: 0, width: 1600, height: 900 },
          nodes: [
            {
              id: 3,
              type: "workspace",
              name: "1",
              rect: { x: 0, y: 0, width: 1600, height: 900 },
              nodes: [
                {
                  id: 9,
                  type: "con",
                  name: "Inbox",
                  app_id: "google-chrome",
                  pid: 5,
                  focused: true,
                  rect: { x: 0, y: 0, width: 1600, height: 900 },
                },
              ],
            },
          ],
        },
      ],
    };
    const ws = swayWindows(tree as never);
    expect(ws).toHaveLength(1);
    expect(ws[0].output).toBe("HEADLESS-1");
    expect(wtypeChordArgs("ctrl+s")).toEqual(["-M", "ctrl", "-k", "s", "-m", "ctrl"]);
    expect(wtypeChordArgs("enter")).toEqual(["-k", "Return"]);
  });
});
