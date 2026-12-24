import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import type { GatewayBrowserClient } from "../gateway";
import { awaitGatewayClient, getGatewayClient } from "../gateway-client.js";

/**
 * Setup › Desktop orb › Screens — the ONE canonical screen numbering that
 * voice commands ("move it to screen 2"), every desktop tool and delegated
 * agents use. Default: left to right. The owner can reorder, name screens,
 * add spoken aliases and pick the main one. Backed by desktopVoice.screens.*
 * (src/gateway/server-methods/desktop-orb.ts → src/desktop/screen-map.ts).
 */

interface ScreenRow {
  number: number;
  id: string;
  name: string;
  label: string;
  make: string;
  model: string;
  main: boolean;
  rect: { x: number; y: number; width: number; height: number };
  scale: number;
  osIndex: number | null;
  focused: boolean;
  aliases: string[];
}

interface ScreensStatus {
  platform: string;
  supported: boolean;
  reason?: string;
  error?: string;
  fastPath: boolean;
  custom: boolean;
  summary: string;
  screens: ScreenRow[];
  settings: {
    screens: { order?: string[]; labels?: Record<string, string>; aliases?: Record<string, string[]>; main?: string };
    fastPath: boolean;
  };
}

const AUTO_ALIASES = /^(screen|monitor|display) \d+$|^(hyprland monitor|monitor id|windows display) \d+$/;

@customElement("desktop-screens-settings")
export class DesktopScreensSettings extends LitElement {
  @state() private st: ScreensStatus | null = null;
  @state() private error: string | null = null;
  @state() private busy = false;
  @state() private saved = false;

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
      this.st = (await c.request("desktopVoice.screens.get", {})) as ScreensStatus;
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
      this.st = (await c.request("desktopVoice.screens.set", { patch })) as ScreensStatus;
      this.error = null;
      this.saved = true;
      setTimeout(() => (this.saved = false), 1600);
    } catch (e) {
      this.error = String((e as Error).message ?? e);
    } finally {
      this.busy = false;
    }
  }

  private move(idx: number, delta: number): void {
    const ids = this.st!.screens.map((s) => s.id);
    const j = idx + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j], ids[idx]];
    void this.patch({ screens: { order: ids } });
  }

  private setLabel(id: string, value: string): void {
    const labels = { ...(this.st!.settings.screens.labels ?? {}) };
    if (value.trim()) labels[id] = value.trim();
    else delete labels[id];
    void this.patch({ screens: { labels } });
  }

  private setAliases(id: string, value: string): void {
    const aliases = { ...(this.st!.settings.screens.aliases ?? {}) };
    const list = value.split(",").map((x) => x.trim()).filter(Boolean);
    if (list.length) aliases[id] = list;
    else delete aliases[id];
    void this.patch({ screens: { aliases } });
  }

  /** Proportional layout of the real monitors with their canonical numbers. */
  private diagram(screens: ScreenRow[]) {
    if (!screens.length) return nothing;
    const minX = Math.min(...screens.map((s) => s.rect.x));
    const minY = Math.min(...screens.map((s) => s.rect.y));
    const maxX = Math.max(...screens.map((s) => s.rect.x + s.rect.width));
    const maxY = Math.max(...screens.map((s) => s.rect.y + s.rect.height));
    const w = maxX - minX || 1;
    const h = maxY - minY || 1;
    return html`<div class="layout" style="aspect-ratio:${w}/${h}" role="img" aria-label=${this.st?.summary ?? "Screen layout"}>
      ${screens.map(
        (s) => html`<div class="mon ${s.main ? "main" : ""}" style="left:${((s.rect.x - minX) / w) * 100}%;top:${((s.rect.y - minY) / h) * 100}%;width:${(s.rect.width / w) * 100}%;height:${(s.rect.height / h) * 100}%">
          <b>${s.number}</b><span>${s.label || s.name}</span><small>${s.id}</small>
        </div>`,
      )}
    </div>`;
  }

  render() {
    const st = this.st;
    if (!st) return html`<p class="muted">${this.error ?? "Loading screens…"}</p>`;
    const main = st.screens.find((s) => s.main)?.id;
    return html`
      <section class="card">
        <header>
          <div>
            <h3>Screens</h3>
            <p class="muted">One numbering for everything: voice ("move it to screen 2"), every desktop tool and the agents. Screen 1 is the leftmost unless you change the order here.</p>
          </div>
          <label class="switch" title="Simple window commands run instantly inside the voice turn">
            <input type="checkbox" .checked=${st.fastPath} ?disabled=${this.busy} @change=${(e: Event) => void this.patch({ fastPath: (e.target as HTMLInputElement).checked })} />
            <span>Instant voice window commands</span>
          </label>
        </header>
        ${!st.supported
          ? html`<p class="warn">${st.reason ?? "Desktop control isn't available on this machine."}</p>`
          : nothing}
        ${st.error ? html`<p class="warn">${st.error}</p>` : nothing}
        ${this.diagram(st.screens)}
        <ol class="list">
          ${st.screens.map(
            (s, i) => html`<li class="row-screen">
              <div class="num" aria-hidden="true">${s.number}</div>
              <div class="info">
                <div class="title">Screen ${s.number} · ${s.name}${s.main ? html` <span class="badge">Main</span>` : nothing}${s.focused ? html` <span class="badge ghost">Focused</span>` : nothing}</div>
                <div class="meta">${s.id} · ${s.rect.width}×${s.rect.height}${s.scale !== 1 ? ` @${s.scale}×` : ""} · x ${s.rect.x}${s.osIndex !== null ? ` · ${st.platform === "windows" ? "Windows display" : "Hyprland id"} ${s.osIndex}` : ""}</div>
                <div class="fields">
                  <label>Name <input .value=${s.label} placeholder=${s.make ? `${s.make} ${s.model}`.trim() : "e.g. Trading"} @change=${(e: Event) => this.setLabel(s.id, (e.target as HTMLInputElement).value)} /></label>
                  <label>Also called <input .value=${(st.settings.screens.aliases?.[s.id] ?? []).join(", ")} placeholder="e.g. the big one, charts" @change=${(e: Event) => this.setAliases(s.id, (e.target as HTMLInputElement).value)} /></label>
                </div>
                <div class="aliases">Answers to: ${s.aliases.filter((a) => !AUTO_ALIASES.test(a)).slice(0, 8).map((a) => html`<code>${a}</code>`)}</div>
              </div>
              <div class="actions">
                <button class="ghost icon" aria-label="Move Screen ${s.number} earlier" ?disabled=${this.busy || i === 0} @click=${() => this.move(i, -1)}>↑</button>
                <button class="ghost icon" aria-label="Move Screen ${s.number} later" ?disabled=${this.busy || i === st.screens.length - 1} @click=${() => this.move(i, 1)}>↓</button>
                <label class="inline small"><input type="radio" name="main" .checked=${s.id === main} @change=${() => void this.patch({ screens: { main: s.id } })} /> Main</label>
              </div>
            </li>`,
          )}
        </ol>
        <div class="foot">
          <button class="ghost" ?disabled=${this.busy || !st.custom} @click=${() => void this.patch({ screens: { order: null } })}>Reset to left-to-right</button>
          <button class="ghost" ?disabled=${this.busy} @click=${() => void this.load()}>Re-detect monitors</button>
          ${this.saved ? html`<span class="ok" role="status">Saved</span>` : nothing}
        </div>
        <p class="muted small">${st.summary}</p>
        ${this.error ? html`<p class="warn" role="alert">${this.error}</p>` : nothing}
      </section>
    `;
  }

  static styles = css`
    :host { display: block; max-width: 760px; margin-top: 16px; }
    .card { display: grid; gap: 14px; padding: 18px; border-radius: 16px; border: 1px solid color-mix(in srgb, var(--g-primary, #d9b657) 30%, transparent); background: color-mix(in srgb, var(--g-primary, #d9b657) 4%, transparent); }
    header { display: flex; gap: 16px; align-items: flex-start; justify-content: space-between; }
    h3 { margin: 0 0 4px; font-size: 1.05rem; }
    .muted { color: var(--muted, #a8a29e); margin: 0; font-size: 0.9rem; line-height: 1.45; }
    .small { font-size: 0.8rem; }
    .warn { color: #f3d9a4; font-size: 0.85rem; margin: 0; }
    .ok { color: var(--g-primary, #d9b657); font-weight: 600; font-size: 0.85rem; }
    .switch { display: inline-flex; gap: 8px; align-items: center; font-weight: 600; font-size: 0.85rem; max-width: 220px; }
    .layout { position: relative; width: 100%; max-height: 190px; border-radius: 12px; background: rgba(0, 0, 0, 0.28); }
    .mon { position: absolute; box-sizing: border-box; border: 2px solid color-mix(in srgb, var(--g-primary, #d9b657) 45%, transparent); border-radius: 8px; margin: 0; padding: 6px 8px; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 2px; overflow: hidden; background: linear-gradient(160deg, rgba(217, 182, 87, 0.10), rgba(0, 0, 0, 0.25)); transform: scale(0.96); }
    .mon.main { border-color: var(--g-primary, #d9b657); box-shadow: 0 0 0 1px rgba(217, 182, 87, 0.35), 0 0 18px rgba(217, 182, 87, 0.18); }
    .mon b { font-size: clamp(1rem, 3.2vw, 1.8rem); line-height: 1; color: var(--g-primary, #d9b657); }
    .mon span { font-size: 0.72rem; font-weight: 600; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
    .mon small { font-size: 0.64rem; color: var(--muted, #a8a29e); }
    .list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
    .row-screen { display: grid; grid-template-columns: 44px minmax(0, 1fr) auto; gap: 12px; align-items: start; padding: 12px; border-radius: 12px; border: 1px solid rgba(255, 255, 255, 0.07); background: rgba(0, 0, 0, 0.18); }
    .num { width: 40px; height: 40px; border-radius: 10px; display: grid; place-items: center; font-weight: 800; font-size: 1.2rem; color: #0a0908; background: var(--g-primary, #d9b657); }
    .title { font-weight: 700; font-size: 0.95rem; overflow-wrap: anywhere; }
    .meta { color: var(--muted, #a8a29e); font-size: 0.78rem; margin-top: 2px; }
    .fields { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 8px; }
    label { display: grid; gap: 4px; font-size: 0.78rem; color: var(--muted, #a8a29e); }
    label.inline { display: flex; gap: 6px; align-items: center; color: inherit; }
    input:not([type]) { font: inherit; font-size: 0.85rem; color: inherit; padding: 7px 9px; border-radius: 9px; border: 1px solid color-mix(in srgb, var(--g-primary, #d9b657) 30%, transparent); background: rgba(0, 0, 0, 0.25); min-width: 0; }
    .aliases { margin-top: 6px; font-size: 0.74rem; color: var(--muted, #a8a29e); display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
    code { font-size: 0.72rem; padding: 1px 6px; border-radius: 6px; background: rgba(217, 182, 87, 0.12); color: inherit; }
    .badge { font-size: 0.66rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; padding: 2px 7px; border-radius: 999px; background: var(--g-primary, #d9b657); color: #0a0908; vertical-align: 2px; }
    .badge.ghost { background: transparent; color: var(--g-primary, #d9b657); box-shadow: inset 0 0 0 1px rgba(217, 182, 87, 0.5); }
    .actions { display: grid; gap: 6px; justify-items: end; }
    .foot { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
    button { font: inherit; font-weight: 600; padding: 8px 16px; border-radius: 999px; border: 0; cursor: pointer; background: var(--g-primary, #d9b657); color: #0a0908; min-height: 40px; }
    button.ghost { background: transparent; color: inherit; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--g-primary, #d9b657) 45%, transparent); }
    button.icon { width: 44px; height: 44px; padding: 0; font-size: 1rem; }
    button[disabled] { opacity: 0.4; cursor: default; }
    @media (max-width: 640px) {
      header { flex-direction: column; }
      .row-screen { grid-template-columns: 36px minmax(0, 1fr); }
      .num { width: 34px; height: 34px; font-size: 1rem; }
      .actions { grid-column: 1 / -1; grid-auto-flow: column; justify-content: start; align-items: center; }
      .fields { grid-template-columns: 1fr; }
      .mon span, .mon small { display: none; }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "desktop-screens-settings": DesktopScreensSettings;
  }
}
