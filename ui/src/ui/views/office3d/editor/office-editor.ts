/**
 * <office-editor> — the Office 3D designer panel, docked beside the 3D view.
 *
 * Tabs: Presets (gallery) · Rooms (floor plan with drag/resize handles +
 * numeric) · Furniture (catalog click/drag-to-place, move/rotate/delete, snap)
 * · Agents (name, colours, outfit, hair, accessory, room, image upload/FlyPic)
 * · Scene (lighting, exterior, background). Undo/redo, Save / Save as new /
 * Activate with an unsaved indicator; saves through OFFICE_RPC.layoutSave.
 *
 * Wiring (integrator):
 *   el.rpc = rpcPortFromClient(gatewayClient);
 *   el.layout = await rpc.layoutGet();
 *   el.availableAgents = agents.map(a => ({ id: a.id, name: a.name }));
 * It drives the bound OfficeScene (scene-port.bindScene) on every change and
 * also emits `layout-change` {layout}, `layout-saved` {layout, activated}.
 */
import { LitElement, html, nothing, svg, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { icons } from "../../../icons";
import { FURNITURE_CATALOG, catalogEntry, footprintHalfExtents, type FurnitureCategory } from "../presets/catalog";
import type { OfficeRoomExt } from "../presets/dsl";
import { PRESETS, getPreset, layoutBounds, validateLayout } from "../presets/index";
import { SURFACES, surfaceBaseColor } from "../presets/surfaces";
import type { AgentSkin, LightingMode, OfficeLayout, OfficePresetId, RoomKind } from "../types";
import { EditorStore, SNAP_STEPS } from "./editor-state";
import { editorIcons } from "./editor-icons";
import { editorStyles } from "./editor-styles";
import type { OfficeRpcPort } from "./rpc-port";
import { currentScene, onSceneBound } from "./scene-port";

type Tab = "presets" | "rooms" | "furniture" | "agents" | "scene";

const ROOM_KINDS: RoomKind[] = ["bullpen", "exec", "lounge", "kitchen", "conference", "lobby", "trading", "pool", "terrace", "library", "gym", "server", "studio", "garden", "custom"];
const OUTFITS: AgentSkin["outfit"][] = ["suit", "hoodie", "casual", "lab", "streetwear", "robe"];
const ACCESSORIES: NonNullable<AgentSkin["accessory"]>[] = ["none", "glasses", "headset", "cap", "chain", "watch"];
const EXTERIORS: OfficeLayout["exterior"][] = ["grass", "city", "ocean", "jungle", "none"];
const CATEGORIES: Array<FurnitureCategory | "all"> = ["all", "work", "seating", "tables", "storage", "decor", "lighting", "leisure", "outdoor", "architecture", "tech"];
const BODY_SWATCHES = ["#c9a24a", "#f5c27a", "#1f2a44", "#111114", "#7a1416", "#2f6f6a", "#8b5cf6", "#3b82f6", "#22c55e", "#ef4444", "#f97316", "#e9e2d4"];

const THUMBS: Record<string, string> = {};
for (const p of PRESETS) {
  try {
    THUMBS[p.id] = new URL(`../presets/thumbs/${p.id}.jpg`, import.meta.url).href;
  } catch {
    /* node / tests */
  }
}

/** Readable initial colour on an arbitrary body colour. */
function inkOn(hex: string): string {
  const h = hex.replace("#", "");
  const f = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.padEnd(6, "0");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? "#141210" : "#f5efe2";
}

function deg(r: number): number {
  return Math.round((r * 180) / Math.PI) % 360;
}

@customElement("office-editor")
export class OfficeEditor extends LitElement {
  static styles = editorStyles;

  /** The layout to edit. Setting it (re)loads the editor and clears history. */
  @property({ attribute: false }) layout: OfficeLayout | null = null;
  @property({ attribute: false }) rpc: OfficeRpcPort | null = null;
  @property({ attribute: false }) availableAgents: Array<{ id: string; name?: string }> = [];
  @property() tab: Tab = "presets";

  @state() private rev = 0;
  @state() private selRoom: string | null = null;
  @state() private selFurniture: string | null = null;
  @state() private selAgent: string | null = null;
  @state() private category: FurnitureCategory | "all" = "all";
  @state() private query = "";
  @state() private busy = false;
  @state() private toast: { msg: string; err?: boolean } | null = null;
  @state() private genPrompt = "";

  private store: EditorStore | null = null;
  private unsub: (() => void) | null = null;
  private unsubScene: Array<() => void> = [];
  private pushQueued = false;
  private drag: null | { mode: "move" | "resize" | "furn"; id: string; fid?: string; ox: number; oz: number; start: { x: number; z: number; w: number; d: number }; key: string } = null;

  get editorStore(): EditorStore | null {
    return this.store;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("layout") && this.layout && this.layout !== this.store?.layout) {
      if (!this.store) {
        this.store = new EditorStore(this.layout);
        this.unsub = this.store.subscribe(() => this.onStoreChange());
      } else this.store.load(this.layout);
      this.selRoom ??= this.store.layout.rooms[0]?.id ?? null;
      this.pushToScene();
    }
  }

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKey);
    this.unsubScene.push(onSceneBound(() => this.pushToScene()));
    this.wireSceneClicks();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKey);
    this.unsub?.();
    currentScene().selectFurniture?.(null, null);
    for (const u of this.unsubScene) u();
    this.unsubScene = [];
  }

  private wireSceneClicks(): void {
    const s = currentScene();
    const a = s.onRoomClick((id) => {
      this.selRoom = id;
      if (this.tab === "presets" || this.tab === "scene") this.tab = "rooms";
    });
    const b = s.onAgentClick((id) => {
      this.selAgent = id;
      this.tab = "agents";
    });
    const c = s.onFurnitureClick((fid, roomId) => {
      if (roomId) this.selRoom = roomId;
      this.selFurniture = fid;
      this.tab = "furniture";
    });
    const d = s.onFurnitureMove?.((m) => {
      if (!this.store?.moveFurniture(m.fromRoom, m.id, m.toRoom, m.x, m.z)) return;
      this.selRoom = m.toRoom;
      this.selFurniture = m.id;
    });
    for (const u of [a, b, c, d]) if (typeof u === "function") this.unsubScene.push(u);
  }

  private onKey = (e: KeyboardEvent) => {
    const t = e.composedPath()[0] as HTMLElement | undefined;
    if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) this.store?.redo();
      else this.store?.undo();
    } else if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      this.store?.redo();
    } else if (mod && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void this.save(false);
    } else if (!mod && !e.altKey && this.selectedPiece) {
      const step = this.store?.snapStep || 0.1;
      const nudge: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (nudge[e.key]) this.nudge(...nudge[e.key]!);
      else if (e.key === "Delete" || e.key === "Backspace") this.act("delete");
      else if (e.key === "r" || e.key === "R") this.act(e.shiftKey ? "rotate-left" : "rotate");
      else if (e.key === "d" || e.key === "D") this.act("duplicate");
      else if (e.key === "Escape") this.act("deselect");
      else return;
      e.preventDefault();
    }
  };

  /** The piece being edited, with its room (null when nothing is picked). */
  get selectedPiece(): { room: OfficeRoomExt; item: OfficeRoomExt["furniture"][number]; label: string } | null {
    const room = this.selRoom ? this.store?.room(this.selRoom) : undefined;
    const item = room?.furniture.find((x) => x.id === this.selFurniture);
    return room && item ? { room, item, label: catalogEntry(item.type)?.label ?? item.type } : null;
  }

  /** Commands for the picked piece and history: keyboard, the panel and the bar in the 3D view all use this. */
  act(cmd: "rotate" | "rotate-left" | "duplicate" | "delete" | "deselect" | "undo" | "redo"): void {
    if (cmd === "undo") return void this.store?.undo();
    if (cmd === "redo") return void this.store?.redo();
    const p = this.selectedPiece;
    if (!p || !this.store) return;
    if (cmd === "deselect") this.selFurniture = null;
    else if (cmd === "duplicate") this.selFurniture = this.store.duplicateFurniture(p.room.id, p.item.id);
    else if (cmd === "delete") {
      this.store.removeFurniture(p.room.id, p.item.id);
      this.selFurniture = null;
    } else this.store.rotateFurniture(p.room.id, p.item.id, ((cmd === "rotate" ? 1 : -1) * Math.PI) / 4);
  }

  private nudge(dx: number, dz: number): void {
    const p = this.selectedPiece;
    if (p) this.store!.moveFurniture(p.room.id, p.item.id, p.room.id, p.item.x + dx, p.item.z + dz, `nudge-${p.item.id}`);
  }

  protected updated(): void {
    // The 3D view marks the same piece; the view around us shows its bar.
    const p = this.selectedPiece;
    currentScene().selectFurniture?.(p?.room.id ?? null, p?.item.id ?? null, this.store?.snapStep);
    const key = `${p?.item.id}|${p?.label}|${this.store?.canUndo}|${this.store?.canRedo}`;
    if (key === this.sentPiece) return;
    this.sentPiece = key;
    this.dispatchEvent(new CustomEvent("piece-change", { detail: { label: p?.label ?? null, canUndo: !!this.store?.canUndo, canRedo: !!this.store?.canRedo }, bubbles: true, composed: true }));
  }
  private sentPiece = "";

  private onStoreChange(): void {
    this.rev++;
    this.pushToScene();
    this.dispatchEvent(new CustomEvent("layout-change", { detail: { layout: this.store!.layout, dirty: this.store!.dirty }, bubbles: true, composed: true }));
  }

  private pushToScene(): void {
    if (this.pushQueued || !this.store) return;
    this.pushQueued = true;
    requestAnimationFrame(() => {
      this.pushQueued = false;
      if (this.store) currentScene().setLayout(this.store.layout);
    });
  }

  private flash(msg: string, err = false): void {
    this.toast = { msg, err };
    window.setTimeout(() => {
      if (this.toast?.msg === msg) this.toast = null;
    }, 3200);
  }

  // ── persistence ───────────────────────────────────────────────────────────
  async save(activate: boolean, asNew = false): Promise<void> {
    if (!this.store) return;
    const errors = validateLayout(this.store.layout).filter((i) => i.level === "error" && i.code !== "unknown-type");
    if (errors.length) {
      this.flash(`Can't save yet: ${errors[0].message}`, true);
      return;
    }
    const { params } = this.store.savePayload({ activate, asNew });
    if (!this.rpc) {
      this.flash("Not connected — changes are kept in this tab", true);
      return;
    }
    this.busy = true;
    try {
      const saved = await this.rpc.layoutSave(params.layout, params.activate);
      this.store.markSaved(saved ?? params.layout);
      this.dispatchEvent(new CustomEvent("layout-saved", { detail: { layout: this.store.layout, activated: activate }, bubbles: true, composed: true }));
      this.flash(asNew ? `Saved as “${params.layout.name}”` : activate ? "Saved and set as the live office" : "Saved");
    } catch (err) {
      this.flash(`Save failed: ${(err as Error)?.message ?? err}`, true);
    } finally {
      this.busy = false;
    }
  }

  async activate(): Promise<void> {
    if (!this.store || !this.rpc) return;
    if (this.store.dirty) return this.save(true);
    this.busy = true;
    try {
      await this.rpc.layoutActivate(this.store.layout.id);
      this.flash("This office is now live");
    } catch (err) {
      this.flash(`Couldn't activate: ${(err as Error)?.message ?? err}`, true);
    } finally {
      this.busy = false;
    }
  }

  // ── helpers ───────────────────────────────────────────────────────────────
  private get L(): OfficeLayout {
    return this.store!.layout;
  }

  private agentsList(): Array<{ id: string; name: string }> {
    const m = new Map<string, string>();
    for (const a of this.availableAgents) m.set(a.id, a.name ?? a.id);
    for (const s of this.L.agents) if (!m.has(s.agentId)) m.set(s.agentId, s.displayName ?? s.agentId);
    for (const s of this.L.agents) if (s.displayName) m.set(s.agentId, s.displayName);
    return [...m].map(([id, name]) => ({ id, name }));
  }

  private miniPlan(layout: Pick<OfficeLayout, "rooms">, accent: string): TemplateResult {
    const b = layoutBounds(layout);
    const w = b.maxX - b.minX;
    const d = b.maxZ - b.minZ;
    return html`<svg viewBox="${b.minX - 1} ${b.minZ - 1} ${w + 2} ${d + 2}" preserveAspectRatio="xMidYMid slice">
      <rect x=${b.minX - 50} y=${b.minZ - 50} width=${w + 100} height=${d + 100} fill="#0b0b0f"></rect>
      ${layout.rooms.map(
        (r) => svg`<rect x=${r.x} y=${r.z} width=${r.w} height=${r.d} fill=${surfaceBaseColor(r.floor)} stroke=${accent} stroke-width="0.15" opacity="0.92"></rect>
          ${r.furniture.map((f) => {
            const { hx, hz } = footprintHalfExtents(f.type, f.rot, f.scale ?? 1);
            return svg`<rect x=${r.x + f.x - hx} y=${r.z + f.z - hz} width=${hx * 2} height=${hz * 2} fill="rgba(0,0,0,.35)"></rect>`;
          })}`,
      )}
    </svg>`;
  }

  // ── render ────────────────────────────────────────────────────────────────
  render() {
    if (!this.store) return html`<div class="body"><div class="empty">Loading office…</div></div>`;
    void this.rev;
    const s = this.store;
    const tabs: Array<[Tab, string, TemplateResult]> = [
      ["presets", "Presets", icons.layoutGrid],
      ["rooms", "Rooms", editorIcons.door],
      ["furniture", "Furniture", editorIcons.sofa],
      ["agents", "Agents", icons.users],
      ["scene", "Scene", editorIcons.mountain],
    ];
    return html`
      <header>
        <div class="title">
          <small>Office designer</small>
          <input aria-label="Layout name" .value=${this.L.name} @change=${(e: Event) => s.rename((e.target as HTMLInputElement).value)} />
        </div>
        <span class="dirty ${s.dirty ? "" : "saved"}" data-testid="dirty">${s.dirty ? "Unsaved" : "Saved"}</span>
      </header>
      <div class="actions">
        <button class="icon" title=${s.undoLabel ? `Undo ${s.undoLabel}` : "Undo"} aria-label="Undo" ?disabled=${!s.canUndo} @click=${() => s.undo()}>${editorIcons.undo}</button>
        <button class="icon" title=${s.redoLabel ? `Redo ${s.redoLabel}` : "Redo"} aria-label="Redo" ?disabled=${!s.canRedo} @click=${() => s.redo()}>${editorIcons.redo}</button>
        <span class="grow"></span>
        <button title="Save as a new layout" ?disabled=${this.busy} @click=${() => this.save(false, true)}>${icons.copy} Save copy</button>
        <button title="Save" ?disabled=${this.busy || !s.dirty} @click=${() => this.save(false)}>${icons.save} Save</button>
        <button class="gold" title="Save and make this the live office" ?disabled=${this.busy} @click=${() => this.activate()}>${icons.check} Activate</button>
      </div>
      <nav role="tablist">
        ${tabs.map(
          ([id, label, icon]) => html`<button role="tab" aria-selected=${this.tab === id} class=${this.tab === id ? "active" : ""} @click=${() => (this.tab = id)}>${icon}<span>${label}</span></button>`,
        )}
      </nav>
      <div class="body">
        ${this.tab === "presets" ? this.renderPresets() : nothing}
        ${this.tab === "rooms" ? this.renderRooms() : nothing}
        ${this.tab === "furniture" ? this.renderFurniture() : nothing}
        ${this.tab === "agents" ? this.renderAgents() : nothing}
        ${this.tab === "scene" ? this.renderScene() : nothing}
      </div>
      ${this.toast ? html`<div class="toast ${this.toast.err ? "err" : ""}" role="status">${this.toast.msg}</div>` : nothing}
    `;
  }

  // ── Presets ───────────────────────────────────────────────────────────────
  private renderPresets() {
    const agents = this.agentsList().map((a) => ({ id: a.id, name: a.name }));
    return html`
      <h3>Choose a style</h3>
      <div class="gallery">
        ${PRESETS.map(
          (p) => html`<button
            class="preset ${this.L.preset === p.id ? "current" : ""}"
            @click=${() => {
              this.store!.applyPreset(p.id as OfficePresetId, agents);
              this.selRoom = this.L.rooms[0]?.id ?? null;
              this.flash(`${p.name} applied — undo anytime`);
            }}
          >
            <div class="thumb">
              ${this.miniPlan(p, p.accent)}
              ${THUMBS[p.id] ? html`<img alt="" src=${THUMBS[p.id]} loading="lazy" @error=${(e: Event) => ((e.target as HTMLElement).style.display = "none")} />` : nothing}
            </div>
            ${this.L.preset === p.id ? html`<span class="badge">Current</span>` : nothing}
            <div class="meta"><b>${p.name}</b><span>${p.tagline}</span></div>
          </button>`,
        )}
      </div>
      <h3>About presets</h3>
      <div class="card" style="color:var(--ed-dim);font-size:12px">
        A preset replaces rooms and furniture but keeps every agent's look. Then tweak anything in Rooms, Furniture, Agents and Scene, and Save.
      </div>
    `;
  }

  // ── Rooms ─────────────────────────────────────────────────────────────────
  private planPoint(e: PointerEvent): { x: number; z: number } {
    const el = e.currentTarget as SVGSVGElement;
    const svgEl = (el.ownerSVGElement ?? el) as SVGSVGElement;
    const pt = svgEl.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const m = svgEl.getScreenCTM();
    const p = m ? pt.matrixTransform(m.inverse()) : pt;
    return { x: p.x, z: p.y };
  }

  private startDrag(e: PointerEvent, mode: "move" | "resize" | "furn", id: string, fid?: string) {
    e.stopPropagation();
    const svgEl = (e.currentTarget as SVGElement).ownerSVGElement!;
    svgEl.setPointerCapture(e.pointerId);
    const p = this.planPoint(e);
    const r = this.store!.room(id)!;
    const f = fid ? r.furniture.find((x) => x.id === fid) : undefined;
    this.drag = { mode, id, fid, ox: p.x, oz: p.z, start: f ? { x: f.x, z: f.z, w: 0, d: 0 } : { x: r.x, z: r.z, w: r.w, d: r.d }, key: `drag-${Date.now()}` };
    if (mode === "furn") this.selFurniture = fid ?? null;
    else this.selRoom = id;
  }

  private onPlanMove(e: PointerEvent) {
    if (!this.drag || !this.store) return;
    const p = this.planPoint(e);
    const dx = p.x - this.drag.ox;
    const dz = p.z - this.drag.oz;
    const { mode, id, fid, start, key } = this.drag;
    if (mode === "move") this.store.setRoomRect(id, { x: start.x + dx, z: start.z + dz }, key);
    else if (mode === "resize") this.store.setRoomRect(id, { w: start.w + dx, d: start.d + dz }, key);
    else if (fid) this.store.updateFurniture(id, fid, { x: start.x + dx, z: start.z + dz }, key);
  }

  private endDrag() {
    if (this.drag?.mode !== "furn" && this.drag) currentScene().focusRoom(this.drag.id);
    this.drag = null;
  }

  private renderPlan(focusRoom?: OfficeRoomExt) {
    const L = this.L;
    const b = focusRoom ? { minX: focusRoom.x, minZ: focusRoom.z, maxX: focusRoom.x + focusRoom.w, maxZ: focusRoom.z + focusRoom.d } : layoutBounds(L);
    const pad = focusRoom ? 0.6 : 1.5;
    const w = b.maxX - b.minX + pad * 2;
    const d = b.maxZ - b.minZ + pad * 2;
    const vb = `${b.minX - pad} ${b.minZ - pad} ${w} ${d}`;
    const hs = Math.max(w, d) / 34;
    const gold = "#c9a24a";
    return html`<svg
      class="plan"
      viewBox=${vb}
      style="aspect-ratio:${w}/${d};max-height:${focusRoom ? 300 : 340}px"
      @pointermove=${(e: PointerEvent) => this.onPlanMove(e)}
      @pointerup=${() => this.endDrag()}
      @pointercancel=${() => this.endDrag()}
      @dragover=${(e: DragEvent) => e.preventDefault()}
      @drop=${(e: DragEvent) => this.onCatalogDrop(e)}
    >
      <defs>
        <pattern id="g" width="1" height="1" patternUnits="userSpaceOnUse"><path d="M1 0H0V1" fill="none" stroke="rgba(255,255,255,.05)" stroke-width="0.03" /></pattern>
      </defs>
      <rect x=${b.minX - pad} y=${b.minZ - pad} width=${w} height=${d} fill="url(#g)"></rect>
      ${L.rooms
        .filter((r) => !focusRoom || r.id === focusRoom.id)
        .map((r) => {
          const sel = r.id === this.selRoom;
          return svg`<g>
            <rect class="room" x=${r.x} y=${r.z} width=${r.w} height=${r.d} rx="0.12"
              fill=${surfaceBaseColor(r.floor)} fill-opacity=${sel ? 0.85 : 0.6}
              stroke=${sel ? gold : "rgba(255,255,255,.25)"} stroke-width=${sel ? hs * 0.35 : hs * 0.15}
              @pointerdown=${(e: PointerEvent) => (focusRoom ? (this.selFurniture = null) : this.startDrag(e, "move", r.id))}></rect>
            ${r.furniture.map((f) => {
              const { hx, hz } = footprintHalfExtents(f.type, f.rot, f.scale ?? 1);
              const fs = f.id === this.selFurniture;
              return svg`<rect class=${focusRoom ? "furn" : ""} x=${r.x + f.x - hx} y=${r.z + f.z - hz} width=${hx * 2} height=${hz * 2} rx="0.05"
                fill=${fs ? "rgba(201,162,74,.75)" : focusRoom ? "rgba(243,237,225,.16)" : "rgba(10,10,14,.55)"} stroke=${fs ? "#fff" : focusRoom ? "rgba(231,194,122,.55)" : "rgba(255,255,255,.18)"} stroke-width=${hs * 0.08}
                pointer-events=${focusRoom ? "all" : "none"}
                @pointerdown=${(e: PointerEvent) => focusRoom && this.startDrag(e, "furn", r.id, f.id)}></rect>`;
            })}
            ${!focusRoom ? svg`<text x=${r.x + r.w / 2} y=${r.z + r.d / 2} fill="#f3ede1" font-size=${Math.min(r.w, r.d) / 5 > hs * 1.6 ? hs * 1.6 : Math.max(hs, Math.min(r.w, r.d) / 5)} text-anchor="middle" dominant-baseline="middle" pointer-events="none" style="paint-order:stroke" stroke="rgba(0,0,0,.6)" stroke-width=${hs * 0.25}>${r.name}</text>` : nothing}
            ${sel && !focusRoom ? svg`<rect class="handle" x=${r.x + r.w - hs} y=${r.z + r.d - hs} width=${hs * 2} height=${hs * 2} rx=${hs * 0.4} fill=${gold} stroke="#111" stroke-width=${hs * 0.15} @pointerdown=${(e: PointerEvent) => this.startDrag(e, "resize", r.id)}></rect>
              <circle cx=${r.x} cy=${r.z} r=${hs * 0.7} fill=${gold} pointer-events="none"></circle>` : nothing}
          </g>`;
        })}
    </svg>`;
  }

  private renderRooms() {
    const s = this.store!;
    const r = this.selRoom ? s.room(this.selRoom) : undefined;
    return html`
      <div class="inline" style="justify-content:space-between;margin-bottom:10px">
        <h3 style="margin:0">Floor plan</h3>
        <div class="inline">
          ${this.renderSnap()}
          <button @click=${() => (this.selRoom = s.addRoom("custom"))}>${icons.plus} Add room</button>
        </div>
      </div>
      ${this.renderPlan()}
      <div class="list" style="margin-top:10px">
        ${this.L.rooms.map(
          (x) => html`<button class="row ${x.id === this.selRoom ? "sel" : ""}" @click=${() => {
            this.selRoom = x.id;
            currentScene().focusRoom(x.id);
          }}>
            <span class="sw" style="background:${surfaceBaseColor(x.floor)}"></span>
            <span class="grow">${x.name}</span>
            <span class="dim">${x.kind} · ${x.w}×${x.d} m · ${x.assignedAgentIds.length}</span>
          </button>`,
        )}
      </div>
      ${r ? this.renderRoomInspector(r) : nothing}
    `;
  }

  private renderSnap() {
    const s = this.store!;
    return html`<label class="inline" title="Snap grid" style="gap:4px;color:var(--ed-dim)">${editorIcons.magnet}
      <select style="width:auto;min-height:30px" aria-label="Snap grid" @change=${(e: Event) => {
        s.snapStep = Number((e.target as HTMLSelectElement).value);
        this.rev++;
      }}>
        ${SNAP_STEPS.map((v) => html`<option value=${v} ?selected=${s.snapStep === v}>${v ? `${v} m` : "Off"}</option>`)}
      </select></label>`;
  }

  private renderRoomInspector(r: OfficeRoomExt) {
    const s = this.store!;
    const num = (k: "x" | "z" | "w" | "d", label: string) =>
      html`<label class="f">${label}<input type="number" step="0.5" .value=${String(r[k])} @change=${(e: Event) => {
        if (!s.setRoomRect(r.id, { [k]: Number((e.target as HTMLInputElement).value) })) {
          this.flash("That would overlap another room", true);
          this.rev++;
        }
      }} /></label>`;
    return html`<div class="card">
      <div class="grid2">
        <label class="f">Name<input .value=${r.name} @change=${(e: Event) => s.updateRoom(r.id, { name: (e.target as HTMLInputElement).value })} /></label>
        <label class="f">Kind<select @change=${(e: Event) => s.updateRoom(r.id, { kind: (e.target as HTMLSelectElement).value as RoomKind })}>
          ${ROOM_KINDS.map((k) => html`<option value=${k} ?selected=${k === r.kind}>${k}</option>`)}
        </select></label>
      </div>
      <div class="grid4" style="margin-top:8px">${num("x", "X")}${num("z", "Z")}${num("w", "Width")}${num("d", "Depth")}</div>
      <h3>Floor</h3>
      <div class="swatches">${SURFACES.filter((x) => x.use !== "wall").map(
        (x) => html`<button class="swatch ${r.floor === x.key ? "on" : ""}" title=${x.label} aria-label=${`Floor ${x.label}`} style="background:linear-gradient(135deg, ${x.base}, ${x.accent})" @click=${() => s.updateRoom(r.id, { floor: x.key })}></button>`,
      )}</div>
      <h3>Walls</h3>
      <div class="swatches">${SURFACES.filter((x) => x.use !== "floor").map(
        (x) => html`<button class="swatch ${r.wall === x.key ? "on" : ""}" title=${x.label} aria-label=${`Wall ${x.label}`} style="background:linear-gradient(135deg, ${x.base}, ${x.accent})" @click=${() => s.updateRoom(r.id, { wall: x.key })}></button>`,
      )}</div>
      <div class="inline" style="margin-top:12px">
        <button class=${r.glassWalls && !r.openAir ? "on" : ""} @click=${() => s.updateRoom(r.id, { glassWalls: !r.glassWalls, openAir: false })}>${icons.eye} Glass walls</button>
        <button class=${r.openAir ? "on" : ""} @click=${() => s.updateRoom(r.id, { openAir: !r.openAir, glassWalls: !r.openAir || r.glassWalls })}>${editorIcons.sun} Open air</button>
      </div>
      <div class="inline" style="margin-top:12px">
        <button @click=${() => (this.selRoom = s.duplicateRoom(r.id))}>${icons.copy} Duplicate</button>
        <button @click=${() => currentScene().focusRoom(r.id)}>${icons.search} Focus</button>
        <span style="flex:1"></span>
        <button class="danger" @click=${() => {
          s.removeRoom(r.id);
          this.selRoom = this.L.rooms[0]?.id ?? null;
        }}>${icons.trash} Delete</button>
      </div>
    </div>`;
  }

  // ── Furniture ─────────────────────────────────────────────────────────────
  private onCatalogDrop(e: DragEvent) {
    const type = e.dataTransfer?.getData("text/office-furniture");
    if (!type || !this.store) return;
    e.preventDefault();
    const svgEl = e.currentTarget as SVGSVGElement;
    const pt = svgEl.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const m = svgEl.getScreenCTM();
    const p = m ? pt.matrixTransform(m.inverse()) : pt;
    const roomId = currentScene().getRoomAt(p.x, p.y) ?? this.L.rooms.find((r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.z && p.y <= r.z + r.d)?.id ?? this.selRoom;
    const r = roomId ? this.store.room(roomId) : undefined;
    if (!r) return;
    this.selRoom = r.id;
    this.selFurniture = this.store.addFurniture(r.id, type, { x: p.x - r.x, z: p.y - r.z });
  }

  private renderFurniture() {
    const s = this.store!;
    const r = this.selRoom ? s.room(this.selRoom) : undefined;
    const q = this.query.trim().toLowerCase();
    const items = FURNITURE_CATALOG.filter((c) => (this.category === "all" || c.category === this.category) && (!q || c.label.toLowerCase().includes(q) || c.type.includes(q)));
    const f = r?.furniture.find((x) => x.id === this.selFurniture);
    return html`
      <div class="grid2" style="margin-bottom:10px">
        <label class="f">Room<select @change=${(e: Event) => {
          this.selRoom = (e.target as HTMLSelectElement).value;
          this.selFurniture = null;
          currentScene().focusRoom(this.selRoom);
        }}>${this.L.rooms.map((x) => html`<option value=${x.id} ?selected=${x.id === this.selRoom}>${x.name}</option>`)}</select></label>
        <label class="f">Snap${this.renderSnap()}</label>
      </div>
      ${r ? this.renderPlan(r) : html`<div class="empty">Add a room first.</div>`}
      ${f && r ? this.renderFurnitureInspector(r, f) : r ? html`<div class="card" style="color:var(--ed-dim);font-size:12px">Click a piece in the office or the plan to move, rotate or delete it. Click or drag one from the catalog to place it in <b style="color:var(--ed-ink)">${r.name}</b>.</div>` : nothing}
      <h3>Catalog</h3>
      <div class="inline" style="margin-bottom:8px">
        <input placeholder="Search furniture" aria-label="Search furniture" .value=${this.query} @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)} />
      </div>
      <div class="chips" style="margin-bottom:10px">${CATEGORIES.map((c) => html`<button class="chip ${this.category === c ? "on" : ""}" @click=${() => (this.category = c)}>${c}</button>`)}</div>
      <div class="catalog">
        ${items.map(
          (c) => html`<button class="cat-item" draggable="true" title=${`Place ${c.label}`}
            @dragstart=${(e: DragEvent) => e.dataTransfer?.setData("text/office-furniture", c.type)}
            @click=${() => {
              if (!r) return;
              this.selFurniture = s.addFurniture(r.id, c.type);
            }}>
            <span>${c.label}</span><small>${c.theme === "common" ? c.category : c.theme} · ${c.w}×${c.d} m</small>
          </button>`,
        )}
      </div>
    `;
  }

  private renderFurnitureInspector(r: OfficeRoomExt, f: OfficeRoomExt["furniture"][number]) {
    const s = this.store!;
    const step = Math.PI / 12;
    return html`<div class="card">
      <div class="inline" style="justify-content:space-between"><b>${catalogEntry(f.type)?.label ?? f.type}</b><span class="dim" style="color:var(--ed-dim);font-size:12px">${deg(f.rot)}°</span></div>
      <div class="grid4" style="margin-top:8px">
        <label class="f">X<input type="number" step="0.25" .value=${String(f.x)} @change=${(e: Event) => s.updateFurniture(r.id, f.id, { x: Number((e.target as HTMLInputElement).value) })} /></label>
        <label class="f">Z<input type="number" step="0.25" .value=${String(f.z)} @change=${(e: Event) => s.updateFurniture(r.id, f.id, { z: Number((e.target as HTMLInputElement).value) })} /></label>
        <label class="f">Scale<input type="number" step="0.1" min="0.3" max="3" .value=${String(f.scale ?? 1)} @change=${(e: Event) => s.updateFurniture(r.id, f.id, { scale: Math.min(3, Math.max(0.3, Number((e.target as HTMLInputElement).value))) })} /></label>
        <label class="f">Colour<input type="color" .value=${f.color && f.color.startsWith("#") && f.color.length === 7 ? f.color : "#c9a24a"} @change=${(e: Event) => s.updateFurniture(r.id, f.id, { color: (e.target as HTMLInputElement).value })} /></label>
      </div>
      <div class="inline" style="margin-top:10px">
        <button class="icon" title="Rotate left 15°" aria-label="Rotate left" @click=${() => s.rotateFurniture(r.id, f.id, -step)}>${editorIcons.rotateCcw}</button>
        <button class="icon" title="Rotate right 15°" aria-label="Rotate right" @click=${() => s.rotateFurniture(r.id, f.id, step)}>${editorIcons.rotateCw}</button>
        <button title="Turn 90°" @click=${() => s.rotateFurniture(r.id, f.id, Math.PI / 2)}>90°</button>
        ${f.color ? html`<button title="Reset colour" @click=${() => s.updateFurniture(r.id, f.id, { color: "" })}>${icons.refresh} Colour</button>` : nothing}
        <button class="icon" title="Duplicate (D)" aria-label="Duplicate" @click=${() => this.act("duplicate")}>${icons.copy}</button>
        <span style="flex:1"></span>
        <button class="danger" @click=${() => this.act("delete")}>${icons.trash} Delete</button>
      </div>
    </div>`;
  }

  // ── Agents ────────────────────────────────────────────────────────────────
  private async uploadAgentImage(agentId: string, file: File) {
    if (!this.rpc) return this.flash("Not connected", true);
    this.busy = true;
    try {
      const dataBase64 = await new Promise<string>((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(String(fr.result).split(",")[1] ?? "");
        fr.onerror = () => rej(fr.error);
        fr.readAsDataURL(file);
      });
      const { url } = await this.rpc.assetUpload({ kind: "agent-image", agentId, filename: file.name, dataBase64, mime: file.type || "image/png" });
      this.store!.updateAgent(agentId, { imageUrl: url });
      this.flash("Image uploaded");
    } catch (err) {
      this.flash(`Upload failed: ${(err as Error)?.message ?? err}`, true);
    } finally {
      this.busy = false;
    }
  }

  private async generateAgentImage(agentId: string) {
    if (!this.rpc) return this.flash("Not connected", true);
    const skin = this.store!.skin(agentId);
    const prompt = this.genPrompt.trim() || `${skin?.displayName ?? agentId}, stylised 3D office character portrait, ${skin?.outfit ?? "suit"}, premium dark gold lighting`;
    this.busy = true;
    this.flash("Generating with FlyPic…");
    try {
      const { url } = await this.rpc.assetGenerate({ kind: "agent-image", agentId, prompt, style: getPreset(this.L.preset)?.name });
      if (url) this.store!.updateAgent(agentId, { imageUrl: url });
      this.flash(url ? "New portrait ready" : "FlyPic returned no image", !url);
    } catch (err) {
      this.flash(`Generate failed: ${(err as Error)?.message ?? err}`, true);
    } finally {
      this.busy = false;
    }
  }

  private renderAgents() {
    const list = this.agentsList();
    if (!list.length) return html`<div class="empty">No agents yet. Agents you create appear here automatically.</div>`;
    const sel = this.selAgent ?? list[0].id;
    return html`
      <div class="list">
        ${list.map((a) => {
          const sk = this.store!.skin(a.id);
          const room = this.store!.roomOfAgent(a.id);
          return html`<button class="row ${a.id === sel ? "sel" : ""}" @click=${() => {
            this.selAgent = a.id;
            currentScene().focusAgent(a.id);
          }}>
            <span class="avatar" style="width:30px;height:30px;border-radius:9px;background:${sk?.bodyColor ?? "#555"};color:${inkOn(sk?.bodyColor ?? "#555555")}">${sk?.imageUrl ? html`<img alt="" src=${sk.imageUrl} />` : (sk?.displayName ?? a.name).slice(0, 1).toUpperCase()}</span>
            <span class="grow">${sk?.displayName ?? a.name}</span>
            <span class="dim">${room ? this.store!.room(room)?.name : "Not seated"}</span>
          </button>`;
        })}
      </div>
      ${this.renderAgentInspector(sel, list.find((a) => a.id === sel)?.name ?? sel)}
    `;
  }

  private renderAgentInspector(agentId: string, fallbackName: string) {
    const s = this.store!;
    const sk: AgentSkin = s.skin(agentId) ?? { agentId, bodyColor: "#c9a24a", outfit: "casual", accessory: "none" };
    const key = `agent-${agentId}`;
    const pickerDefined = typeof customElements !== "undefined" && !!customElements.get("office-asset-picker");
    return html`<div class="card">
      <div class="agent">
        <span class="avatar" style="background:${sk.bodyColor};color:${inkOn(sk.bodyColor)}">${sk.imageUrl ? html`<img alt="" src=${sk.imageUrl} />` : (sk.displayName ?? fallbackName).slice(0, 1).toUpperCase()}</span>
        <label class="f" style="flex:1">Display name<input .value=${sk.displayName ?? fallbackName} @change=${(e: Event) => s.updateAgent(agentId, { displayName: (e.target as HTMLInputElement).value })} /></label>
      </div>
      <h3>Body colour</h3>
      <div class="swatches">
        ${BODY_SWATCHES.map((c) => html`<button class="swatch ${sk.bodyColor === c ? "on" : ""}" aria-label=${`Body ${c}`} style="background:${c}" @click=${() => s.updateAgent(agentId, { bodyColor: c })}></button>`)}
        <input type="color" aria-label="Custom body colour" .value=${sk.bodyColor} @input=${(e: Event) => s.updateAgent(agentId, { bodyColor: (e.target as HTMLInputElement).value }, key)} />
      </div>
      <h3>Outfit</h3>
      <div class="chips">${OUTFITS.map((o) => html`<button class="chip ${sk.outfit === o ? "on" : ""}" @click=${() => s.updateAgent(agentId, { outfit: o })}>${o}</button>`)}</div>
      <div class="grid2" style="margin-top:12px">
        <label class="f">Hair<input type="color" .value=${sk.hair ?? "#2b1a10"} @input=${(e: Event) => s.updateAgent(agentId, { hair: (e.target as HTMLInputElement).value }, `${key}-hair`)} /></label>
        <label class="f">Room<select @change=${(e: Event) => s.assignAgent(agentId, (e.target as HTMLSelectElement).value || null)}>
          <option value="">Not seated</option>
          ${this.L.rooms.map((r) => html`<option value=${r.id} ?selected=${s.roomOfAgent(agentId) === r.id}>${r.name}</option>`)}
        </select></label>
      </div>
      <h3>Accessory</h3>
      <div class="chips">${ACCESSORIES.map((a) => html`<button class="chip ${(sk.accessory ?? "none") === a ? "on" : ""}" @click=${() => s.updateAgent(agentId, { accessory: a })}>${a}</button>`)}</div>
      <h3>Image</h3>
      ${pickerDefined
        ? html`<office-asset-picker kind="agent-image" .agentId=${agentId} agentId=${agentId} @asset-selected=${(e: CustomEvent<{ url: string }>) => s.updateAgent(agentId, { imageUrl: e.detail.url })}></office-asset-picker>`
        : html`<div class="inline">
              <label class="btn" style="cursor:pointer">${icons.upload} Upload<input type="file" accept="image/*" hidden @change=${(e: Event) => {
                const file = (e.target as HTMLInputElement).files?.[0];
                if (file) void this.uploadAgentImage(agentId, file);
              }} /></label>
              <button ?disabled=${this.busy} @click=${() => this.generateAgentImage(agentId)}>${icons.sparkles} Generate</button>
              ${sk.imageUrl ? html`<button class="danger" @click=${() => s.updateAgent(agentId, { imageUrl: "" })}>${icons.x} Remove</button>` : nothing}
            </div>
            <input style="margin-top:8px" placeholder="FlyPic prompt (optional)" .value=${this.genPrompt} @input=${(e: Event) => (this.genPrompt = (e.target as HTMLInputElement).value)} />`}
    </div>`;
  }

  // ── Scene ─────────────────────────────────────────────────────────────────
  private renderScene() {
    const s = this.store!;
    const modes: Array<[LightingMode, string, TemplateResult]> = [
      ["day", "Day", editorIcons.sun],
      ["sunset", "Sunset", editorIcons.sunset],
      ["night", "Night", editorIcons.moon],
    ];
    const pickerDefined = typeof customElements !== "undefined" && !!customElements.get("office-asset-picker");
    return html`
      <h3>Lighting</h3>
      <div class="segmented">${modes.map(
        ([m, label, icon]) => html`<button class=${this.L.lighting === m ? "on" : ""} @click=${() => {
          s.setLighting(m);
          currentScene().setLighting(m);
        }}>${icon}<span>${label}</span></button>`,
      )}</div>
      <h3>Exterior</h3>
      <div class="chips">${EXTERIORS.map((x) => html`<button class="chip ${this.L.exterior === x ? "on" : ""}" @click=${() => s.setExterior(x)}>${x}</button>`)}</div>
      <h3>Backdrop image</h3>
      ${this.L.backgroundUrl ? html`<img class="bg-preview" alt="Backdrop" src=${this.L.backgroundUrl} />` : html`<div class="empty">No custom backdrop — the exterior is drawn in 3D.</div>`}
      <div class="inline" style="margin-top:8px">
        ${pickerDefined
          ? html`<office-asset-picker kind="background" @asset-selected=${(e: CustomEvent<{ url: string }>) => s.setBackground(e.detail.url)}></office-asset-picker>`
          : html`<input placeholder="Image URL" aria-label="Backdrop URL" @change=${(e: Event) => s.setBackground((e.target as HTMLInputElement).value.trim() || undefined)} />`}
        ${this.L.backgroundUrl ? html`<button class="danger" @click=${() => s.setBackground(undefined)}>${icons.x} Clear</button>` : nothing}
      </div>
      <h3>Layout health</h3>
      ${this.renderHealth()}
    `;
  }

  private renderHealth() {
    const issues = validateLayout(this.L);
    if (!issues.length) return html`<div class="card" style="color:#86efac;font-size:12px">${icons.checkCircle} All rooms and furniture fit.</div>`;
    return html`<div class="card" style="font-size:12px">${issues.slice(0, 6).map((i) => html`<div style="color:${i.level === "error" ? "#fca5a5" : "var(--ed-dim)"}">${i.message}</div>`)}</div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "office-editor": OfficeEditor;
  }
}
