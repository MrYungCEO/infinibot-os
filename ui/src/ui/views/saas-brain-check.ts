/**
 * Cloud setup's "Does your AI answer?" panel (gateway: saas.onboarding.checkBrain,
 * src/saas/brain-check.ts). One real message goes through the model the
 * workspace will chat with, on the chat path, tools included. Setup can't
 * continue past the AI brain step, start chatting or finish until it answers.
 * A failure is shown in plain words with ONE fix button (never the raw CLI error).
 *
 * Why: a connect test with tools off can pass while the first real message, which
 * uses tools, still fails.
 */
import { html, nothing, type TemplateResult } from "lit";

export type BrainCheckFix =
  | { action: "connect"; label: string; provider?: string }
  | { action: "sign_in"; label: string; provider: string }
  | { action: "retry"; label: string };

export type BrainCheckResult =
  | { ok: true; model: string; reply: string; ms: number; at: string; attempts: number }
  | {
      ok: false;
      model: string | null;
      code: string;
      title: string;
      message: string;
      fix: BrainCheckFix;
      detail?: string;
      ms: number;
      attempts: number;
    };

export type BrainCheckState = {
  phase: "idle" | "running" | "passed" | "failed";
  result: BrainCheckResult | null;
  /** What was connected when the check ran: a change re-runs it. */
  sig: string;
  /** The gateway has no checkBrain (older member image): don't block on it. */
  unsupported?: boolean;
};

type Client = { request<T>(method: string, params?: unknown): Promise<T> };

export function newBrainCheckState(): BrainCheckState {
  return { phase: "idle", result: null, sig: "" };
}

/** Setup may go on: the AI answered (or this gateway can't check, as before). */
export function brainCheckPassed(st: BrainCheckState): boolean {
  return st.phase === "passed" || st.unsupported === true;
}

/** Forget a result once the connected AI changed (new key, other login). */
export function syncBrainCheck(st: BrainCheckState, sig: string): void {
  if (st.sig === sig) return;
  st.sig = sig;
  if (st.phase !== "running") {
    st.phase = "idle";
    st.result = null;
  }
}

const UNKNOWN_METHOD = /unknown method|method not found|not supported|INVALID_REQUEST.*checkBrain/i;

export async function runBrainCheckUi(
  client: Client,
  st: BrainCheckState,
  requestUpdate: () => void,
): Promise<BrainCheckResult | null> {
  if (st.phase === "running") return st.result;
  st.phase = "running";
  st.result = null;
  requestUpdate();
  const sig = st.sig;
  let result: BrainCheckResult | null = null;
  try {
    result = await client.request<BrainCheckResult>("saas.onboarding.checkBrain", {});
  } catch (err) {
    const msg = String((err as Error)?.message ?? err);
    if (UNKNOWN_METHOD.test(msg)) {
      st.unsupported = true;
      st.phase = "idle";
      requestUpdate();
      return null;
    }
    result = {
      ok: false,
      model: null,
      code: "check_failed",
      title: "We couldn't reach your workspace",
      message: "The test message couldn't be sent. Check your connection and try again.",
      fix: { action: "retry", label: "Test again" },
      detail: msg.slice(0, 300),
      ms: 0,
      attempts: 0,
    };
  }
  // The member changed their AI while it ran: that answer is about the old one.
  if (st.sig !== sig) {
    st.phase = "idle";
    requestUpdate();
    return null;
  }
  st.result = result;
  st.phase = result?.ok ? "passed" : "failed";
  requestUpdate();
  return result;
}

/** A finish refused by the gateway (code brain_unverified) carries the same result. */
export function applyFinishRefusal(st: BrainCheckState, res: unknown): boolean {
  const r = res as { code?: string; brainCheck?: BrainCheckResult } | null;
  if (r?.code !== "brain_unverified" || !r.brainCheck) return false;
  st.result = r.brainCheck;
  st.phase = r.brainCheck.ok ? "passed" : "failed";
  return true;
}

function modelLabel(model: string | null | undefined): string {
  if (!model) return "your AI";
  const [provider, ...rest] = model.split("/");
  const name = rest.join("/");
  const P: Record<string, string> = {
    "claude-cli": "Claude",
    "codex-cli": "ChatGPT",
    "gemini-cli": "Gemini",
    "grok-cli": "Grok",
    "opencode-cli": "OpenCode",
  };
  const who = P[provider] ?? provider;
  return name && name !== "default" ? `${who} (${name})` : who;
}

export function renderBrainCheck(
  st: BrainCheckState,
  actions: { onRetry: () => void; onFix: (fix: BrainCheckFix) => void },
): TemplateResult | typeof nothing {
  if (st.unsupported) return nothing;
  const r = st.result;
  if (st.phase === "running") {
    return html`<div class="sob-check is-running" role="status" aria-live="polite" data-testid="so-brain-check" data-phase="running">
      <span class="sob-spinner"></span>
      <div><strong>Testing your AI…</strong><span>Sending one real message, the same way your chats will. This takes a few seconds.</span></div>
    </div>`;
  }
  if (st.phase === "passed" && r?.ok) {
    return html`<div class="sob-check is-ok" role="status" data-testid="so-brain-check" data-phase="passed">
      <span class="sob-check__mark" aria-hidden="true">✓</span>
      <div><strong>Your AI works</strong><span>${modelLabel(r.model)} answered our test message${r.reply ? html`: <q>${r.reply.slice(0, 60)}</q>` : nothing}.</span></div>
    </div>`;
  }
  if (st.phase === "failed" && r && !r.ok) {
    return html`<div class="sob-check is-bad" role="alert" data-testid="so-brain-check" data-phase="failed" data-code=${r.code}>
      <span class="sob-check__mark" aria-hidden="true">!</span>
      <div>
        <strong>${r.title}</strong>
        <span>${r.message}</span>
        <div class="sob-check__actions">
          <button type="button" class="sob-btn sob-btn--primary" data-testid="so-brain-fix" @click=${() => actions.onFix(r.fix)}>${r.fix.label}</button>
          ${r.fix.action !== "retry"
            ? html`<button type="button" class="sob-btn sob-btn--ghost" data-testid="so-brain-retry" @click=${actions.onRetry}>Test again</button>`
            : nothing}
        </div>
      </div>
    </div>`;
  }
  return nothing;
}

export const brainCheckStyles = `
.sob-check{display:flex;gap:12px;align-items:flex-start;margin-top:16px;padding:14px 16px;border-radius:14px;
  border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);font-size:14px;line-height:1.45}
.sob-check strong{display:block;font-weight:600;margin-bottom:2px}
.sob-check span{color:var(--sob-muted,rgba(255,255,255,.72))}
.sob-check__mark{flex:none;width:26px;height:26px;border-radius:50%;display:grid;place-items:center;font-weight:700;font-size:14px}
.sob-check.is-ok{border-color:rgba(74,222,128,.35);background:rgba(74,222,128,.07)}
.sob-check.is-ok .sob-check__mark{background:rgba(74,222,128,.18);color:#4ade80}
.sob-check.is-bad{border-color:rgba(248,113,113,.4);background:rgba(248,113,113,.07)}
.sob-check.is-bad .sob-check__mark{background:rgba(248,113,113,.2);color:#f87171}
.sob-check__actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.sob-check q{color:inherit}
`;
