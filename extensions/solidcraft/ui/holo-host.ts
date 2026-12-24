/**
 * <solidcraft-holo-host> — always mounted, tiny (no three.js until opened).
 *
 *  - Opens the floating holographic CAD viewer on: the page's "Holo view"
 *    button (window event `solidcraft:open-holo`), an agent's
 *    `solidcraft open_viewer` (gateway event `solidcraft.viewer.open`), and,
 *    when "Open on agent builds" is on (default), the first live frame of a build.
 *  - Registers a "3D CAD designs" data source with the holographic HUD's
 *    panel registry (only when the plugin answers), so CAD designs show up as
 *    a HUD panel; each design opens on /solidcraft, which the HUD can embed
 *    as a transparent holographic page panel.
 */
import { html, LitElement, nothing } from "lit";

import { registerHoloSource, toneOf, type HoloItem } from "../../../ui/src/ui/holo-hud/registry.js";
import type { Client, Design, FrameEvent } from "./shared.js";
import { fmtBox, fmtVolume } from "./shared.js";

const AUTO_KEY = "infinibot:solidcraft:auto-open";

export function cadHoloItems(designs: Design[]): HoloItem[] {
  return designs.slice(0, 40).map((d) => ({
    id: d.id,
    title: d.name,
    subtitle: d.projectName ? `Project: ${d.projectName}` : "No project",
    meta: d.state === "building" ? "Building" : d.state === "error" ? "Error" : `v${d.versions.length} · ${d.steps} steps`,
    tone: d.state === "building" ? "live" : toneOf(d.state === "error" ? "error" : d.versions.length ? "ready" : "draft"),
    fields: [
      { label: "Volume", value: fmtVolume(d.measure?.total_volume_mm3) },
      { label: "Bodies", value: String(d.measure?.body_count ?? 0) },
      { label: "Size", value: fmtBox(d.measure) },
      { label: "Versions", value: String(d.versions.length) },
      ...(d.lastError ? [{ label: "Last error", value: d.lastError.slice(0, 140) }] : []),
    ],
    route: `/solidcraft?design=${encodeURIComponent(d.id)}`,
  }));
}

let unregisterSource: (() => void) | null = null;
export function registerCadHoloSource(): void {
  if (unregisterSource) return;
  unregisterSource = registerHoloSource({
    id: "cad",
    title: "3D CAD designs",
    icon: "holo",
    description: "SolidCraft parts agents are building, with live status",
    route: "/solidcraft",
    emptyText: "No CAD designs yet",
    refreshMs: 5000,
    async load(fetch) {
      const res = (await fetch("solidcraft.list", {})) as { designs?: Design[] };
      return cadHoloItems(res?.designs ?? []);
    },
  });
}

export class SolidcraftHoloHost extends LitElement {
  static properties = {
    client: { attribute: false },
    open: { state: true },
    designId: { state: true },
  };

  declare client: Client | null;
  declare open: boolean;
  declare designId: string;

  private bound: Client | null = null;
  private unsub?: () => void;
  private loaded = false;
  private pendingFrame: FrameEvent | null = null;

  constructor() {
    super();
    this.client = null;
    this.open = false;
    this.designId = "";
  }

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("solidcraft:open-holo", this.onOpenEvent as EventListener);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("solidcraft:open-holo", this.onOpenEvent as EventListener);
    this.unsub?.();
    this.unsub = undefined;
    this.bound = null;
  }

  protected updated(): void {
    if (this.client && this.client !== this.bound) {
      this.unsub?.();
      this.bound = this.client;
      this.unsub = this.client.subscribe?.((evt) => this.onEvent(evt));
      void this.probe();
    }
  }

  /** Register the HUD source only when the plugin is actually there. */
  private async probe(): Promise<void> {
    for (let i = 0; i < 3; i++) {
      try {
        await this.client!.request("solidcraft.status", {});
        registerCadHoloSource();
        return;
      } catch (e) {
        if (/unknown method|not found|disabled/i.test(String(e))) return;
        await new Promise((r) => setTimeout(r, 4000));
      }
    }
  }

  private onOpenEvent = (e: CustomEvent<{ designId?: string | null }>): void => {
    void this.show(e.detail?.designId ?? "");
  };

  private onEvent(evt: { event: string; payload?: unknown }): void {
    // Inside an embedded frame (HUD page panel) the parent window owns the overlay.
    if (inFrame()) return;
    if (evt.event === "solidcraft.viewer.open") {
      const p = evt.payload as { designId?: string | null; mode?: string };
      if (p?.mode === "page") {
        window.history.pushState({}, "", `/solidcraft${p.designId ? `?design=${encodeURIComponent(p.designId)}` : ""}`);
        window.dispatchEvent(new PopStateEvent("popstate"));
      } else void this.show(p?.designId ?? "");
    } else if (evt.event === "solidcraft.frame") {
      const f = evt.payload as FrameEvent;
      if (!this.open && f && !f.done && autoOpen()) {
        this.pendingFrame = f;
        void this.show(f.designId);
      }
    }
  }

  private async show(designId: string): Promise<void> {
    if (!this.loaded) {
      await import("./holo-overlay.js");
      this.loaded = true;
    }
    if (designId) this.designId = designId;
    this.open = true;
    await this.updateComplete;
    const ov = this.querySelector("solidcraft-holo-overlay") as (HTMLElement & { onFrame(f: FrameEvent | null): void; designId: string }) | null;
    if (ov && designId) ov.designId = designId;
    if (ov && this.pendingFrame) ov.onFrame(this.pendingFrame);
    this.pendingFrame = null;
  }

  render() {
    if (!this.open || !this.loaded) return nothing;
    return html`<solidcraft-holo-overlay .client=${this.client} .designId=${this.designId} @close=${() => (this.open = false)}></solidcraft-holo-overlay>`;
  }
}

function inFrame(): boolean {
  try {
    return window.top !== window.self || new URLSearchParams(location.search).get("embed") != null;
  } catch {
    return true;
  }
}

export function autoOpen(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) !== "0";
  } catch {
    return true;
  }
}

if (!customElements.get("solidcraft-holo-host")) customElements.define("solidcraft-holo-host", SolidcraftHoloHost);
