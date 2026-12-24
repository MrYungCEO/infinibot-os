/**
 * Cloud setup's "Does your AI answer?" gate (saas-brain-check.ts): Continue /
 * Start chatting / Finish wait for a real answer; a failure shows plain words
 * and one fix; an older gateway without the check never blocks setup.
 */
import { describe, expect, it, vi } from "vitest";
import {
  applyFinishRefusal,
  brainCheckPassed,
  newBrainCheckState,
  renderBrainCheck,
  runBrainCheckUi,
  syncBrainCheck,
  type BrainCheckResult,
} from "./saas-brain-check";

const pass: BrainCheckResult = { ok: true, model: "claude-cli/default", reply: "READY", ms: 900, at: "2026-12-21T00:00:00Z", attempts: 1 };
const fail: BrainCheckResult = {
  ok: false,
  model: "claude-cli/default",
  code: "subscription_signed_out",
  title: "Claude Code is signed out",
  message: "Claude Code on your workspace isn't signed in, so it can't answer.",
  fix: { action: "sign_in", label: "Sign in to Claude Code", provider: "claude-cli" },
  detail: '{"type":"user","content":"Connection closed"}',
  ms: 1200,
  attempts: 1,
};
const client = (r: unknown) => ({ request: vi.fn(async () => (r instanceof Error ? Promise.reject(r) : r)) }) as never;
/** Flatten a lit TemplateResult (no DOM here): markup text + the event handlers bound in it. */
function flat(v: unknown, fns: Array<() => void> = []): { text: string; fns: Array<() => void> } {
  if (v && typeof v === "object" && "strings" in (v as object)) {
    const t = v as { strings: readonly string[]; values: unknown[] };
    let out = "";
    t.strings.forEach((str, i) => {
      out += str;
      if (i < t.values.length) out += flat(t.values[i], fns).text;
    });
    return { text: out, fns };
  }
  if (typeof v === "function") {
    fns.push(v as () => void);
    return { text: "", fns };
  }
  if (Array.isArray(v)) return { text: v.map((x) => flat(x, fns).text).join(""), fns };
  return { text: typeof v === "string" || typeof v === "number" ? String(v) : "", fns };
}
const text = (st: ReturnType<typeof newBrainCheckState>, onFix = vi.fn()) => {
  const r = flat(renderBrainCheck(st, { onRetry: vi.fn(), onFix }));
  return { textContent: r.text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "), html: r.text, fns: r.fns };
};

describe("saas brain check gate", () => {
  it("blocks until the AI answers, then passes", async () => {
    const st = newBrainCheckState();
    expect(brainCheckPassed(st)).toBe(false);
    const c = client(pass);
    await runBrainCheckUi(c, st, () => {});
    expect((c as { request: ReturnType<typeof vi.fn> }).request).toHaveBeenCalledWith("saas.onboarding.checkBrain", {});
    expect(brainCheckPassed(st)).toBe(true);
    expect(text(st).textContent).toMatch(/Your AI works/);
  });

  it("a failure shows the title, plain message and ONE fix button; never the raw error", async () => {
    const st = newBrainCheckState();
    await runBrainCheckUi(client(fail), st, () => {});
    expect(brainCheckPassed(st)).toBe(false);
    const onFix = vi.fn();
    const el = text(st, onFix);
    expect(el.textContent).toMatch(/Claude Code is signed out/);
    expect(el.textContent).not.toMatch(/Connection closed|"type"/);
    expect(el.html).toMatch(/data-testid="so-brain-fix"[^>]*>Sign in to Claude Code</);
    expect((el.html.match(/so-brain-fix/g) ?? []).length).toBe(1);
    el.fns[0]!();
    expect(onFix).toHaveBeenCalledWith(fail.fix);
  });

  it("connecting another AI forgets the old result (the check runs again)", async () => {
    const st = newBrainCheckState();
    syncBrainCheck(st, "a");
    await runBrainCheckUi(client(fail), st, () => {});
    syncBrainCheck(st, "a");
    expect(st.phase).toBe("failed");
    syncBrainCheck(st, "b");
    expect(st.phase).toBe("idle");
  });

  it("an older member image without the RPC never blocks setup", async () => {
    const st = newBrainCheckState();
    await runBrainCheckUi(client(new Error("unknown method: saas.onboarding.checkBrain")), st, () => {});
    expect(st.unsupported).toBe(true);
    expect(brainCheckPassed(st)).toBe(true);
  });

  it("a network error is a failure with 'Test again', not a pass", async () => {
    const st = newBrainCheckState();
    await runBrainCheckUi(client(new Error("socket closed")), st, () => {});
    expect(st.phase).toBe("failed");
    expect(st.result && !st.result.ok && st.result.fix.action).toBe("retry");
  });

  it("finish refused by the gateway (brain_unverified) lands in the same panel", () => {
    const st = newBrainCheckState();
    expect(applyFinishRefusal(st, { ok: false, error: "x" })).toBe(false);
    expect(applyFinishRefusal(st, { ok: false, code: "brain_unverified", brainCheck: fail })).toBe(true);
    expect(st.phase).toBe("failed");
  });
});
