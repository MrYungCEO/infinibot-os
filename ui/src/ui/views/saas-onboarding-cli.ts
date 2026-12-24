/**
 * Cloud workspace setup › AI brain: "Use your AI subscription".
 *
 * The same CLI brains as a local install (Claude Code, Codex, Gemini, OpenCode,
 * Grok Build; labels from the gateway's cliRouting.status), run on the member's
 * OWN private cloud Machine with the member's OWN credentials:
 *
 *   Claude Code  Claude sign-in + pasted code (or a setup-token)  cliRouting.login
 *   Codex        ChatGPT device-code sign-in (or an OpenAI key)    cliRouting.login
 *   Gemini       Google sign-in + pasted code (or a Gemini key)    cliRouting.login
 *   OpenCode     an OpenRouter / Anthropic / OpenAI key           coders.setKey
 *   Grok Build   x.ai device-code sign-in (or an xAI key)          cliRouting.login
 *
 * Key-less sign-ins open the provider's page in a tab opened during the click
 * (popup blockers allow it) and stay on this page: code, Open sign-in + a
 * copyable link when blocked, the pasted code, Cancel / Try again.
 *
 * then cliRouting.connect runs one real test turn and switches routing on.
 * Credentials are write-only (never echoed back) and sealed per workspace on
 * the gateway (src/agents/coder-install/key-seal.ts).
 *
 * Where the workspace has no private Machine (serverless plans) or its gateway
 * predates cliRouting, the section explains how to get it (hosted plan, or
 * InfiniBot Desktop on your own computer) instead of showing dead buttons.
 */
import { html, nothing, type TemplateResult } from "lit";

import {
  CliRoutingModel,
  cliErrText,
  cliInstallPhase,
  closePreopened,
  copyText,
  preopenSignInWindow,
  type CliRoutingBackendView,
} from "../controllers/cli-routing";
import type { GatewayBrowserClient } from "../gateway";
import { icon } from "../icons";

/** Display order (cloud-first: the hosted model grid sits above all of these). */
export const CLOUD_CLI_ORDER = ["claude-cli", "codex-cli", "gemini-cli", "opencode-cli", "grok-cli"] as const;

export const DESKTOP_DOWNLOAD_URL = "https://infinibotos.com/download";

type Recipe = {
  coderId: string;
  /** What the member needs, plainly. Never claims "free". */
  needs: string;
  /** device = the provider's own sign-in (device code / pasted code); secret = paste a token or key. */
  kind: "device" | "secret";
  /** device: the link that switches to pasting a key instead. */
  altLabel?: string;
  secretLabel: string;
  placeholder: string;
  how: TemplateResult;
  /** Env var the pasted value is stored as (by its prefix for OpenCode). */
  envVar: (value: string) => string | null;
  /** Model to pin for that credential, when the CLI's own default won't work with it. */
  model?: (envVar: string) => string | undefined;
};

/** Ollama Cloud keys: 32 hex chars, a dot, then a token. */
const OLLAMA_KEY = /^[0-9a-f]{32}\.[A-Za-z0-9_-]{8,}$/i;
/** OpenCode's built-in pick for an Ollama Cloud key has been retired; pin a current one. */
export const OPENCODE_OLLAMA_MODEL = "ollama-cloud/gpt-oss:120b";

export const CLOUD_CLI_RECIPES: Record<string, Recipe> = {
  "claude-cli": {
    coderId: "claude-code",
    needs: "Claude Pro or Max subscription",
    kind: "device",
    altLabel: "Paste a Claude Code token instead",
    secretLabel: "Claude Code token",
    placeholder: "sk-ant-oat01-…",
    how: html`Sign in with your Claude account in the tab that opens, then paste the code Claude shows.
      Or run <code>claude setup-token</code> on your own computer and paste the token it prints.`,
    envVar: (v) => (/^sk-ant-oat/i.test(v) ? "CLAUDE_CODE_OAUTH_TOKEN" : null),
  },
  "codex-cli": {
    coderId: "codex",
    needs: "ChatGPT Plus, Pro or Business plan",
    kind: "device",
    altLabel: "Use an OpenAI API key instead",
    secretLabel: "OpenAI API key",
    placeholder: "sk-…",
    how: html`Sign in with ChatGPT using a one-time code. Your sign-in stays on your private cloud
      machine.`,
    envVar: (v) => (/^sk-/i.test(v) ? "CODEX_API_KEY" : null),
  },
  "gemini-cli": {
    coderId: "gemini",
    needs: "Gemini plan or Gemini API key (billed by Google)",
    kind: "device",
    altLabel: "Use a Gemini API key instead",
    secretLabel: "Gemini API key",
    placeholder: "AIza…",
    how: html`Sign in with Google in the tab that opens, then paste the code Google shows. Or use a key from
      <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">Google AI Studio</a>
      (Google bills its use to your Google account).`,
    envVar: (v) => (/^AIza/.test(v) ? "GEMINI_API_KEY" : null),
  },
  "opencode-cli": {
    coderId: "opencode",
    needs: "OpenRouter, Anthropic, OpenAI or Ollama Cloud key",
    kind: "secret",
    secretLabel: "Provider API key",
    placeholder: "sk-or-… / sk-ant-… / sk-… / Ollama key",
    how: html`OpenCode runs on the provider key you paste: OpenRouter (<code>sk-or-</code>),
      Anthropic (<code>sk-ant-</code>), OpenAI (<code>sk-</code>) or Ollama Cloud.`,
    envVar: (v) =>
      /^sk-or-/i.test(v)
        ? "OPENROUTER_API_KEY"
        : /^sk-ant-/i.test(v)
          ? "ANTHROPIC_API_KEY"
          : /^sk-/i.test(v)
            ? "OPENAI_API_KEY"
            : OLLAMA_KEY.test(v)
              ? "OLLAMA_API_KEY"
              : null,
    model: (envVar) => (envVar === "OLLAMA_API_KEY" ? OPENCODE_OLLAMA_MODEL : undefined),
  },
  "grok-cli": {
    coderId: "grok-build",
    needs: "Grok (x.ai) account, or an xAI API key",
    kind: "device",
    altLabel: "Use an xAI API key instead",
    secretLabel: "xAI API key",
    placeholder: "xai-…",
    how: html`Sign in with your Grok account using a one-time code. Your sign-in stays on your private
      cloud machine. Or use a key from the
      <a href="https://console.x.ai" target="_blank" rel="noopener noreferrer">xAI console</a>.`,
    envVar: (v) => (/^xai-/i.test(v) ? "XAI_API_KEY" : null),
  },
};

const MARKS: Record<string, string> = {
  "claude-cli": "Cl",
  "codex-cli": "Cx",
  "gemini-cli": "Ge",
  "opencode-cli": "Oc",
  "grok-cli": "Gk",
};

export type CloudCliState = {
  model: CliRoutingModel;
  loaded: boolean;
  selected: string | null;
  draft: string;
  /** Sign-in tiles: paste a key / token instead of the sign-in. */
  useKey: boolean;
  /** The code a sign-in page shows (Claude, Google), pasted back here. */
  pasted: string;
  busy: "install" | "save" | "signin" | "test" | null;
  msg: { ok: boolean; text: string } | null;
  /** Provider id that passed its connect test in this workspace. */
  connected: string | null;
};

let cs: CloudCliState | null = null;
let rerender: () => void = () => undefined;
let clientRef: GatewayBrowserClient | null = null;

/** A Lit-free host for the shared controller (the quickstart is a plain render function). */
function makeModel(): CliRoutingModel {
  const host = {
    addController: () => undefined,
    removeController: () => undefined,
    requestUpdate: () => rerender(),
    updateComplete: Promise.resolve(true),
  };
  const model = new CliRoutingModel(host as never, () => clientRef, {
    onSignedIn: (id) => {
      if (cs?.selected === id) void runConnect(id);
    },
  });
  model.hostConnected();
  return model;
}

/** Status reads before the block settles on "unavailable" (a Machine still booting, a dropped socket). */
const STATUS_TRIES = 8;
let loadSeq = 0;
let loadingFor: GatewayBrowserClient | null = null;

/**
 * Read cliRouting.status, retrying a failed read (the socket of a Machine that
 * just woke or is still booting). Only a gateway that truly lacks cliRouting
 * (model.missing) or answered "not available" ends as unavailable; a read that
 * merely failed keeps the "Checking" state and tries again.
 */
async function loadStatus(client: GatewayBrowserClient): Promise<void> {
  const seq = ++loadSeq;
  loadingFor = client;
  for (let i = 0; i < STATUS_TRIES; i++) {
    if (!cs || seq !== loadSeq) return;
    const st = await cs.model.load(true);
    if (!cs || seq !== loadSeq) return;
    if (st || cs.model.missing) {
      cs.loaded = true;
      if (st?.available && st.enabled && st.active) cs.connected = st.active;
      rerender();
      return;
    }
    await new Promise((r) => setTimeout(r, Math.min(1500 * (i + 1), 6000)));
  }
  if (cs && seq === loadSeq) {
    cs.loaded = true;
    rerender();
  }
}

export function cloudCliState(client: GatewayBrowserClient, requestUpdate: () => void): CloudCliState {
  const changed = clientRef !== null && clientRef !== client;
  clientRef = client;
  rerender = requestUpdate;
  if (!cs) {
    cs = {
      model: makeModel(),
      loaded: false,
      selected: null,
      draft: "",
      useKey: false,
      pasted: "",
      busy: null,
      msg: null,
      connected: null,
    };
    void loadStatus(client);
  } else if (changed && loadingFor !== client && (!cs.model.status || !cs.loaded)) {
    // The socket was replaced (the Machine slept and woke): read again on the new one.
    void loadStatus(client);
  }
  return cs;
}

/** Leaving the quickstart: stop polls / sign-in sessions. */
export function resetCloudCli(): void {
  cs?.model.hostDisconnected();
  cs = null;
  loadSeq++;
  loadingFor = null;
}

/** A CLI brain is connected in this workspace (unblocks Continue / Finish). */
export function cloudCliConnected(): boolean {
  return Boolean(cs?.connected);
}

function usable(): boolean {
  const st = cs?.model.status;
  return Boolean(cs && !cs.model.missing && st?.available);
}

function backends(): CliRoutingBackendView[] {
  const st = cs?.model.status;
  if (!st) return [];
  return CLOUD_CLI_ORDER.map((id) => st.backends.find((b) => b.id === id)).filter(Boolean) as CliRoutingBackendView[];
}

function select(id: string): void {
  // Installing, saving or testing: wait for it. A pending sign-in is dropped.
  if (!cs || (cs.busy && cs.busy !== "signin")) return;
  for (const other of Object.keys(cs.model.logins)) if (other !== id) void cs.model.cancelLogin(other);
  cs.busy = null;
  cs.selected = cs.selected === id ? null : id;
  cs.draft = "";
  cs.useKey = false;
  cs.msg = null;
  rerender();
}

async function ensureInstalled(b: CliRoutingBackendView): Promise<boolean> {
  if (!cs) return false;
  if (b.installed) return true;
  cs.busy = "install";
  rerender();
  const ok = await cs.model.install(b);
  if (!ok && cs) {
    const job = cs.model.installs[b.id];
    cs.msg = { ok: false, text: job?.error ?? `${b.label} couldn't be installed on your cloud machine. Try again.` };
  }
  return ok;
}

async function runConnect(id: string, model?: string): Promise<void> {
  if (!cs) return;
  const b = cs.model.backend(id);
  cs.busy = "test";
  cs.msg = null;
  rerender();
  // A model rides along with the test (one config write: a hosted gateway restarts on writes).
  const res = await cs.model.connect(id, model ? { model } : {});
  if (!cs) return;
  cs.busy = null;
  if (res.ok) {
    cs.connected = id;
    const secs = typeof res.ms === "number" ? ` in ${(res.ms / 1000).toFixed(1)} s` : "";
    cs.msg = {
      ok: true,
      text: `Connected. ${b?.label ?? "It"} answered${secs}. Your assistant now thinks with it on your private cloud machine.`,
    };
  } else {
    cs.msg = { ok: false, text: res.message || "The test turn failed. Check the credential and try again." };
  }
  rerender();
}

async function saveSecret(b: CliRoutingBackendView): Promise<void> {
  if (!cs || !clientRef) return;
  const recipe = CLOUD_CLI_RECIPES[b.id];
  const value = cs.draft.trim();
  const envVar = recipe?.envVar(value);
  if (!recipe || !envVar) {
    cs.msg = { ok: false, text: `That doesn't look like ${withArticle(recipe?.secretLabel ?? "key")}. Check it and paste again.` };
    rerender();
    return;
  }
  if (!(await ensureInstalled(b))) {
    if (cs) cs.busy = null;
    rerender();
    return;
  }
  cs.busy = "save";
  rerender();
  try {
    await clientRef.request("coders.setKey", { id: recipe.coderId, envVar, key: value });
    cs.draft = "";
  } catch (err) {
    cs.busy = null;
    cs.msg = { ok: false, text: cliErrText(err) };
    rerender();
    return;
  }
  await cs.model.load(true);
  await runConnect(b.id, recipe.model?.(envVar));
}

/** Call straight from the click: the sign-in tab is opened before any await. */
async function startDeviceSignIn(b: CliRoutingBackendView): Promise<void> {
  if (!cs) return;
  cs.msg = null;
  cs.pasted = "";
  const preopened = preopenSignInWindow(b.account);
  if (!(await ensureInstalled(b))) {
    closePreopened(preopened);
    if (cs) cs.busy = null;
    rerender();
    return;
  }
  cs.busy = "signin";
  rerender();
  try {
    const fresh = cs.model.backend(b.id) ?? b;
    await cs.model.login(fresh, { preopened });
  } catch (err) {
    cs.msg = { ok: false, text: cliErrText(err) };
  }
  // The code is on screen now; the model polls the session and connects on success.
  if (cs.busy === "signin") cs.busy = null;
  rerender();
}

function withArticle(name: string): string {
  return `${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}`;
}

function renderTile(b: CliRoutingBackendView, i: number): TemplateResult {
  const st = cs!;
  const recipe = CLOUD_CLI_RECIPES[b.id]!;
  const on = st.connected === b.id;
  const sel = st.selected === b.id;
  return html`<button
    type="button"
    role="radio"
    aria-checked=${sel}
    aria-label=${`${b.label}, ${on ? "connected" : recipe.needs}`}
    title=${`${b.label}: ${recipe.needs}`}
    data-testid=${`so-cli-${b.id}`}
    class="sob-prov ${sel ? "is-selected" : ""} ${on ? "is-linked" : ""}"
    @click=${() => select(b.id)}
  >
    <span class="sob-prov__mark" aria-hidden="true"
      ><span class="sob-prov__z">${String(i + 1).padStart(2, "0")}</span>${MARKS[b.id] ?? "--"}</span
    >
    <span class="sob-prov__text">
      <span class="sob-prov__name">${b.label}</span>
      <span class="sob-prov__status">${on ? "Connected · your brain" : recipe.needs}</span>
    </span>
    <span class="sob-led ${on ? "is-on" : ""}"></span>
  </button>`;
}

function renderDevice(b: CliRoutingBackendView): TemplateResult {
  const st = cs!;
  const login = st.model.logins[b.id];
  const s = login?.session;
  if (!login) {
    return html`<button
      type="button"
      class="sob-btn sob-btn--primary"
      data-testid="so-cli-signin"
      ?disabled=${Boolean(st.busy)}
      @click=${() => void startDeviceSignIn(b)}
    >
      ${st.busy === "install"
        ? html`<span class="sob-spinner"></span>${cliInstallPhase(st.model.installs[b.id] ?? { phase: "queued", running: true })}`
        : st.busy === "signin"
          ? html`<span class="sob-spinner"></span>Starting sign-in…`
          : html`${icon("externalLink")}${b.signInLabel}`}
    </button>`;
  }
  if (s?.status === "failed" || s?.status === "expired") {
    return html`<div class="sob-alert" role="alert">${icon("alertCircle")}<span
        >${s.error ?? "The sign-in didn't finish."}
        <button type="button" class="sob-link" @click=${() => void startDeviceSignIn(b)}>Try again</button></span
      ></div>`;
  }
  const cancel = html`<button
    type="button"
    class="sob-link"
    data-testid="so-cli-cancel"
    @click=${() => {
      void st.model.cancelLogin(b.id);
      st.busy = null;
      rerender();
    }}
  >Cancel</button>`;
  return html`<div class="sob-cli__device" data-testid="so-cli-device" aria-live="polite">
    <span class="sob-label" data-testid="so-cli-waiting">Waiting for ${b.account} sign-in…</span>
    ${s?.userCode
      ? html`<span class="sob-label">Your one-time code</span>
          <span class="sob-cli__code" data-testid="so-cli-code">${s.userCode}</span>`
      : !s?.url
        ? html`<span class="sob-hint"><span class="sob-spinner"></span> Getting the ${b.account} sign-in page…</span>`
        : nothing}
    ${s?.url
      ? html`${login.opened
            ? html`<span class="sob-hint">
                The ${new URL(s.url).host} page opened in a new tab.
                ${s.userCode ? "Enter the code there and approve." : s.needsCode ? "Sign in, then paste the code it shows below." : "Finish signing in there."}
                This page continues by itself.
              </span>`
            : html`<span class="sob-hint">Your browser blocked the sign-in tab. Open it here:</span>`}
          <div class="sob-keyrow">
            <a
              class="sob-btn ${login.opened ? "" : "sob-btn--primary"}"
              data-testid="so-cli-open"
              href=${s.url}
              target="_blank"
              rel="noopener noreferrer"
              @click=${(e: Event) => {
                if (st.model.reopenLogin(b.id)) e.preventDefault();
              }}
            >${icon("externalLink")}${login.opened ? "Open sign-in again" : "Open sign-in"}</a>
            <button
              type="button"
              class="sob-btn"
              data-testid="so-cli-copy"
              @click=${() => void copyText(s.url!).then((ok) => ok && ((st.msg = { ok: true, text: "Sign-in link copied." }), rerender()))}
            >Copy link</button>
          </div>`
      : nothing}
    ${s?.needsCode
      ? html`<div class="sob-keyrow">
          <div class="sob-input-wrap">
            <input
              class="sob-input sob-input--mono"
              data-testid="so-cli-paste"
              autocomplete="off"
              spellcheck="false"
              placeholder="Paste the code from the sign-in page"
              .value=${st.pasted}
              @input=${(e: Event) => {
                st.pasted = (e.target as HTMLInputElement).value;
                rerender();
              }}
            />
          </div>
          <button
            type="button"
            class="sob-btn sob-btn--primary"
            data-testid="so-cli-submit"
            ?disabled=${!st.pasted.trim() || login.submitting}
            @click=${() => void st.model.submitCode(b.id, st.pasted)}
          >${login.submitting ? html`<span class="sob-spinner"></span>Checking…` : "Finish sign-in"}</button>
        </div>`
      : nothing}
    ${login.error ? html`<span class="sob-hint" role="alert">${login.error}</span>` : nothing}
    ${cancel}
  </div>`;
}

function renderSecret(b: CliRoutingBackendView, recipe: Recipe): TemplateResult {
  const st = cs!;
  return html`<div class="sob-field sob-field--key">
    <label class="sob-label" for="sob-cli-secret">${recipe.secretLabel}</label>
    <div class="sob-keyrow">
      <div class="sob-input-wrap ${st.busy ? "is-scanning" : ""}">
        <span class="sob-input-wrap__icon">${icon("key")}</span>
        <input
          id="sob-cli-secret"
          class="sob-input sob-input--mono"
          type="password"
          autocomplete="off"
          spellcheck="false"
          data-testid="so-cli-secret"
          placeholder=${recipe.placeholder}
          .value=${st.draft}
          @input=${(e: Event) => {
            st.draft = (e.target as HTMLInputElement).value;
            rerender();
          }}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === "Enter" && st.draft.trim() && !st.busy) void saveSecret(b);
          }}
        />
        <span class="sob-input-wrap__scan"></span>
      </div>
      <button
        type="button"
        class="sob-btn sob-btn--primary"
        data-testid="so-cli-connect"
        aria-busy=${st.busy ? "true" : "false"}
        ?disabled=${!st.draft.trim() || Boolean(st.busy)}
        @click=${() => void saveSecret(b)}
      >
        ${st.busy === "install"
          ? html`<span class="sob-spinner"></span>${cliInstallPhase(st.model.installs[b.id] ?? { phase: "queued", running: true })}`
          : st.busy
            ? html`<span class="sob-spinner"></span>Testing…`
            : html`Connect &amp; test`}
      </button>
    </div>
  </div>`;
}

function renderDetail(b: CliRoutingBackendView): TemplateResult {
  const st = cs!;
  const recipe = CLOUD_CLI_RECIPES[b.id]!;
  const secretMode = recipe.kind === "secret" || st.useKey;
  return html`<div class="sob-cli__detail" data-testid="so-cli-detail">
    <p class="sob-hint sob-cli__how">${recipe.how}</p>
    ${st.connected === b.id
      ? nothing
      : secretMode
        ? renderSecret(b, recipe)
        : html`${renderDevice(b)}
            ${st.busy === "test" ? html`<span class="sob-hint"><span class="sob-spinner"></span> Running a test turn…</span>` : nothing}`}
    ${recipe.kind === "device" && st.connected !== b.id
      ? html`<button
          type="button"
          class="sob-link sob-cli__alt"
          @click=${() => {
            st.useKey = !st.useKey;
            st.draft = "";
            st.msg = null;
            rerender();
          }}
        >
          ${st.useKey ? `${b.signInLabel || `Sign in with ${b.account}`} instead` : (recipe.altLabel ?? "Use an API key instead")}
        </button>`
      : nothing}
  </div>`;
}

/** Shown when this workspace can't run CLIs (no private Machine, or an older gateway). */
function renderUnavailable(serverless: boolean): TemplateResult {
  return html`<div class="sob-hosted sob-cli__locked" data-testid="so-cli-locked">
    <div class="sob-hosted__head">${icon("monitor")}<span>Connect your computer to use your own Claude/Codex subscription</span></div>
    <p class="sob-hint">
      ${serverless
        ? "Claude Code, Codex, Gemini, OpenCode and Grok run on a private cloud machine, which comes with a hosted plan. "
        : "Your cloud machine is getting an update that adds these. "}
      Or install InfiniBot Desktop: it runs them on your own computer with the accounts you're already signed in to.
    </p>
    <p class="sob-hint">
      <a class="sob-link" href=${DESKTOP_DOWNLOAD_URL} target="_blank" rel="noopener">Get InfiniBot Desktop</a>
      ${serverless
        ? html` · <a class="sob-link" href="/pricing/" target="_blank" rel="noopener">See hosted plans</a>`
        : nothing}
    </p>
  </div>`;
}

/** The "Use your AI subscription" block under the hosted model grid. */
export function renderCloudCliBrains(props: {
  client: GatewayBrowserClient;
  serverless: boolean;
  requestUpdate: () => void;
  /** Its own path in the AI brain step (no divider, no "Or"). */
  standalone?: boolean;
}): TemplateResult {
  const st = cloudCliState(props.client, props.requestUpdate);
  const list = backends();
  const ready = !props.serverless && usable() && list.length > 0;
  const sel = ready ? (list.find((b) => b.id === st.selected) ?? null) : null;
  return html`<section class="sob-cli ${props.standalone ? "sob-cli--standalone" : ""}" data-testid="so-cli">
    <div class="sob-cli__head">
      <span class="sob-label">${props.standalone ? "Your AI subscription" : "Or use your AI subscription"}</span>
      <span class="sob-hint">Runs on your private cloud machine with your own account. Sign-ins are never shared.</span>
    </div>
    ${props.serverless
      ? renderUnavailable(true)
      : !st.loaded
        ? html`<span class="sob-hint"><span class="sob-spinner"></span> Checking your cloud machine…</span>`
        : !ready
          ? renderUnavailable(false)
          : html`<div class="sob-providers sob-cli__grid" role="radiogroup" aria-label="AI subscription">
                ${list.map((b, i) => renderTile(b, i))}
              </div>
              ${sel ? renderDetail(sel) : nothing}`}
    ${st.msg
      ? html`<div class="${st.msg.ok ? "sob-unlock" : "sob-alert"}" role=${st.msg.ok ? "status" : "alert"} data-testid=${st.msg.ok ? "so-cli-ok" : "so-cli-error"}>
          ${st.msg.ok ? html`<span class="sob-unlock__icon">${icon("check")}</span>` : icon("alertCircle")}<span>${st.msg.text}</span>
        </div>`
      : nothing}
  </section>`;
}

export function cloudCliStyles(): TemplateResult {
  return html`<style>
    .sob-cli { margin-top: 26px; padding-top: 20px; border-top: 1px solid var(--sob-line); display: flex; flex-direction: column; gap: 14px; }
    .sob-cli--standalone { margin-top: 4px; padding-top: 0; border-top: 0; }
    .sob-paths { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin: 2px 0 18px; }
    .sob-path {
      display: flex; flex-direction: column; gap: 6px; text-align: left; cursor: pointer; min-height: 44px;
      padding: 14px 16px; border-radius: 12px; color: inherit; font: inherit;
      background: color-mix(in srgb, var(--sob-gold) 3%, transparent);
      border: 1px solid var(--sob-line);
      transition: border-color 0.2s var(--sob-ease), background 0.2s var(--sob-ease), box-shadow 0.2s var(--sob-ease);
    }
    .sob-path:hover { border-color: color-mix(in srgb, var(--sob-gold) 45%, transparent); }
    .sob-path:focus-visible { outline: 2px solid var(--sob-gold); outline-offset: 2px; }
    .sob-path.is-selected {
      border-color: var(--sob-gold);
      background: color-mix(in srgb, var(--sob-gold) 9%, transparent);
      box-shadow: 0 0 0 1px color-mix(in srgb, var(--sob-gold) 35%, transparent), 0 10px 30px -18px var(--sob-gold);
    }
    .sob-path__top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .sob-path__title { font-weight: 600; font-size: 15px; }
    .sob-path__tag {
      font: 600 10px/1 var(--sob-mono); letter-spacing: 0.14em; text-transform: uppercase; white-space: nowrap;
      padding: 5px 8px; border-radius: 999px; color: var(--sob-gold);
      border: 1px solid color-mix(in srgb, var(--sob-gold) 35%, transparent);
    }
    .sob-path.is-linked .sob-path__tag { background: color-mix(in srgb, var(--sob-gold) 16%, transparent); }
    .sob-path__meta { font-size: 13px; line-height: 1.45; opacity: 0.78; }
    @media (max-width: 560px) {
      .sob-paths { grid-template-columns: 1fr; gap: 8px; margin-bottom: 14px; }
      .sob-path { padding: 12px 14px; }
    }
    .sob-cli__head { display: flex; flex-direction: column; gap: 6px; }
    .sob-cli__grid { margin-top: 2px; }
    .sob-cli__detail { display: flex; flex-direction: column; gap: 12px; animation: sob-step-in 0.4s var(--sob-ease) both; }
    .sob-cli__how { line-height: 1.6; max-width: 660px; }
    .sob-cli__how code {
      font-family: var(--sob-mono); font-size: 0.9em; color: var(--sob-gold); padding: 1px 6px; border-radius: 6px;
      background: color-mix(in srgb, var(--sob-gold) 8%, transparent);
      border: 1px solid color-mix(in srgb, var(--sob-gold) 22%, transparent);
    }
    .sob-cli__device { display: flex; flex-direction: column; gap: 8px; }
    .sob-cli__code {
      font: 600 26px/1.2 var(--sob-mono); letter-spacing: 0.18em; color: var(--sob-gold);
      text-shadow: var(--sob-text-glow); user-select: all;
    }
    .sob-cli__alt { align-self: flex-start; }
    .sob-cli__locked .sob-hint { line-height: 1.6; }
    .sob-cli .sob-btn { align-self: flex-start; }
    .sob-cli .sob-keyrow .sob-btn { align-self: auto; }
  </style>`;
}
