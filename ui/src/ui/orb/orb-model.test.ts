import { describe, expect, it } from "vitest";
import { callStatusText, clipAttachment, clipAttachments, initialsOf, lassoMessage, modelLabel, readLassoAutoListen, readVoiceAgentId, safeAvatarUrl, statusLabel, voiceSessionKey, writeLassoAutoListen, writeVoiceAgentId, orbCredentials, parseOrbHash, toChatLines, toOrbAgents, toQuickActions } from "./orb-model.js";

describe("orb model", () => {
  it("turns pinned contacts into circles (order kept, deduped, capped)", () => {
    const rows = [
      { agentId: "cmo", name: "Chief Marketing Officer", sessionKey: "agent:cmo:main", avatarUrl: "/avatars/cmo.png" },
      { agentId: "cmo", name: "dup" },
      { agentId: "main", label: "InfiniBot" },
      { agentId: "x", name: "Evil", avatarUrl: "javascript:alert(1)" },
      { agentId: "" },
    ];
    const a = toOrbAgents(rows);
    expect(a.map((x) => x.id)).toEqual(["cmo", "main", "x"]);
    expect(a[0]).toMatchObject({ initials: "CM", avatarUrl: "/avatars/cmo.png", sessionKey: "agent:cmo:main" });
    expect(a[1]).toMatchObject({ name: "InfiniBot", initials: "IN", sessionKey: null });
    expect(a[2].avatarUrl).toBeNull();
    expect(toOrbAgents(Array.from({ length: 20 }, (_, i) => ({ agentId: `a${i}` })), 8)).toHaveLength(8);
    expect(toOrbAgents(null)).toEqual([]);
  });
  it("initials", () => {
    expect(initialsOf("acme-ceo")).toBe("AC");
    expect(initialsOf("Jarvis")).toBe("JA");
    expect(initialsOf("  ")).toBe("?");
  });
  it("quick actions fall back to defaults and drop unknown kinds", () => {
    expect(toQuickActions(["project", "nope", "note"])).toEqual(["project", "note"]);
    expect(toQuickActions([])).toEqual(["note", "task", "idea", "project", "log"]);
  });
  it("parses the shell hash", () => {
    expect(parseOrbHash("#token=abc&host=orb-shell")).toEqual({ token: "abc", password: null, host: "orb-shell", mode: null });
    expect(parseOrbHash("#token=&password=p%26w%3Dx&host=orb-shell").password).toBe("p&w=x");
    expect(parseOrbHash("")).toEqual({ token: null, password: null, host: null, mode: null });
  });
  it("builds the lasso attachment + message", () => {
    const clip = { dataUrl: "data:image/png;base64,QUJD", width: 320, height: 200, source: "window: Invoice.pdf", privateHidden: 1, capturedAt: 5 };
    expect(clipAttachment(clip)).toEqual({ type: "image", mimeType: "image/png", content: "QUJD", fileName: "screen-selection-5.png" });
    expect(clipAttachment({ ...clip, dataUrl: "http://x/y.png" })).toBeNull();
    const msg = lassoMessage("", clip);
    expect(msg).toContain("Take a look");
    expect(msg).toContain("window: Invoice.pdf");
    expect(msg).toContain("1 private window(s) were blacked out");
    expect(lassoMessage("What is this error?", { ...clip, source: "lasso", privateHidden: 0 })).toMatch(/^What is this error\?\n\n\[Screen selection: image 1 is the selection \(320×200px\)/);
  });
  it("call status text", () => {
    expect(callStatusText("connecting", null, null)).toBe("Connecting…");
    expect(callStatusText("active", "speaking", null)).toBe("Speaking");
    expect(callStatusText("active", "listening", null)).toBe("Listening");
    expect(callStatusText("failed", null, "mic denied")).toBe("Call failed — mic denied");
  });

  it("orbCredentials: URL fragment wins, else the Control UI's saved settings", () => {
    expect(orbCredentials({ token: "t", password: null }, '{"password":"saved"}')).toEqual({ token: "t", password: undefined });
    expect(orbCredentials({ token: null, password: null }, '{"token":"","password":" pw "}')).toEqual({ token: undefined, password: "pw" });
    expect(orbCredentials({ token: null, password: null }, "not json")).toEqual({});
    expect(orbCredentials({ token: null, password: null }, null)).toEqual({ token: undefined, password: undefined });
  });
});

describe("toChatLines", () => {
  it("keeps user/assistant text parts, drops tool rows and empties, keeps the tail", () => {
    const lines = toChatLines(
      [
        { role: "user", content: [{ type: "text", text: "hi" }] },
        { role: "toolResult", content: "x" },
        { role: "assistant", content: [{ type: "thinking", thinking: "…" }, { type: "text", text: "hello [[reply_to_current]]" }] },
        { role: "assistant", content: [] },
        { role: "user", content: "plain string" },
      ],
      2,
    );
    expect(lines).toEqual([
      { role: "assistant", text: "hello" },
      { role: "user", text: "plain string" },
    ]);
  });
  it("tolerates junk", () => {
    expect(toChatLines(null)).toEqual([]);
  });

  it("joins pinned rows with the catalog (photo, role) and agents.list (brain) — the live gateway puts avatars only on the catalog", () => {
    const contacts = [
      { agentId: "kinglyvault-manager", name: "KV MANAGER", sessionKey: "agent:kinglyvault-manager:contact", available: true, working: false },
      { agentId: "cmo", name: "CMO", working: true },
      { agentId: "main", name: "INFINI" },
      { agentId: "gone", name: "Gone", available: false, unread: 3 },
    ];
    const catalog = [
      { id: "kinglyvault-manager", name: "KV", category: "custom", avatarUrl: "data:image/png;base64,AAAA", description: "Runs KinglyVault" },
      { id: "cmo", name: "CMO", category: "executive" },
      { id: "main", category: "executive", avatarUrl: "data:image/png;base64,BBBB" },
    ];
    const agents = [{ id: "kinglyvault-manager", model: "grok-cli/default" }, { id: "cmo", model: "anthropic/claude-sonnet" }];
    const out = toOrbAgents(contacts, { catalog, agents });
    expect(out.map((a) => a.id)).toEqual(["kinglyvault-manager", "cmo", "main", "gone"]);
    expect(out[0]).toMatchObject({ avatarUrl: "data:image/png;base64,AAAA", role: "Your agent", model: "grok-cli/default", status: "ready", hint: "Runs KinglyVault", name: "KV MANAGER" });
    expect(out[1]).toMatchObject({ avatarUrl: null, initials: "CM", role: "Executive", status: "working" });
    expect(out[2]).toMatchObject({ infini: true, role: "Main agent" });
    expect(out[3]).toMatchObject({ status: "offline", unread: 3, role: "Agent" });
    // all pinned agents by default (sidebar shows them all), not 8
    expect(toOrbAgents(Array.from({ length: 11 }, (_, i) => ({ agentId: `a${i}` })))).toHaveLength(11);
  });
  it("only loads safe avatar URLs", () => {
    expect(safeAvatarUrl("data:image/jpeg;base64,xx")).toBe("data:image/jpeg;base64,xx");
    expect(safeAvatarUrl("/avatars/a.png")).toBe("/avatars/a.png");
    expect(safeAvatarUrl("https://x/y.png")).toBe("https://x/y.png");
    expect(safeAvatarUrl("//evil/x.png")).toBeNull();
    expect(safeAvatarUrl("file:///home/x.png")).toBeNull();
    expect(safeAvatarUrl("data:text/html;base64,xx")).toBeNull();
  });
  it("labels brains and statuses", () => {
    expect(modelLabel("grok-cli/default")).toBe("Grok CLI");
    expect(modelLabel("claude-cli/opus")).toBe("Claude CLI · opus");
    expect(modelLabel("openrouter/x-ai/grok-4")).toBe("x-ai/grok-4");
    expect(modelLabel(null)).toBe("Default brain");
    expect(statusLabel("working")).toBe("Working");
    expect(statusLabel("offline")).toBe("Unavailable");
  });
  it("sends the crop AND the marked full screen", () => {
    const clip = {
      dataUrl: "data:image/png;base64,QUJD", width: 100, height: 50, capturedAt: 7,
      full: { dataUrl: "data:image/jpeg;base64,RlVMTA==", width: 1600, height: 900, region: { x: 10, y: 20, width: 100, height: 50 } },
    };
    const atts = clipAttachments(clip);
    expect(atts.map((a) => a.fileName)).toEqual(["screen-selection-7.png", "screen-full-marked-7.jpg"]);
    expect(atts[1].mimeType).toBe("image/jpeg");
    const msg = lassoMessage("", clip, { voice: true });
    expect(msg).toContain("voice call");
    expect(msg).toContain("Image 2: the whole screen (1600×900px) with the selection outlined at x=10, y=20, 100×50px");
    expect(clipAttachments({ ...clip, full: null })).toHaveLength(1);
  });
  it("shares the default voice agent key with hand control (Infini fallback)", () => {
    const mem = new Map<string, string>();
    const st = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    expect(readVoiceAgentId(st)).toBe("main");
    writeVoiceAgentId("cmo", st);
    expect(mem.get("infinibot.voice.defaultAgent.v1")).toBe("cmo");
    expect(readVoiceAgentId(st)).toBe("cmo");
    expect(voiceSessionKey("cmo")).toBe("agent:cmo:main");
    writeVoiceAgentId("main", st); // back to Infini = key cleared (hand control's rule)
    expect(readVoiceAgentId(st)).toBe("main");
    expect(readLassoAutoListen(st)).toBe(false);
    writeLassoAutoListen(true, st);
    expect(readLassoAutoListen(st)).toBe(true);
  });
});

import { meterLevel, micWarning, voiceStageText, type OrbMicHealth } from "./orb-model.js";

describe("orb voice read-out", () => {
  const ok = (o: Partial<OrbMicHealth> = {}): OrbMicHealth => ({ ctxState: "running", frames: 200, lastFrameAt: 10_000, lastSoundAt: 9_900, trackLive: true, trackMuted: false, label: "USB mic", openedAt: 0, ...o });
  const at = { now: 10_000, muted: false, deviceCount: 1, stage: "listening" as const };

  it("healthy mic → no warning", () => {
    expect(micWarning(ok(), at)).toBeNull();
  });
  it("no input device at all", () => {
    expect(micWarning(null, { ...at, deviceCount: 0 })?.kind).toBe("no-device");
  });
  it("suspended audio engine (the Linux orb bug) is blocking", () => {
    const w = micWarning(ok({ ctxState: "suspended", frames: 0, lastFrameAt: 0 }), at);
    expect(w?.kind).toBe("suspended");
    expect(w?.blocking).toBe(true);
  });
  it("running engine but no frames → no-frames", () => {
    expect(micWarning(ok({ frames: 0, lastFrameAt: 0 }), at)?.kind).toBe("no-frames");
  });
  it("frames stopped arriving → no-frames", () => {
    expect(micWarning(ok({ lastFrameAt: 2_000 }), at)?.kind).toBe("no-frames");
  });
  it("not before the grace period", () => {
    expect(micWarning(ok({ frames: 0, lastFrameAt: 0, openedAt: 9_000 }), at)).toBeNull();
  });
  it("silent mic is a hint only while listening", () => {
    const h = ok({ lastSoundAt: 500 });
    expect(micWarning(h, at)?.kind).toBe("silent");
    expect(micWarning(h, at)?.blocking).toBe(false);
    expect(micWarning(h, { ...at, stage: "speaking" })).toBeNull();
  });
  it("muted call → no warnings", () => {
    expect(micWarning(ok({ frames: 0 }), { ...at, muted: true })).toBeNull();
  });
  it("track ended", () => {
    expect(micWarning(ok({ trackLive: false }), at)?.kind).toBe("track-ended");
  });
  it("stage headlines", () => {
    expect(voiceStageText("hearing", "INFINI", null)).toBe("Hearing you…");
    expect(voiceStageText("thinking", "INFINI", null)).toBe("INFINI is thinking…");
    expect(voiceStageText("error", "INFINI", "mic blocked")).toBe("Error — mic blocked");
  });
  it("meter is 0..1 and not saturated by quiet input (old bug: 0..100 clamped to 1)", () => {
    expect(meterLevel(0)).toBe(0);
    expect(meterLevel(4)).toBeLessThan(0.3);
    expect(meterLevel(100)).toBe(1);
  });
});
