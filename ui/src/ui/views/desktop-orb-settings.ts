import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import type { GatewayBrowserClient } from "../gateway";
import { awaitGatewayClient, getGatewayClient } from "../gateway-client.js";
import "./desktop-screens-settings.js";

/**
 * Setup › Desktop orb (/setup?view=desktop-orb).
 *
 * One switch (off by default) for the hotkey orb: pinned-agent circles + quick
 * voice actions, the lasso hotkey, and the per-call screen-context opt-in.
 * Backed by desktopOrb.* (src/gateway/server-methods/desktop-orb.ts).
 */

interface OrbBind {
  combo: string;
  bound: boolean;
  conflict?: string;
  error?: string;
}
interface OrbStatus {
  settings: {
    enabled: boolean;
    hotkey: string;
    lassoEnabled: boolean;
    lassoHotkey: string;
    quickActions: string[];
    screenContext: { enabled: boolean };
    overlays: { enabled: boolean };
    privacy: { denyClasses: string[]; denyTitles: string[] };
  };
  platform: "hyprland" | "electron" | "unsupported";
  reason?: string;
  binds: { orb?: OrbBind; lasso?: OrbBind };
  shellRunning: boolean;
  deps: Record<string, boolean>;
}

const QUICK = [
  ["note", "New note"],
  ["task", "New task"],
  ["idea", "New idea"],
  ["project", "New project"],
  ["log", "Log"],
] as const;

@customElement("desktop-orb-settings")
export class DesktopOrbSettings extends LitElement {
  @state() private status: OrbStatus | null = null;
  @state() private error: string | null = null;
  @state() private busy = false;
  @state() private draftHotkey = "";
  @state() private draftLasso = "";

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async client(): Promise<GatewayBrowserClient | null> {
    return getGatewayClient() ?? (await awaitGatewayClient(15_000).catch(() => null));
  }

  private async load(): Promise<void> {
    const c = await this.client();
    if (!c) return void (this.error = "Not connected to InfiniBot");
    try {
      this.status = (await c.request("desktopOrb.status", {})) as OrbStatus;
      this.draftHotkey = this.status.settings.hotkey;
      this.draftLasso = this.status.settings.lassoHotkey;
      this.error = null;
    } catch (e) {
      this.error = String((e as Error).message ?? e);
    }
  }

  private async patch(patch: Record<string, unknown>): Promise<void> {
    const c = await this.client();
    if (!c) return;
    this.busy = true;
    try {
      this.status = (await c.request("desktopOrb.settings.set", { patch })) as OrbStatus;
      this.draftHotkey = this.status.settings.hotkey;
      this.draftLasso = this.status.settings.lassoHotkey;
      this.error = null;
    } catch (e) {
      this.error = String((e as Error).message ?? e);
    } finally {
      this.busy = false;
    }
  }

  private async open(method: "desktopOrb.open" | "desktopOrb.lasso"): Promise<void> {
    const c = await this.client();
    try {
      await c?.request(method, method === "desktopOrb.open" ? { action: "show" } : {});
    } catch (e) {
      this.error = String((e as Error).message ?? e);
    }
  }

  private bindLine(b?: OrbBind) {
    if (!b) return nothing;
    if (b.bound) return html`<span class="ok">Active</span>`;
    return html`<span class="warn">${b.conflict ?? b.error ?? "Not bound"}</span>`;
  }

  render() {
    const st = this.status;
    if (!st) return html`<p class="muted">${this.error ?? "Loading…"}</p>`;
    const s = st.settings;
    const platformNote =
      st.platform === "hyprland"
        ? "Linux · Hyprland — hotkeys are bound in your running session (your hyprland.conf binds always win)."
        : st.platform === "electron"
          ? "Windows / macOS — the InfiniBot desktop app registers these hotkeys."
          : `Not available here: ${st.reason ?? "unsupported desktop"}.`;
    return html`
      <section class="card">
        <header>
          <div>
            <h3>Desktop orb</h3>
            <p class="muted">A hotkey opens a floating InfiniBot orb: tap a pinned agent to talk, or a quick voice action to capture a note, task, idea or project. A second hotkey lets you lasso anything on screen and send it to an agent.</p>
          </div>
          <label class="switch">
            <input type="checkbox" .checked=${s.enabled} ?disabled=${this.busy} @change=${(e: Event) => void this.patch({ enabled: (e.target as HTMLInputElement).checked })} />
            <span>${s.enabled ? "On" : "Off"}</span>
          </label>
        </header>
        <p class="muted small">${platformNote}</p>

        <div class="grid">
          <label>Orb hotkey
            <input .value=${this.draftHotkey} @input=${(e: Event) => (this.draftHotkey = (e.target as HTMLInputElement).value)} placeholder="Super+Space" />
          </label>
          <div class="state">${this.bindLine(st.binds.orb)}</div>
          <label>Lasso hotkey
            <input .value=${this.draftLasso} ?disabled=${!s.lassoEnabled} @input=${(e: Event) => (this.draftLasso = (e.target as HTMLInputElement).value)} placeholder="Super+Shift+X" />
          </label>
          <div class="state">
            <label class="inline"><input type="checkbox" .checked=${s.lassoEnabled} @change=${(e: Event) => void this.patch({ lassoEnabled: (e.target as HTMLInputElement).checked })} /> Lasso on</label>
            ${s.lassoEnabled ? this.bindLine(st.binds.lasso) : nothing}
          </div>
        </div>
        <div class="row">
          <button ?disabled=${this.busy || (this.draftHotkey === s.hotkey && this.draftLasso === s.lassoHotkey)} @click=${() => void this.patch({ hotkey: this.draftHotkey, lassoHotkey: this.draftLasso })}>Save hotkeys</button>
          <button class="ghost" ?disabled=${!s.enabled || st.platform !== "hyprland"} @click=${() => void this.open("desktopOrb.open")}>Open orb now</button>
          <button class="ghost" ?disabled=${!s.enabled || !s.lassoEnabled || st.platform !== "hyprland"} @click=${() => void this.open("desktopOrb.lasso")}>Try the lasso</button>
        </div>

        <h4>Quick voice actions</h4>
        <div class="chips">
          ${QUICK.map(
            ([k, label]) => html`<label class="chip"><input type="checkbox" .checked=${s.quickActions.includes(k)}
              @change=${(e: Event) => {
                const on = (e.target as HTMLInputElement).checked;
                const next = on ? [...s.quickActions, k] : s.quickActions.filter((x) => x !== k);
                void this.patch({ quickActions: next });
              }} />${label}</label>`,
          )}
        </div>

        <h4>Privacy</h4>
        <label class="inline"><input type="checkbox" .checked=${s.screenContext.enabled} @change=${(e: Event) => void this.patch({ screenContext: { enabled: (e.target as HTMLInputElement).checked } })} />
          Allow screen context in voice calls — still off for every call until you tap <b>Share screen</b> in that call; a "Screen shared · Stop" pill stays on top while it is on.</label>
        <label class="inline"><input type="checkbox" .checked=${s.overlays.enabled} @change=${(e: Event) => void this.patch({ overlays: { enabled: (e.target as HTMLInputElement).checked } })} />
          Data overlays — while agents work on your projects, tasks, clients, notes or connected apps, show that data as cards at the top right (click-through, they fade on their own).</label>
        <p class="muted small">The lasso captures only when you press its hotkey. Nothing is saved to disk: the selection is kept in memory until you send or discard it. Windows matching these names are blacked out before anything is sent:</p>
        <textarea rows="2" .value=${s.privacy.denyClasses.join(", ")} aria-label="Private app names"
          @change=${(e: Event) => void this.patch({ privacy: { denyClasses: (e.target as HTMLTextAreaElement).value.split(",").map((x) => x.trim()).filter(Boolean) } })}></textarea>
        <textarea rows="2" .value=${s.privacy.denyTitles.join(", ")} aria-label="Private window titles"
          @change=${(e: Event) => void this.patch({ privacy: { denyTitles: (e.target as HTMLTextAreaElement).value.split(",").map((x) => x.trim()).filter(Boolean) } })}></textarea>
        ${st.platform === "hyprland" && (!st.deps.grim || !st.deps.python)
          ? html`<p class="warn">Missing: ${!st.deps.grim ? "grim " : ""}${!st.deps.python ? "python3" : ""} — install them for the orb and lasso.</p>`
          : nothing}
        ${this.error ? html`<p class="warn" role="alert">${this.error}</p>` : nothing}
      </section>
      <desktop-screens-settings></desktop-screens-settings>
    `;
  }

  static styles = css`
    :host { display: block; max-width: 760px; }
    .card { display: grid; gap: 12px; padding: 18px; border-radius: 16px; border: 1px solid color-mix(in srgb, var(--g-primary, #d9b657) 30%, transparent); background: color-mix(in srgb, var(--g-primary, #d9b657) 4%, transparent); }
    header { display: flex; gap: 16px; align-items: flex-start; justify-content: space-between; }
    h3 { margin: 0 0 4px; font-size: 1.05rem; }
    h4 { margin: 8px 0 0; font-size: 0.8rem; letter-spacing: 0.12em; text-transform: uppercase; color: var(--g-primary, #d9b657); }
    .muted { color: var(--muted, #a8a29e); margin: 0; font-size: 0.9rem; line-height: 1.45; }
    .small { font-size: 0.82rem; }
    .grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px 16px; align-items: end; }
    label { display: grid; gap: 6px; font-size: 0.85rem; }
    label.inline { display: flex; gap: 8px; align-items: flex-start; }
    input:not([type]), textarea { font: inherit; padding: 8px 10px; border-radius: 10px; border: 1px solid color-mix(in srgb, var(--g-primary, #d9b657) 35%, transparent); background: rgba(0, 0, 0, 0.25); color: inherit; }
    textarea { resize: vertical; }
    .state { font-size: 0.82rem; display: flex; gap: 10px; align-items: center; min-height: 36px; }
    .ok { color: var(--g-primary, #d9b657); font-weight: 600; }
    .warn { color: #f3d9a4; font-size: 0.85rem; margin: 0; }
    .row { display: flex; gap: 10px; flex-wrap: wrap; }
    button { font: inherit; font-weight: 600; padding: 8px 16px; border-radius: 999px; border: 0; cursor: pointer; background: var(--g-primary, #d9b657); color: #0a0908; }
    button.ghost { background: transparent; color: inherit; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--g-primary, #d9b657) 45%, transparent); }
    button[disabled] { opacity: 0.45; cursor: default; }
    .chips { display: flex; flex-wrap: wrap; gap: 8px; }
    .chip { display: inline-flex; gap: 6px; align-items: center; padding: 6px 12px; border-radius: 999px; border: 1px solid color-mix(in srgb, var(--g-primary, #d9b657) 30%, transparent); }
    .switch { display: inline-flex; gap: 8px; align-items: center; font-weight: 600; white-space: nowrap; }
    @media (max-width: 640px) { .grid { grid-template-columns: 1fr; } }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "desktop-orb-settings": DesktopOrbSettings;
  }
}
