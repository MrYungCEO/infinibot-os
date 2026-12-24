/**
 * <ib-flow-builder> — node-based flow builder (InfiniBot control UI + KinglyVault embed).
 *
 * Talks ONLY to a FlowHost (src/shared/flows/host.ts) passed as `.host`, so
 * the same element runs on the gateway (gateway-host.ts) and inside
 * KinglyVault (relay host). Everything is in shadow DOM; no global CSS.
 *
 * Canvas mechanics follow <ib-workflow-builder>: absolutely positioned node
 * divs + an SVG link overlay, pointer drag to move, drag from a node's output
 * dot to another node to link them. Adds pan (drag empty space), zoom, Tidy.
 *
 * Events (bubbles + composed): `flow-saved` {flow}, `flow-run-finished` {run},
 * `flow-file-downloaded` {fileId, runId}.
 */
import { LitElement, html, nothing, svg, type PropertyValues } from "lit";
import { property, query, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { FLOW_CATEGORY_LABEL, FLOW_NODE_SPECS, FLOW_NODE_SPEC_BY_TYPE, isRiskyNode, type FlowField, type FlowNodeSpec } from "../../../../../src/shared/flows/catalog.js";
import { emptyGraph, isTriggerType, removeEdgeFrom, removeNodeFrom, sanitizeGraph, validateFlowGraph } from "../../../../../src/shared/flows/graph.js";
import {
  FLOW_HOOK_HEADERS,
  flowHookSigningString,
  type FlowDoc,
  type FlowFileEntry,
  type FlowHookLogEntry,
  type FlowHost,
  type FlowHostCapabilities,
  type FlowRunSummary,
  type FlowTriggerState,
} from "../../../../../src/shared/flows/host.js";
import type { FlowGraph, FlowIssue, FlowNode, FlowNodeCategory, FlowNodeRunStatus, FlowNodeType } from "../../../../../src/shared/flows/types.js";
import { FLOW_INPUT_MIME, FLOW_LIMITS } from "../../../../../src/shared/flows/types.js";
import {
  CATEGORY_COLOR,
  FLOW_INPUT_ACCEPT,
  NODE_H,
  NODE_STATUS_TEXT,
  NODE_W,
  PORT_LABEL,
  RUN_STATUS_TEXT,
  checkUpload,
  curlExample,
  edgeShapes,
  fieldVisible,
  fitView,
  formatBytes,
  formatDuration,
  formatWhen,
  hasInput,
  isTerminal,
  isValidSecretName,
  makeNode,
  moveNode,
  nodeAt,
  nodeStatusMap,
  outPortPos,
  outputsOf,
  patchConfig,
  quickAdd,
  randomNonce,
  runTone,
  slugify,
  tidyLayout,
  toHex,
  toWorld,
  tryConnect,
  zoomAt,
  type View,
} from "./flow-builder-logic.js";
import { P, ico } from "./flow-builder-icons.js";
import { flowBuilderStyles } from "./flow-builder-styles.js";
import { previewRunSummary, simulateFlow, type SimOutputFile } from "./simulate.js";

export const FLOW_BUILDER_TAG = "ib-flow-builder";
const NODE_MIME = "application/x-ib-flow-node";
const POLL_MS = 1500;
const NARROW_PX = 760;

export interface FlowTemplate {
  name: string;
  graph: FlowGraph;
  templateKey: string;
}

type Tab = "triggers" | "runs" | "files";
type AnyRun = FlowRunSummary & { preview?: boolean };
type Drag =
  | { kind: "move"; nodeId: string; dx: number; dy: number; sx: number; sy: number; moved: boolean; pid: number }
  | { kind: "connect"; fromId: string; port: string; x: number; y: number; pid: number }
  | { kind: "pan"; sx: number; sy: number; vx: number; vy: number; moved: boolean; pid: number }
  | { kind: "palette"; type: FlowNodeType; cx: number; cy: number; sx: number; sy: number; moved: boolean; pid: number };

const OFFLINE_CAPS: FlowHostCapabilities = { live: false, files: false, webhookLog: false };

function errText(err: unknown): string {
  return String((err as Error)?.message ?? err).replace(/^Error:\s*/, "");
}

/** Defines a custom element once (KV may load the bundle twice). */
function defineOnce(tag: string) {
  return (cls: CustomElementConstructor) => {
    if (typeof customElements !== "undefined" && !customElements.get(tag)) customElements.define(tag, cls);
  };
}

@defineOnce(FLOW_BUILDER_TAG)
export class FlowBuilder extends LitElement {
  static styles = flowBuilderStyles;

  @property({ attribute: false }) host: FlowHost | null = null;
  /** Attribute `flowid` (HTML is case-insensitive) or property `.flowId`. */
  @property() flowId?: string;
  @property({ attribute: false }) template?: FlowTemplate;
  @property({ type: Boolean, reflect: true }) compact = false;
  @property({ type: Boolean, reflect: true }) readonly = false;

  @state() private caps: FlowHostCapabilities = OFFLINE_CAPS;
  @state() private graph: FlowGraph = emptyGraph();
  @state() private name = "My flow";
  @state() private doc: FlowDoc | null = null;
  @state() private currentId: string | null = null;
  @state() private dirty = false;
  @state() private saving = false;
  @state() private running = false;
  @state() private loading = false;
  @state() private loadError: string | null = null;
  @state() private templateOffer = false;
  @state() private selectedNode: string | null = null;
  @state() private selectedEdge: string | null = null;
  @state() private drag: Drag | null = null;
  @state() private livePos: { id: string; x: number; y: number } | null = null;
  @state() private dropHint: string | null = null;
  @state() private canvasDrop = false;
  @state() private view: View = { x: 0, y: 0, zoom: 1 };
  @state() private statuses = new Map<string, FlowNodeRunStatus>();
  @state() private activeRun: AnyRun | null = null;
  @state() private tab: Tab = "runs";
  @state() private runs: FlowRunSummary[] = [];
  @state() private previewRuns: AnyRun[] = [];
  @state() private openRunId: string | null = null;
  @state() private files: FlowFileEntry[] = [];
  @state() private uploading = false;
  @state() private fileError: string | null = null;
  @state() private secrets = new Map<string, { secret: string; hookUrl: string }>();
  @state() private hookUrls = new Map<string, string>();
  @state() private testBody = '{"hello":"world"}';
  @state() private testResult = new Map<string, { ok: boolean; text: string }>();
  @state() private hookLogs = new Map<string, FlowHookLogEntry[]>();
  @state() private sheet: "palette" | "inspector" | null = null;
  @state() private narrow = false;
  @state() private notice: { text: string; tone: "ok" | "err" } | null = null;
  @state() private jsonDrafts = new Map<string, { text: string; error: string | null }>();
  @state() private serverIssues: FlowIssue[] = [];

  @query(".fb-canvas") private canvas?: HTMLElement;
  @query(".fb-import") private importInput?: HTMLInputElement;
  @query(".fb-upload") private uploadInput?: HTMLInputElement;

  private previewFiles = new Map<string, SimOutputFile>();
  private pollTimer: number | null = null;
  private pollToken = 0;
  private noticeTimer: number | null = null;
  private ro: ResizeObserver | null = null;
  private needFit = true;
  private loadSeq = 0;
  private suppressClick = false;
  /** Scrim closes only on a press that STARTED on it (ignores the ghost click after a tap opens a sheet). */
  private scrimArmed = false;

  connectedCallback(): void {
    super.connectedCallback();
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect.width ?? this.clientWidth;
        const narrow = w > 0 && w < NARROW_PX;
        if (narrow !== this.narrow) {
          this.narrow = narrow;
          this.needFit = true;
        }
      });
      this.ro.observe(this);
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ro?.disconnect();
    this.stopPolling();
    if (this.noticeTimer) window.clearTimeout(this.noticeTimer);
  }

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has("host")) this.caps = this.host?.capabilities() ?? OFFLINE_CAPS;
    const flowChanged = changed.has("flowId") && this.flowId !== this.currentId;
    if (changed.has("host") || flowChanged || (changed.has("template") && !this.currentId)) void this.load();
  }

  protected updated(): void {
    if (this.needFit && this.canvas && this.canvas.clientWidth > 0) {
      this.needFit = false;
      this.fit();
    }
  }

  // ── loading ────────────────────────────────────────────────────────────

  private async load(): Promise<void> {
    const seq = ++this.loadSeq;
    const host = this.host;
    this.stopPolling();
    this.loadError = null;
    this.templateOffer = false;
    this.statuses = new Map();
    this.activeRun = null;
    try {
      if (host && this.flowId) {
        this.loading = true;
        const doc = await host.getFlow(this.flowId);
        if (seq === this.loadSeq) this.adopt(doc);
      } else if (this.template) {
        let existing: string | null = null;
        if (host) {
          this.loading = true;
          const list = await host.listFlows().catch(() => []);
          existing = list.find((f) => f.templateKey && f.templateKey === this.template?.templateKey)?.id ?? null;
        }
        if (seq !== this.loadSeq) return;
        if (existing && host) this.adopt(await host.getFlow(existing));
        else {
          this.resetTo(sanitizeGraph(this.template.graph), this.template.name);
          this.templateOffer = true;
        }
      } else if (!this.currentId) {
        const g = emptyGraph();
        g.nodes.push(makeNode("trigger.manual", { x: 40, y: 40 }));
        this.resetTo(g, "My flow");
      }
    } catch (err) {
      if (seq === this.loadSeq) this.loadError = errText(err);
    } finally {
      if (seq === this.loadSeq) this.loading = false;
    }
    if (host && this.caps.files && host.listFiles) void this.loadFiles();
  }

  private resetTo(graph: FlowGraph, name: string) {
    this.graph = graph;
    this.name = name;
    this.doc = null;
    this.currentId = null;
    this.dirty = false;
    this.runs = [];
    this.selectedNode = null;
    this.selectedEdge = null;
    this.serverIssues = [];
    this.needFit = true;
  }

  private adopt(doc: FlowDoc) {
    const sameFlow = this.currentId === doc.id;
    this.doc = doc;
    this.currentId = doc.id;
    this.graph = sanitizeGraph(doc.graph);
    this.name = doc.name;
    this.dirty = false;
    this.templateOffer = false;
    if (!sameFlow) {
      this.selectedNode = null;
      this.selectedEdge = null;
      this.needFit = true;
    }
    void this.loadRuns();
  }

  private async loadRuns() {
    if (!this.host || !this.currentId || !this.caps.live) return;
    try {
      this.runs = await this.host.listRuns(this.currentId, 20);
    } catch {
      /* runs are optional */
    }
  }

  private async loadFiles() {
    if (!this.host?.listFiles) return;
    try {
      this.files = await this.host.listFiles();
    } catch (err) {
      this.fileError = errText(err);
    }
  }

  // ── helpers ────────────────────────────────────────────────────────────

  private emit(name: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private flash(text: string, tone: "ok" | "err" = "ok") {
    this.notice = { text, tone };
    if (this.noticeTimer) window.clearTimeout(this.noticeTimer);
    this.noticeTimer = window.setTimeout(() => (this.notice = null), 3600);
  }

  private edit(next: FlowGraph) {
    if (this.readonly) return;
    this.graph = next;
    this.dirty = true;
    this.serverIssues = [];
  }

  private spec(type: string): FlowNodeSpec | undefined {
    return FLOW_NODE_SPEC_BY_TYPE[type];
  }

  private stepName(n: FlowNode): string {
    return n.label?.trim() || this.spec(n.type)?.label || n.type;
  }

  private async copy(text: string, what = "Copied") {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      this.renderRoot.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    this.flash(what);
  }

  private downloadText(name: string, text: string, mime: string) {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    this.renderRoot.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ── save / run ─────────────────────────────────────────────────────────

  private async save(): Promise<boolean> {
    if (!this.host || this.readonly) return false;
    this.saving = true;
    const snapshot = this.graph;
    try {
      const res = await this.host.saveFlow({
        id: this.currentId ?? undefined,
        name: this.name.trim() || "My flow",
        description: this.doc?.description,
        graph: snapshot,
        templateKey: this.doc?.templateKey ?? this.template?.templateKey ?? undefined,
      });
      const editedMeanwhile = this.graph !== snapshot;
      this.doc = res.flow;
      this.currentId = res.flow.id;
      this.serverIssues = res.issues ?? [];
      this.templateOffer = false;
      if (!editedMeanwhile) {
        this.graph = sanitizeGraph(res.flow.graph);
        this.dirty = false;
      }
      this.flash(`Saved (v${res.flow.version})`);
      this.emit("flow-saved", { flow: res.flow });
      return true;
    } catch (err) {
      this.flash(errText(err), "err");
      return false;
    } finally {
      this.saving = false;
    }
  }

  private testPayload(): Record<string, unknown> | undefined {
    const t = this.graph.nodes.find((n) => n.type === "trigger.manual");
    const p = t?.config.testPayload;
    return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : undefined;
  }

  private async run() {
    if (this.running) return;
    const errors = validateFlowGraph(this.graph).filter((i) => i.severity === "error");
    if (!this.caps.live || !this.host) return this.preview(errors);
    if (errors.length) {
      this.flash(errors[0].message, "err");
      if (errors[0].nodeId) this.select(errors[0].nodeId);
      return;
    }
    this.running = true;
    try {
      if ((this.dirty || !this.currentId) && !(await this.save())) return;
      const inputFileIds = this.graph.nodes
        .filter((n) => n.type === "file.input" && n.config.source === "kv_upload" && typeof n.config.kvFileId === "string" && n.config.kvFileId)
        .map((n) => String(n.config.kvFileId));
      const run = await this.host.runFlow(this.currentId!, { payload: this.testPayload(), inputFileIds: inputFileIds.length ? inputFileIds : undefined });
      this.showRun(run);
      this.tab = "runs";
      this.openRunId = run.id;
      if (isTerminal(run.status)) this.finishRun(run);
      else this.poll(run.id);
    } catch (err) {
      this.running = false;
      this.flash(errText(err), "err");
    }
  }

  private showRun(run: AnyRun) {
    this.activeRun = run;
    this.statuses = nodeStatusMap(run);
    this.runs = run.preview ? this.runs : [run, ...this.runs.filter((r) => r.id !== run.id)];
  }

  private poll(runId: string) {
    this.stopPolling();
    const token = ++this.pollToken;
    const started = Date.now();
    const tick = async () => {
      if (token !== this.pollToken || !this.host) return;
      try {
        const run = await this.host.getRun(runId);
        if (token !== this.pollToken) return;
        this.showRun(run);
        if (isTerminal(run.status)) return this.finishRun(run);
      } catch {
        /* keep polling through blips */
      }
      if (Date.now() - started > FLOW_LIMITS.maxRunMs + 60_000) {
        this.running = false;
        return;
      }
      this.pollTimer = window.setTimeout(() => void tick(), POLL_MS);
    };
    this.pollTimer = window.setTimeout(() => void tick(), POLL_MS);
  }

  private stopPolling() {
    this.pollToken++;
    if (this.pollTimer) window.clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private finishRun(run: AnyRun) {
    this.running = false;
    this.stopPolling();
    this.flash(run.status === "completed" ? "Run finished" : `Run ${RUN_STATUS_TEXT[run.status]?.toLowerCase() ?? run.status}`, run.status === "completed" ? "ok" : "err");
    this.emit("flow-run-finished", { run });
  }

  /** Local simulation (not connected). Never calls host.runFlow. */
  private async preview(errors: FlowIssue[]) {
    const blocking = errors.filter((e) => /circle|empty or broken|start step/.test(e.message));
    if (blocking.length) {
      this.flash(blocking[0].message, "err");
      return;
    }
    this.running = true;
    const res = simulateFlow(this.graph, { runId: "preview" });
    const run = previewRunSummary(this.currentId ?? "draft", res);
    // Animate through the steps so the member can see the order.
    const live = new Map<string, FlowNodeRunStatus>();
    for (const n of res.nodes) {
      live.set(n.nodeId, "running");
      this.statuses = new Map(live);
      await new Promise((r) => window.setTimeout(r, 140));
      live.set(n.nodeId, n.status);
      this.statuses = new Map(live);
    }
    for (const o of res.outputs) this.previewFiles.set(o.id, o);
    this.previewRuns = [run, ...this.previewRuns].slice(0, 5);
    this.activeRun = run;
    this.tab = "runs";
    this.openRunId = run.id;
    this.running = false;
    this.flash(res.status === "completed" ? "Preview finished" : (res.error ?? "Preview found a problem"), res.status === "completed" ? "ok" : "err");
    this.emit("flow-run-finished", { run, preview: true });
  }

  private async makeCopy() {
    if (await this.save()) this.templateOffer = false;
  }

  // ── import / export ───────────────────────────────────────────────────

  private async exportJson() {
    const body = JSON.stringify({ kind: "ib-flow", schema: this.graph.schema, name: this.name, graph: this.graph }, null, 2);
    this.downloadText(`${slugify(this.name)}.json`, body, "application/json");
    if (this.host?.exportFlowJson && this.currentId && !this.dirty) {
      try {
        const f = await this.host.exportFlowJson(this.currentId);
        if (f) {
          this.flash("Downloaded. A copy is also in your files.");
          if (this.caps.files) void this.loadFiles();
        }
      } catch {
        /* the local download already worked */
      }
    }
  }

  private async importJson(file: File) {
    if (file.size > 1024 * 1024) return this.flash("That file is too big for a flow.", "err");
    try {
      const raw = JSON.parse(await file.text()) as Record<string, unknown>;
      const graph = sanitizeGraph(raw && typeof raw === "object" && "graph" in raw ? raw.graph : raw);
      if (!graph.nodes.length) return this.flash("No steps found in that file.", "err");
      if (this.dirty && !window.confirm("Replace the steps on the canvas with the imported flow?")) return;
      this.edit(graph);
      if (typeof raw.name === "string" && raw.name.trim()) this.name = raw.name.trim().slice(0, 80);
      this.selectedNode = null;
      this.selectedEdge = null;
      this.statuses = new Map();
      this.needFit = true;
      this.flash(`Imported ${graph.nodes.length} steps. Press Save to keep them.`);
    } catch {
      this.flash("That file is not a flow (JSON).", "err");
    }
  }

  // ── canvas geometry + pointer ─────────────────────────────────────────

  private local(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.canvas?.getBoundingClientRect();
    return r ? { x: clientX - r.left, y: clientY - r.top } : { x: 0, y: 0 };
  }

  private world(clientX: number, clientY: number) {
    const p = this.local(clientX, clientY);
    return toWorld(this.view, p.x, p.y);
  }

  private fit() {
    const el = this.canvas;
    if (!el) return;
    this.view = fitView(this.graph, el.clientWidth, el.clientHeight, this.narrow ? 0.6 : 0.55);
  }

  private zoomBy(f: number) {
    const el = this.canvas;
    if (!el) return;
    this.view = zoomAt(this.view, f, el.clientWidth / 2, el.clientHeight / 2);
  }

  private select(id: string | null, openSheet = false) {
    this.selectedNode = id;
    this.selectedEdge = null;
    if (id && openSheet && this.narrow) this.sheet = "inspector";
  }

  private onCanvasPointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    const t = e.target as Element;
    if (t.closest(".fb-node, .fb-edge, .fb-zoom, .fb-fab, .fb-edgebar")) return;
    this.canvas?.setPointerCapture(e.pointerId);
    this.drag = { kind: "pan", sx: e.clientX, sy: e.clientY, vx: this.view.x, vy: this.view.y, moved: false, pid: e.pointerId };
  }

  private onNodePointerDown(e: PointerEvent, node: FlowNode) {
    if (e.button !== 0) return;
    if ((e.target as Element).closest(".fb-port--out")) return;
    e.stopPropagation();
    const p = this.world(e.clientX, e.clientY);
    this.canvas?.setPointerCapture(e.pointerId);
    this.drag = { kind: "move", nodeId: node.id, dx: p.x - node.x, dy: p.y - node.y, sx: p.x, sy: p.y, moved: false, pid: e.pointerId };
  }

  private onPortPointerDown(e: PointerEvent, node: FlowNode, port: string) {
    if (e.button !== 0 || this.readonly) return;
    e.preventDefault();
    e.stopPropagation();
    this.canvas?.setPointerCapture(e.pointerId);
    const p = this.world(e.clientX, e.clientY);
    this.drag = { kind: "connect", fromId: node.id, port, x: p.x, y: p.y, pid: e.pointerId };
  }

  private onPointerMove(e: PointerEvent) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pid) return;
    if (d.kind === "pan") {
      const dx = e.clientX - d.sx;
      const dy = e.clientY - d.sy;
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      d.moved = true;
      this.view = { ...this.view, x: d.vx + dx, y: d.vy + dy };
      return;
    }
    const p = this.world(e.clientX, e.clientY);
    if (d.kind === "move") {
      if (this.readonly) return;
      if (!d.moved && Math.hypot(p.x - d.sx, p.y - d.sy) < 4 / this.view.zoom) return;
      d.moved = true;
      this.livePos = { id: d.nodeId, x: Math.max(0, p.x - d.dx), y: Math.max(0, p.y - d.dy) };
    } else if (d.kind === "connect") {
      this.drag = { ...d, x: p.x, y: p.y };
      const over = nodeAt(this.graph, p.x, p.y, d.fromId);
      this.dropHint = over && hasInput(over.type) ? over.id : null;
    }
  }

  private onPointerUp(e: PointerEvent) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pid) return;
    this.drag = null;
    this.dropHint = null;
    if (d.kind === "pan") {
      if (!d.moved) {
        this.selectedNode = null;
        this.selectedEdge = null;
      }
      return;
    }
    if (d.kind === "move") {
      const live = this.livePos;
      this.livePos = null;
      if (!d.moved || !live) return this.select(d.nodeId, true);
      this.selectedNode = d.nodeId;
      this.selectedEdge = null;
      this.edit(moveNode(this.graph, d.nodeId, live.x, live.y));
      return;
    }
    if (d.kind === "connect") {
      const p = this.world(e.clientX, e.clientY);
      const target = nodeAt(this.graph, p.x, p.y, d.fromId);
      if (!target) return;
      const res = tryConnect(this.graph, d.fromId, target.id, d.port);
      if (res.error) this.flash(res.error, "err");
      else if (res.graph !== this.graph) this.edit(res.graph);
    }
  }

  private onWheel(e: WheelEvent) {
    if (!e.ctrlKey && !e.metaKey) return; // let the page scroll; pinch / ctrl+wheel zooms
    e.preventDefault();
    const p = this.local(e.clientX, e.clientY);
    this.view = zoomAt(this.view, Math.exp(-e.deltaY * 0.0025), p.x, p.y);
  }

  private onCanvasDragOver(e: DragEvent) {
    if (!e.dataTransfer?.types.includes(NODE_MIME) || this.readonly) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    this.canvasDrop = true;
  }

  private onCanvasDrop(e: DragEvent) {
    this.canvasDrop = false;
    const type = e.dataTransfer?.getData(NODE_MIME) as FlowNodeType | undefined;
    if (!type || !this.spec(type)) return;
    e.preventDefault();
    this.addAt(type, e.clientX, e.clientY);
  }

  private addAt(type: FlowNodeType, clientX: number, clientY: number) {
    const p = this.world(clientX, clientY);
    const node = makeNode(type, { x: p.x - NODE_W / 2, y: p.y - NODE_H / 2 });
    this.edit({ ...this.graph, nodes: [...this.graph.nodes, node] });
    this.select(node.id);
  }

  private addQuick(type: FlowNodeType) {
    if (this.readonly) return;
    if (this.graph.nodes.length >= FLOW_LIMITS.maxNodes) return this.flash(`A flow can have up to ${FLOW_LIMITS.maxNodes} steps.`, "err");
    const res = quickAdd(this.graph, type, this.selectedNode);
    this.edit(res.graph);
    this.selectedNode = res.nodeId;
    this.selectedEdge = null;
    this.sheet = null;
    this.revealNode(res.nodeId);
  }

  /** Pan so a node is visible (after tap-add). */
  private revealNode(id: string) {
    const el = this.canvas;
    const n = this.graph.nodes.find((x) => x.id === id);
    if (!el || !n) return;
    const z = this.view.zoom;
    const sx = n.x * z + this.view.x;
    const sy = n.y * z + this.view.y;
    const pad = 24;
    let { x, y } = this.view;
    if (sx + NODE_W * z > el.clientWidth - pad) x -= sx + NODE_W * z - (el.clientWidth - pad);
    if (sx < pad) x += pad - sx;
    if (sy + NODE_H * z > el.clientHeight - pad) y -= sy + NODE_H * z - (el.clientHeight - pad);
    if (sy < pad) y += pad - sy;
    this.view = { ...this.view, x, y };
  }

  // palette (touch drag) ------------------------------------------------

  private onChipPointerDown(e: PointerEvent, type: FlowNodeType) {
    if (e.pointerType === "mouse" || this.readonly || this.sheet) return; // mouse uses HTML5 drag; sheet = tap
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.drag = { kind: "palette", type, cx: e.clientX, cy: e.clientY, sx: e.clientX, sy: e.clientY, moved: false, pid: e.pointerId };
  }

  private onChipPointerMove(e: PointerEvent) {
    const d = this.drag;
    if (!d || d.kind !== "palette" || e.pointerId !== d.pid) return;
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 8) return;
    this.drag = { ...d, cx: e.clientX, cy: e.clientY, moved: true };
  }

  private onChipPointerUp(e: PointerEvent) {
    const d = this.drag;
    if (!d || d.kind !== "palette" || e.pointerId !== d.pid) return;
    this.drag = null;
    this.suppressClick = true;
    window.setTimeout(() => (this.suppressClick = false), 400);
    if (!d.moved) return this.addQuick(d.type);
    const r = this.canvas?.getBoundingClientRect();
    if (r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) this.addAt(d.type, e.clientX, e.clientY);
  }

  private onKey(e: KeyboardEvent) {
    const tag = (e.composedPath()[0] as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === "Escape") {
      this.sheet = null;
      this.select(null);
    }
    if (this.readonly) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      if (this.selectedNode) this.removeSelectedNode();
      else if (this.selectedEdge) this.removeSelectedEdge();
    }
  }

  private removeSelectedNode() {
    if (!this.selectedNode) return;
    this.edit(removeNodeFrom(this.graph, this.selectedNode));
    this.selectedNode = null;
    if (this.sheet === "inspector") this.sheet = null;
  }

  private removeSelectedEdge() {
    if (!this.selectedEdge) return;
    this.edit(removeEdgeFrom(this.graph, this.selectedEdge));
    this.selectedEdge = null;
  }

  // ── render ─────────────────────────────────────────────────────────────

  render() {
    const issues = [...validateFlowGraph(this.graph), ...this.serverIssues.filter((s) => !validateFlowGraph(this.graph).some((i) => i.message === s.message))];
    const cls = ["fb", this.narrow ? "fb--narrow" : "", this.compact ? "fb--compact" : "", this.readonly ? "fb--readonly" : ""].join(" ");
    const sheetPalette = (this.narrow || this.compact) && !this.readonly;
    return html`
      <div class=${cls} @keydown=${(e: KeyboardEvent) => this.onKey(e)}>
        ${this.renderToolbar(issues)}
        ${!this.caps.live ? this.renderOfflineBanner() : nothing}
        ${this.templateOffer ? this.renderTemplateBanner() : nothing}
        ${this.loadError ? html`<div class="fb-note fb-note--err">Could not open this flow: ${this.loadError}</div>` : nothing}
        <div class="fb-main">
          ${!sheetPalette && !this.readonly ? html`<aside class="fb-panel fb-palette" aria-label="Steps you can add">${this.renderPaletteGroups()}</aside>` : nothing}
          <div class="fb-canvas-wrap">${this.renderCanvas(issues, sheetPalette)}</div>
          ${!this.narrow ? html`<aside class="fb-panel fb-insp" aria-label="Step settings">${this.renderInspector(issues)}</aside>` : nothing}
        </div>
        ${this.renderTabs()}
        ${this.sheet ? this.renderSheet(issues) : nothing}
        ${this.drag?.kind === "palette" && this.drag.moved
          ? html`<div class="fb-ghost" style="left:${this.drag.cx}px;top:${this.drag.cy}px">${this.spec(this.drag.type)?.label}</div>`
          : nothing}
        ${this.notice ? html`<div class="fb-notice fb-notice--${this.notice.tone}" role="status">${this.notice.text}</div>` : nothing}
        <input class="fb-hidden-input fb-import" type="file" accept=".json,application/json" @change=${(e: Event) => {
          const f = (e.target as HTMLInputElement).files?.[0];
          (e.target as HTMLInputElement).value = "";
          if (f) void this.importJson(f);
        }} />
      </div>
    `;
  }

  private renderToolbar(issues: FlowIssue[]) {
    const errors = issues.filter((i) => i.severity === "error");
    const live = this.caps.live && !!this.host;
    return html`<div class="fb-bar">
      <input
        class="fb-name"
        aria-label="Flow name"
        .value=${this.name}
        ?readonly=${this.readonly}
        maxlength="80"
        @change=${(e: Event) => {
          this.name = (e.target as HTMLInputElement).value.trim() || "My flow";
          this.dirty = true;
        }}
      />
      ${this.doc ? html`<span class="fb-ver" title="Saved version">v${this.doc.version}</span>` : nothing}
      ${!this.readonly
        ? html`<span class="fb-save ${this.dirty ? "fb-save--dirty" : ""}">${this.saving ? "Saving..." : this.dirty || !this.currentId ? "Not saved" : "Saved"}</span>`
        : nothing}
      <button
        class="fb-check ${errors.length ? "fb-check--err" : "fb-check--ok"}"
        title=${errors.length ? errors.map((e) => e.message).join("\n") : "No problems found"}
        @click=${() => {
          const first = errors.find((e) => e.nodeId);
          if (first?.nodeId) this.select(first.nodeId, true);
        }}
      >
        ${ico(errors.length ? P.alert : P.check)}${errors.length ? `${errors.length} to fix` : "Ready"}
      </button>
      <span class="fb-spacer"></span>
      <div class="fb-actions">
        ${!this.readonly
          ? html`
              <button class="fb-btn" title="Line the steps up left to right" @click=${() => {
                this.edit(tidyLayout(this.graph));
                this.needFit = true;
              }}>${ico(P.tidy)}<span class="fb-lbl-wide">Tidy</span></button>
              <button class="fb-btn" title="Open a flow file (.json)" @click=${() => this.importInput?.click()}>${ico(P.upload)}<span class="fb-lbl-wide">Import</span></button>`
          : nothing}
        <button class="fb-btn" title="Download this flow as a .json file" @click=${() => void this.exportJson()}>${ico(P.download)}<span class="fb-lbl-wide">Export</span></button>
        ${!this.readonly
          ? html`<button class="fb-btn fb-btn--grow" ?disabled=${!this.host || this.saving} @click=${() => void this.save()}>${ico(this.saving ? P.loader : P.save, this.saving ? "fb-spin" : "")}<span>Save</span></button>`
          : nothing}
        <button class="fb-btn fb-btn--primary fb-btn--grow" ?disabled=${this.running || !this.graph.nodes.length} @click=${() => void this.run()}>
          ${ico(this.running ? P.loader : P.play, this.running ? "fb-spin" : "")}<span>${this.running ? (live ? "Running..." : "Previewing...") : live ? "Run" : "Preview run"}</span>
        </button>
      </div>
    </div>`;
  }

  private renderOfflineBanner() {
    const url = this.caps.connectUrl;
    return html`<div class="fb-banner" role="note">
      <span class="fb-banner__ico">${ico(P.plug)}</span>
      <div class="fb-banner__txt">
        <div class="fb-banner__title">Connect your InfiniBot to run this for real</div>
        <div class="fb-banner__sub">
          Connect InfiniBot Cloud or your computer. Until then, Preview run tests your steps here with sample data.
          ${this.caps.offlineReason ? html`<br />${this.caps.offlineReason}` : nothing}
        </div>
      </div>
      ${url ? html`<a class="fb-btn fb-btn--primary" href=${url} target="_blank" rel="noopener">${ico(P.link)}<span>Connect InfiniBot</span></a>` : nothing}
    </div>`;
  }

  private renderTemplateBanner() {
    return html`<div class="fb-banner" role="note">
      <span class="fb-banner__ico">${ico(P.copy)}</span>
      <div class="fb-banner__txt">
        <div class="fb-banner__title">Ready-made flow</div>
        <div class="fb-banner__sub">Make your own copy to save it, change it and run it.</div>
      </div>
      <button class="fb-btn fb-btn--primary" ?disabled=${!this.host || this.saving || this.readonly} @click=${() => void this.makeCopy()}>${ico(P.plus)}<span>Make my copy</span></button>
    </div>`;
  }

  private renderPaletteGroups() {
    const cats = Object.keys(FLOW_CATEGORY_LABEL) as FlowNodeCategory[];
    return cats.map((cat) => {
      const specs = FLOW_NODE_SPECS.filter((s) => s.category === cat);
      if (!specs.length) return nothing;
      return html`<div class="fb-pal-group">
        <div class="fb-pal-lbl">${FLOW_CATEGORY_LABEL[cat]}</div>
        <div class="fb-pal-items">
          ${specs.map(
            (s) => html`<button
              class="fb-chip"
              style="--c:${CATEGORY_COLOR[s.category]}"
              draggable="true"
              title=${`${s.blurb} Drag onto the canvas, or tap to add.`}
              @dragstart=${(e: DragEvent) => {
                e.dataTransfer?.setData(NODE_MIME, s.type);
                e.dataTransfer?.setData("text/plain", s.label);
                if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
              }}
              @pointerdown=${(e: PointerEvent) => this.onChipPointerDown(e, s.type)}
              @pointermove=${(e: PointerEvent) => this.onChipPointerMove(e)}
              @pointerup=${(e: PointerEvent) => this.onChipPointerUp(e)}
              @pointercancel=${() => (this.drag = null)}
              @click=${() => {
                if (!this.suppressClick) this.addQuick(s.type);
              }}
            >
              <span class="fb-chip__ico">${ico(s.icon)}</span>
              <span class="fb-chip__txt"><span class="fb-chip__name">${s.label}</span><span class="fb-chip__blurb">${s.blurb}</span></span>
            </button>`,
          )}
        </div>
      </div>`;
    });
  }

  private renderCanvas(issues: FlowIssue[], fab: boolean) {
    const g = this.livePos
      ? { ...this.graph, nodes: this.graph.nodes.map((n) => (n.id === this.livePos!.id ? { ...n, x: this.livePos!.x, y: this.livePos!.y } : n)) }
      : this.graph;
    const shapes = edgeShapes(g);
    const v = this.view;
    const d = this.drag;
    const from = d?.kind === "connect" ? g.nodes.find((n) => n.id === d.fromId) : null;
    const runningNow = this.running || (this.activeRun && !isTerminal(this.activeRun.status));
    const issueBy = new Map<string, { e: number; w: number }>();
    for (const i of issues) {
      if (!i.nodeId) continue;
      const c = issueBy.get(i.nodeId) ?? { e: 0, w: 0 };
      if (i.severity === "error") c.e++;
      else c.w++;
      issueBy.set(i.nodeId, c);
    }
    const grid = 22 * v.zoom;
    return html`<div
      class="fb-canvas ${d?.kind === "pan" && d.moved ? "fb-canvas--panning" : ""} ${this.canvasDrop ? "fb-canvas--drop" : ""}"
      style="background-size:${grid}px ${grid}px;background-position:${v.x}px ${v.y}px"
      tabindex="0"
      aria-label="Flow canvas"
      @pointerdown=${(e: PointerEvent) => this.onCanvasPointerDown(e)}
      @pointermove=${(e: PointerEvent) => this.onPointerMove(e)}
      @pointerup=${(e: PointerEvent) => this.onPointerUp(e)}
      @pointercancel=${() => {
        this.drag = null;
        this.livePos = null;
        this.dropHint = null;
      }}
      @wheel=${(e: WheelEvent) => this.onWheel(e)}
      @dragover=${(e: DragEvent) => this.onCanvasDragOver(e)}
      @dragleave=${() => (this.canvasDrop = false)}
      @drop=${(e: DragEvent) => this.onCanvasDrop(e)}
    >
      <div class="fb-stage" style="transform:translate(${v.x}px,${v.y}px) scale(${v.zoom})">
        <svg class="fb-links" aria-hidden="true">
          <defs>
            <marker id="fb-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" class="fb-arrow"></path>
            </marker>
          </defs>
          ${shapes.map((s) => {
            const edge = this.graph.edges.find((e) => e.id === s.id);
            const live = runningNow && edge && this.statuses.get(edge.target) === "running";
            return svg`<g class="fb-edge fb-edge--${s.port} ${this.selectedEdge === s.id ? "fb-edge--sel" : ""} ${live ? "fb-edge--live" : ""}"
              @pointerdown=${(e: Event) => e.stopPropagation()}
              @click=${(e: Event) => {
                e.stopPropagation();
                this.selectedEdge = s.id;
                this.selectedNode = null;
              }}>
              <path class="fb-edge-hit" d=${s.path}></path>
              <path class="fb-edge-line" d=${s.path} marker-end="url(#fb-arrow)"></path>
            </g>`;
          })}
          ${from && d?.kind === "connect"
            ? svg`<path class="fb-edge-temp" d=${`M${outPortPos(from, d.port).x},${outPortPos(from, d.port).y} L${d.x},${d.y}`}></path>`
            : nothing}
        </svg>
        ${repeat(g.nodes, (n) => n.id, (n) => this.renderNode(n, issueBy.get(n.id)))}
      </div>
      ${!g.nodes.length
        ? html`<div class="fb-empty-hint">${this.readonly ? "This flow has no steps yet." : fab ? "Tap + Add step to start your flow." : "Drag a step here from the left, or tap one to add it."}</div>`
        : nothing}
      ${this.selectedEdge && !this.readonly
        ? html`<div class="fb-edgebar">
            <span>Link selected</span>
            <button class="fb-btn fb-btn--sm fb-btn--danger" @click=${() => this.removeSelectedEdge()}>${ico(P.trash)}<span>Remove link</span></button>
          </div>`
        : nothing}
      ${fab ? html`<button class="fb-btn fb-btn--primary fb-fab" @click=${() => (this.sheet = "palette")}>${ico(P.plus)}<span>Add step</span></button>` : nothing}
      <div class="fb-zoom" role="group" aria-label="Zoom">
        <button class="fb-btn" title="Zoom out" aria-label="Zoom out" @click=${() => this.zoomBy(1 / 1.2)}>${ico(P.zoomOut)}</button>
        <span class="fb-zoom__pct">${Math.round(v.zoom * 100)}%</span>
        <button class="fb-btn" title="Zoom in" aria-label="Zoom in" @click=${() => this.zoomBy(1.2)}>${ico(P.zoomIn)}</button>
        <button class="fb-btn" title="Show the whole flow" aria-label="Fit to screen" @click=${() => this.fit()}>${ico(P.fit)}</button>
      </div>
    </div>`;
  }

  private renderNode(n: FlowNode, iss?: { e: number; w: number }) {
    const spec = this.spec(n.type);
    const color = spec ? CATEGORY_COLOR[spec.category] : "#888";
    const st = this.statuses.get(n.id);
    const risky = isRiskyNode(n.type, n.config ?? {});
    const outs = outputsOf(n.type);
    const sub = st ? (st === "waiting_approval" ? "Needs your OK" : NODE_STATUS_TEXT[st]) : spec ? FLOW_CATEGORY_LABEL[spec.category] : "Unknown step";
    const stIcon = st === "running" ? P.loader : st === "done" ? P.check : st === "error" ? P.x : st === "waiting_approval" ? P.shield : null;
    return html`<div
      class="fb-node ${this.selectedNode === n.id ? "fb-node--sel" : ""} ${this.dropHint === n.id ? "fb-node--drop" : ""} ${st ? `fb-node--${st}` : ""} ${this.livePos?.id === n.id ? "fb-node--dragging" : ""} ${n.disabled ? "fb-node--off" : ""}"
      style="left:${n.x}px;top:${n.y}px;width:${NODE_W}px;height:${NODE_H}px;--c:${color}"
      data-node=${n.id}
      role="button"
      tabindex="0"
      aria-label=${`${this.stepName(n)}${st ? `, ${NODE_STATUS_TEXT[st]}` : ""}`}
      @pointerdown=${(e: PointerEvent) => this.onNodePointerDown(e, n)}
      @keydown=${(e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") this.select(n.id, true);
      }}
    >
      ${risky ? html`<span class="fb-risk" title="InfiniBot stops and asks you before this step acts">${ico(P.shield)}Asks you first</span>` : nothing}
      ${hasInput(n.type) ? html`<span class="fb-port fb-port--in"></span>` : nothing}
      <span class="fb-node__ico">${spec ? ico(spec.icon) : ico(P.alert)}</span>
      <div class="fb-node__txt">
        <div class="fb-node__title">${this.stepName(n)}</div>
        <div class="fb-node__sub">${sub}</div>
      </div>
      ${stIcon ? html`<span class="fb-node__st fb-node__st--${st}">${ico(stIcon)}</span>` : st === "skipped" ? html`<span class="fb-node__st fb-node__st--skipped"></span>` : nothing}
      ${iss?.e ? html`<span class="fb-issue" title="Needs fixing">${iss.e}</span>` : iss?.w ? html`<span class="fb-issue fb-issue--warn" title="Check this">!</span>` : nothing}
      ${st === "waiting_approval" ? html`<span class="fb-node__note">Waiting for your OK in InfiniBot</span>` : nothing}
      ${outs.map((port, i) => {
        const top = outs.length > 1 ? (100 * (i + 1)) / (outs.length + 1) : 50;
        return html`<span
          class="fb-port fb-port--out fb-port--${port}"
          style="top:${top}%"
          title=${this.readonly ? "" : `Drag to another step to link${PORT_LABEL[port] ? ` the ${PORT_LABEL[port]} path` : ""}`}
          @pointerdown=${(e: PointerEvent) => this.onPortPointerDown(e, n, port)}
        >${PORT_LABEL[port] ? html`<span class="fb-port__lbl">${PORT_LABEL[port]}</span>` : nothing}</span>`;
      })}
    </div>`;
  }

  // ── inspector ─────────────────────────────────────────────────────────

  private renderInspector(issues: FlowIssue[]) {
    const n = this.selectedNode ? this.graph.nodes.find((x) => x.id === this.selectedNode) : null;
    if (!n) return this.renderFlowInfo(issues);
    const spec = this.spec(n.type);
    const mine = issues.filter((i) => i.nodeId === n.id);
    const risky = isRiskyNode(n.type, n.config ?? {});
    const runNode = this.activeRun?.detail?.nodes.find((r) => r.nodeId === n.id);
    const ro = this.readonly;
    return html`
      <div class="fb-insp__head">
        <span class="fb-node__ico" style="--c:${spec ? CATEGORY_COLOR[spec.category] : "#888"}">${ico(spec?.icon ?? P.alert)}</span>
        <div>
          <div class="fb-insp__title">${spec?.label ?? n.type}</div>
          <div class="fb-insp__blurb">${spec?.blurb ?? "This step type is not known."}</div>
        </div>
      </div>
      ${risky
        ? html`<div class="fb-note fb-note--warn">${ico(P.shield)}<span><b>Asks you first.</b> InfiniBot stops and waits for your OK before this step acts.</span></div>`
        : nothing}
      ${mine.length
        ? html`<ul class="fb-issues">${mine.map((i) => html`<li><span class="fb-dot fb-dot--${i.severity}"></span><span>${i.message}</span></li>`)}</ul>`
        : nothing}
      ${runNode
        ? html`<div class="fb-note ${runNode.status === "error" ? "fb-note--err" : runNode.status === "done" ? "fb-note--ok" : ""}">
            <b>${this.activeRun?.preview ? "Preview" : "Last run"}: ${NODE_STATUS_TEXT[runNode.status]}</b> (${runNode.itemsIn} in, ${runNode.itemsOut} out)
            ${runNode.error ? html`<div>${runNode.error}</div>` : runNode.preview ? html`<div class="fb-mono" style="word-break:break-all;margin-top:4px">${runNode.preview}</div>` : nothing}
          </div>`
        : nothing}
      <label class="fb-field">
        <span class="fb-field__lbl">Step name</span>
        <input .value=${n.label ?? ""} placeholder=${spec?.label ?? ""} ?disabled=${ro} maxlength="80"
          @change=${(e: Event) => this.patchNode(n.id, { label: (e.target as HTMLInputElement).value.trim() || undefined })} />
      </label>
      ${(spec?.fields ?? []).filter((f) => fieldVisible(n.type, f.key, n.config ?? {})).map((f) => this.renderField(n, f))}
      ${n.type === "file.input" && n.config.source === "kv_upload" && this.caps.files
        ? html`<button class="fb-btn" @click=${() => {
            this.tab = "files";
            this.sheet = null;
            this.updateComplete.then(() => this.renderRoot.querySelector(".fb-tabs")?.scrollIntoView({ behavior: "smooth", block: "start" }));
          }}>${ico(P.file)}<span>Pick a file in Files</span></button>`
        : nothing}
      ${!isTriggerType(n.type)
        ? html`<label class="fb-toggle">
            <input type="checkbox" .checked=${!n.disabled} ?disabled=${ro} @change=${(e: Event) => this.patchNode(n.id, { disabled: (e.target as HTMLInputElement).checked ? undefined : true })} />
            <span class="fb-switch"></span><span>Step is on</span>
          </label>`
        : nothing}
      ${!ro
        ? html`<div class="fb-row">
            <button class="fb-btn fb-btn--danger" @click=${() => this.removeSelectedNode()}>${ico(P.trash)}<span>Delete step</span></button>
            ${this.narrow ? html`<button class="fb-btn" @click=${() => (this.sheet = null)}>Done</button>` : nothing}
          </div>`
        : nothing}
    `;
  }

  private renderFlowInfo(issues: FlowIssue[]) {
    const errs = issues.filter((i) => i.severity === "error");
    const warns = issues.filter((i) => i.severity === "warning");
    return html`
      <div class="fb-insp__title">${this.graph.nodes.length} step${this.graph.nodes.length === 1 ? "" : "s"}</div>
      ${issues.length
        ? html`<ul class="fb-issues">
            ${[...errs, ...warns].map(
              (i) => html`<li><button @click=${() => i.nodeId && this.select(i.nodeId, true)}><span class="fb-dot fb-dot--${i.severity}"></span><span>${i.message}</span></button></li>`,
            )}
          </ul>`
        : html`<div class="fb-note fb-note--ok">Everything looks good.</div>`}
      <div class="fb-tip">
        ${this.readonly
          ? html`<span>Tap a step to see how it is set up.</span>`
          : html`<span><b>Tap a step</b> to change it.</span>
              <span><b>Drag from the dot</b> on the right of a step to another step to link them.</span>
              <span><b>Drag empty space</b> to move around. Use the zoom buttons to see more.</span>
              <span>Steps with <b>Asks you first</b> wait for your OK in InfiniBot before they act.</span>`}
      </div>
    `;
  }

  private patchNode(id: string, patch: Partial<FlowNode>) {
    this.edit({ ...this.graph, nodes: this.graph.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) });
  }

  private setConfig(id: string, key: string, value: unknown) {
    this.edit(patchConfig(this.graph, id, { [key]: value }));
  }

  private renderField(n: FlowNode, f: FlowField) {
    const v = n.config?.[f.key];
    const ro = this.readonly;
    const lbl = html`<span class="fb-field__lbl">${f.label}${f.required ? " *" : ""}</span>`;
    const help = f.help ? html`<span class="fb-field__help">${f.help}</span>` : nothing;
    const id = `${n.id}:${f.key}`;
    switch (f.kind) {
      case "bool":
        return html`<label class="fb-toggle">
          <input type="checkbox" .checked=${v === true} ?disabled=${ro} @change=${(e: Event) => this.setConfig(n.id, f.key, (e.target as HTMLInputElement).checked)} />
          <span class="fb-switch"></span><span>${f.label}</span>
        </label>`;
      case "select":
        return html`<label class="fb-field">${lbl}
          <select ?disabled=${ro} @change=${(e: Event) => this.setConfig(n.id, f.key, (e.target as HTMLSelectElement).value)}>
            ${(f.options ?? []).map((o) => html`<option value=${o.value} ?selected=${String(v ?? f.default ?? "") === o.value}>${o.label}</option>`)}
          </select>${help}</label>`;
      case "number":
        return html`<label class="fb-field">${lbl}
          <input type="number" inputmode="numeric" .value=${v == null ? "" : String(v)} placeholder=${f.placeholder ?? ""} ?disabled=${ro}
            @change=${(e: Event) => {
              const raw = (e.target as HTMLInputElement).value;
              this.setConfig(n.id, f.key, raw === "" ? undefined : Number(raw));
            }} />${help}</label>`;
      case "textarea":
      case "code":
        return html`<label class="fb-field">${lbl}
          <textarea class=${f.kind === "code" ? "fb-mono" : ""} rows=${f.kind === "code" ? 8 : 4} spellcheck=${f.kind === "code" ? "false" : "true"}
            maxlength=${f.kind === "code" ? FLOW_LIMITS.maxCodeChars : 20000} placeholder=${f.placeholder ?? ""} ?disabled=${ro}
            .value=${v == null ? "" : String(v)} @change=${(e: Event) => this.setConfig(n.id, f.key, (e.target as HTMLTextAreaElement).value)}></textarea>${help}</label>`;
      case "json": {
        const draft = this.jsonDrafts.get(id);
        const text = draft?.text ?? (v === undefined ? "" : JSON.stringify(v, null, 2));
        return html`<label class="fb-field ${draft?.error ? "fb-field--bad" : ""}">${lbl}
          <textarea class="fb-mono" rows="4" spellcheck="false" ?disabled=${ro} .value=${text}
            @input=${(e: Event) => {
              const t = (e.target as HTMLTextAreaElement).value;
              const next = new Map(this.jsonDrafts);
              try {
                const parsed = t.trim() ? JSON.parse(t) : undefined;
                next.delete(id);
                this.setConfig(n.id, f.key, parsed);
              } catch {
                next.set(id, { text: t, error: "This is not valid JSON yet." });
              }
              this.jsonDrafts = next;
            }}></textarea>
          ${draft?.error ? html`<span class="fb-field__err">${draft.error}</span>` : help}</label>`;
      }
      case "secret": {
        const s = String(v ?? "");
        const bad = !isValidSecretName(s);
        return html`<label class="fb-field ${bad ? "fb-field--bad" : ""}">${lbl}
          <input class="fb-mono" .value=${s} placeholder="MY_API_KEY" autocomplete="off" spellcheck="false" ?disabled=${ro}
            @change=${(e: Event) => {
              const t = (e.target as HTMLInputElement).value.trim();
              if (!isValidSecretName(t)) {
                this.flash("Type the secret's NAME only (like MY_API_KEY), not the secret itself.", "err");
                (e.target as HTMLInputElement).value = s;
                return;
              }
              this.setConfig(n.id, f.key, t || undefined);
            }} />
          <span class="fb-field__help">Only the name. The value stays in your InfiniBot vault.${f.help ? ` ${f.help}` : ""}</span></label>`;
      }
      default:
        return html`<label class="fb-field">${lbl}
          <input .value=${v == null ? "" : String(v)} placeholder=${f.placeholder ?? ""} ?disabled=${ro}
            @change=${(e: Event) => this.setConfig(n.id, f.key, (e.target as HTMLInputElement).value)} />${help}</label>`;
    }
  }

  // ── sheets ─────────────────────────────────────────────────────────────

  private renderSheet(issues: FlowIssue[]) {
    const close = () => (this.sheet = null);
    const title = this.sheet === "palette" ? "Add a step" : this.selectedNode ? "Step settings" : "Your flow";
    return html`<div
        class="fb-scrim"
        @pointerdown=${() => (this.scrimArmed = true)}
        @click=${() => {
          if (this.scrimArmed) close();
          this.scrimArmed = false;
        }}
      ></div>
      <div class="fb-sheet" role="dialog" aria-label=${title}>
        <div class="fb-sheet__grip"></div>
        <div class="fb-sheet__head">
          <span class="fb-sheet__title">${title}</span>
          <button class="fb-btn fb-btn--icon fb-btn--ghost" aria-label="Close" @click=${close}>${ico(P.close)}</button>
        </div>
        ${this.sheet === "palette" ? this.renderPaletteGroups() : html`<div class="fb-insp">${this.renderInspector(issues)}</div>`}
      </div>`;
  }

  // ── tabs ───────────────────────────────────────────────────────────────

  private renderTabs() {
    const triggers = this.graph.nodes.filter((n) => isTriggerType(n.type));
    const runCount = this.previewRuns.length + this.runs.length;
    const tabs: Array<[Tab, string, number | null]> = [
      ["triggers", "Triggers", triggers.length],
      ["runs", "Runs", runCount],
    ];
    if (this.caps.files && this.host?.listFiles) tabs.push(["files", "Files", this.files.length]);
    const tab = tabs.some((t) => t[0] === this.tab) ? this.tab : "runs";
    return html`<div>
      <div class="fb-tabs" role="tablist">
        ${tabs.map(
          ([id, label, count]) => html`<button role="tab" class="fb-tab ${tab === id ? "fb-tab--on" : ""}" aria-selected=${tab === id ? "true" : "false"} @click=${() => {
            this.tab = id;
            if (id === "runs") void this.loadRuns();
            if (id === "files") void this.loadFiles();
          }}>${label}${count ? html`<span class="fb-tab__n">${count}</span>` : nothing}</button>`,
        )}
      </div>
      <div class="fb-tabpanel" role="tabpanel">
        ${tab === "triggers" ? this.renderTriggers(triggers) : tab === "runs" ? this.renderRuns() : this.renderFiles()}
      </div>
    </div>`;
  }

  // triggers ------------------------------------------------------------

  private renderTriggers(triggers: FlowNode[]) {
    if (!triggers.length) return html`<div class="fb-empty">Add a start step (Run button, schedule, webhook...) from the Start group.</div>`;
    return html`<div class="fb-list">${triggers.map((n) => this.renderTrigger(n, this.doc?.triggers.find((t) => t.nodeId === n.id)))}</div>`;
  }

  private async toggleTrigger(n: FlowNode, enabled: boolean) {
    if (!this.host || !this.currentId) return;
    try {
      await this.host.setTriggerEnabled(this.currentId, n.id, enabled);
      if (this.doc) {
        const has = this.doc.triggers.some((t) => t.nodeId === n.id);
        const triggers: FlowTriggerState[] = has
          ? this.doc.triggers.map((t) => (t.nodeId === n.id ? { ...t, enabled } : t))
          : [...this.doc.triggers, { nodeId: n.id, type: n.type, enabled }];
        this.doc = { ...this.doc, triggers };
      }
      this.flash(enabled ? "Trigger is on" : "Trigger is off");
    } catch (err) {
      this.flash(errText(err), "err");
    }
  }

  private renderTrigger(n: FlowNode, st: FlowTriggerState | undefined) {
    const spec = this.spec(n.type);
    const saved = !!this.currentId && !this.dirty;
    const canToggle = !!this.host && !!this.currentId && this.caps.live && !this.readonly && n.type !== "trigger.manual";
    return html`<div class="fb-panel fb-card">
      <div class="fb-card__head">
        <span class="fb-node__ico" style="--c:${CATEGORY_COLOR.trigger}">${ico(spec?.icon ?? P.bolt)}</span>
        <div style="flex:1;min-width:0">
          <div class="fb-card__title">${this.stepName(n)}</div>
          <div class="fb-card__sub">${spec?.blurb ?? n.type}</div>
        </div>
        ${n.type !== "trigger.manual"
          ? html`<label class="fb-toggle" title=${canToggle ? "" : this.caps.live ? "Save the flow first" : "Connect your InfiniBot first"}>
              <input type="checkbox" .checked=${!!st?.enabled} ?disabled=${!canToggle} @change=${(e: Event) => void this.toggleTrigger(n, (e.target as HTMLInputElement).checked)} />
              <span class="fb-switch"></span><span>${st?.enabled ? "On" : "Off"}</span>
            </label>`
          : nothing}
      </div>
      ${n.type !== "trigger.manual"
        ? html`<div class="fb-meta">
            ${n.type === "trigger.schedule" ? html`<div>Next run<b>${formatWhen(st?.nextRunAt)}</b></div>` : nothing}
            <div>Last run<b>${formatWhen(st?.lastRunAt)}</b></div>
            <div>Last result<b>${st?.lastStatus ?? "–"}</b></div>
          </div>`
        : html`<div class="fb-card__sub">Press Run at the top to start this flow.</div>`}
      ${!this.currentId ? html`<div class="fb-note">Save the flow to turn this on.</div>` : !saved ? html`<div class="fb-note">Save your changes to update this trigger.</div>` : nothing}
      ${n.type === "trigger.webhook" && this.currentId ? this.renderWebhook(n, st) : nothing}
    </div>`;
  }

  private async revealSecret(n: FlowNode, rotate: boolean) {
    if (!this.host?.revealHookSecret || !this.currentId) return;
    if (rotate && !window.confirm("Make a new secret? Apps using the old one will stop working until you update them.")) return;
    try {
      const res = await this.host.revealHookSecret(this.currentId, n.id, rotate);
      this.secrets = new Map(this.secrets).set(n.id, res);
      if (res.hookUrl) this.hookUrls = new Map(this.hookUrls).set(n.id, res.hookUrl);
      this.flash(rotate ? "New secret made. Copy it now." : "Copy the secret now. It is shown only here.");
    } catch (err) {
      this.flash(errText(err), "err");
    }
  }

  private async testSend(n: FlowNode, hookUrl: string) {
    const sec = this.secrets.get(n.id)?.secret;
    if (!sec) return;
    const body = this.testBody;
    try {
      JSON.parse(body);
    } catch {
      return this.flash("The test message must be valid JSON.", "err");
    }
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = randomNonce(24);
    const set = (ok: boolean, text: string) => (this.testResult = new Map(this.testResult).set(n.id, { ok, text }));
    try {
      const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(sec), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(flowHookSigningString(ts, nonce, body)));
      set(true, "Sending...");
      const res = await fetch(hookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [FLOW_HOOK_HEADERS.timestamp]: ts,
          [FLOW_HOOK_HEADERS.nonce]: nonce,
          [FLOW_HOOK_HEADERS.signature]: `v1=${toHex(sig)}`,
        },
        body,
      });
      const txt = (await res.text().catch(() => "")).slice(0, 200);
      set(res.ok, `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}${txt ? `: ${txt}` : ""}`);
      if (this.caps.webhookLog) void this.loadHookLog(n);
      if (res.ok) void this.loadRuns();
    } catch (err) {
      set(false, `Could not reach the link (${errText(err)}).`);
    }
  }

  private async loadHookLog(n: FlowNode) {
    if (!this.host?.listHookLog || !this.currentId) return;
    try {
      this.hookLogs = new Map(this.hookLogs).set(n.id, await this.host.listHookLog(this.currentId, n.id));
    } catch (err) {
      this.flash(errText(err), "err");
    }
  }

  private renderWebhook(n: FlowNode, st: FlowTriggerState | undefined) {
    const url = this.hookUrls.get(n.id) ?? st?.hookUrl ?? this.secrets.get(n.id)?.hookUrl ?? "";
    const secret = this.secrets.get(n.id)?.secret;
    const canSecret = !!this.host?.revealHookSecret && !this.readonly;
    const result = this.testResult.get(n.id);
    const log = this.hookLogs.get(n.id);
    return html`
      <div class="fb-field">
        <span class="fb-field__lbl">Your webhook link</span>
        ${url
          ? html`<div class="fb-codeline"><span>${url}</span><button class="fb-btn fb-btn--sm" @click=${() => void this.copy(url, "Link copied")}>${ico(P.copy)}<span>Copy</span></button></div>`
          : html`<span class="fb-field__help">The link appears after you save and turn the trigger on${canSecret ? ", or press Show signing secret" : ""}.</span>`}
      </div>
      ${canSecret
        ? html`<div class="fb-field">
            <span class="fb-field__lbl">Signing secret</span>
            ${secret
              ? html`<div class="fb-codeline"><span>${secret}</span>
                    <button class="fb-btn fb-btn--sm" @click=${() => void this.copy(secret, "Secret copied")}>${ico(P.copy)}<span>Copy</span></button>
                    <button class="fb-btn fb-btn--sm" @click=${() => {
                      const m = new Map(this.secrets);
                      m.delete(n.id);
                      this.secrets = m;
                    }}>Hide</button></div>
                  <span class="fb-field__help">Shown once. Copy it now and keep it safe. This page does not save it.</span>`
              : nothing}
            <div class="fb-row">
              ${!secret ? html`<button class="fb-btn" @click=${() => void this.revealSecret(n, false)}>${ico(P.eye)}<span>Show signing secret</span></button>` : nothing}
              <button class="fb-btn" @click=${() => void this.revealSecret(n, true)}>${ico(P.key)}<span>New secret</span></button>
            </div>
          </div>`
        : nothing}
      ${url
        ? html`<div class="fb-field">
            <span class="fb-field__lbl">Try it from a terminal</span>
            <div class="fb-code"><pre>${curlExample(url, this.testBody)}</pre>
              <button class="fb-btn fb-btn--sm" @click=${() => void this.copy(curlExample(url, this.testBody), "Command copied")}>${ico(P.copy)}<span>Copy</span></button></div>
          </div>
          <div class="fb-field">
            <span class="fb-field__lbl">Test send</span>
            <textarea class="fb-mono" rows="2" spellcheck="false" .value=${this.testBody} @input=${(e: Event) => (this.testBody = (e.target as HTMLTextAreaElement).value)}></textarea>
            <div class="fb-row">
              <button class="fb-btn fb-btn--primary" ?disabled=${!secret} @click=${() => void this.testSend(n, url)}>${ico(P.send)}<span>Test send</span></button>
              ${!secret ? html`<span class="fb-field__help">Show the signing secret first. Your browser signs the test message.</span>` : nothing}
              ${result ? html`<span class="fb-chipst fb-chipst--${result.ok ? "ok" : "err"}">${result.text}</span>` : nothing}
            </div>
            ${n.config.requireToken ? html`<span class="fb-field__help">This trigger also needs the secret token header (X-KV-Token), so add it when sending from your app.</span>` : nothing}
          </div>`
        : nothing}
      ${this.caps.webhookLog && this.host?.listHookLog
        ? html`<div class="fb-field">
            <div class="fb-row"><span class="fb-field__lbl" style="flex:1">Messages received</span>
              <button class="fb-btn fb-btn--sm" @click=${() => void this.loadHookLog(n)}>${ico(P.refresh)}<span>${log ? "Refresh" : "Load"}</span></button></div>
            ${log
              ? log.length
                ? html`<div class="fb-scroll-x"><table class="fb-table">
                    <thead><tr><th>When</th><th>Status</th><th>Result</th><th>Size</th><th>Headers</th></tr></thead>
                    <tbody>${log.map(
                      (l) => html`<tr>
                        <td>${formatWhen(l.at)}</td>
                        <td><span class="fb-chipst fb-chipst--${l.status < 300 ? "ok" : l.status < 500 ? "warn" : "err"}">${l.method} ${l.status}</span></td>
                        <td>${l.outcome}</td>
                        <td>${formatBytes(l.bytes)}</td>
                        <td class="fb-mono">${Object.entries(l.headers).map(([k, v]) => html`<div>${k}: ${v}</div>`)}</td>
                      </tr>`,
                    )}</tbody></table></div>`
                : html`<div class="fb-empty">No messages yet.</div>`
              : nothing}
          </div>`
        : nothing}
    `;
  }

  // runs ----------------------------------------------------------------

  private async openRun(run: AnyRun) {
    if (this.openRunId === run.id) {
      this.openRunId = null;
      return;
    }
    this.openRunId = run.id;
    if (!run.preview && !run.detail && this.host) {
      try {
        const full = await this.host.getRun(run.id);
        this.runs = this.runs.map((r) => (r.id === run.id ? full : r));
      } catch {
        /* keep the summary */
      }
    }
  }

  private async downloadOutput(run: AnyRun, fileId: string) {
    if (run.preview) {
      const f = this.previewFiles.get(fileId);
      if (!f) return this.flash("That preview file is gone. Run the preview again.", "err");
      this.downloadText(f.name, f.text, f.mime);
      this.emit("flow-file-downloaded", { fileId, runId: run.id, preview: true });
      return;
    }
    if (!this.host?.downloadUrl) return;
    try {
      const url = await this.host.downloadUrl(fileId);
      const a = document.createElement("a");
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener";
      a.download = "";
      this.renderRoot.appendChild(a);
      a.click();
      a.remove();
      this.emit("flow-file-downloaded", { fileId, runId: run.id });
    } catch (err) {
      this.flash(errText(err), "err");
    }
  }

  private renderRuns() {
    const all: AnyRun[] = [...this.previewRuns, ...this.runs];
    if (!all.length)
      return html`<div class="fb-empty">${this.caps.live ? "No runs yet. Press Run to try your flow." : "No runs yet. Press Preview run to test your flow with sample data."}</div>`;
    return html`<div class="fb-list">
      ${all.map((r) => {
        const open = this.openRunId === r.id;
        const tone = runTone(r.status);
        return html`<div>
          <button class="fb-runrow ${open ? "fb-runrow--open" : ""}" aria-expanded=${open ? "true" : "false"} @click=${() => void this.openRun(r)}>
            ${r.preview ? html`<span class="fb-chipst fb-chipst--preview">Preview</span>` : html`<span class="fb-chipst fb-chipst--${tone}">${RUN_STATUS_TEXT[r.status] ?? r.status}</span>`}
            <span class="fb-runrow__main">
              <span class="fb-runrow__t">${r.preview ? `Preview: ${RUN_STATUS_TEXT[r.status]}` : `Started by ${r.trigger}`}</span>
              <span class="fb-runrow__s">${formatWhen(r.startedAt)} · ${r.preview ? "sample data" : formatDuration(r.startedAt, r.finishedAt)}${r.error ? html` · <span class="fb-runrow__err">${r.error}</span>` : nothing}</span>
            </span>
            ${ico(P.chevron)}
          </button>
          ${open ? this.renderRunDetail(r) : nothing}
        </div>`;
      })}
    </div>`;
  }

  private renderRunDetail(r: AnyRun) {
    const nodes = r.detail?.nodes ?? [];
    return html`<div class="fb-rundetail">
      ${r.outputs.length
        ? html`<div class="fb-list">${r.outputs.map(
            (o) => html`<div class="fb-filerow">
              <span class="fb-filerow__main">
                <div class="fb-filerow__name">${o.name}</div>
                <div class="fb-filerow__s">${r.preview ? "Preview file" : o.mime} · ${formatBytes(o.size)}</div>
              </span>
              <button class="fb-btn fb-btn--sm" ?disabled=${!o.downloadable || (!r.preview && !this.host?.downloadUrl)} @click=${() => void this.downloadOutput(r, o.id)}>
                ${ico(P.download)}<span>${r.preview ? "Download preview file" : "Download"}</span>
              </button>
            </div>`,
          )}</div>`
        : nothing}
      ${nodes.length
        ? html`<div class="fb-scroll-x"><table class="fb-table">
            <thead><tr><th>Step</th><th>Result</th><th>Items</th><th>Details</th></tr></thead>
            <tbody>${nodes.map((nr) => {
              const node = this.graph.nodes.find((n) => n.id === nr.nodeId);
              return html`<tr>
                <td>${node ? this.stepName(node) : this.spec(nr.type)?.label ?? nr.type}</td>
                <td><span class="fb-chipst fb-chipst--${runTone(nr.status)}">${NODE_STATUS_TEXT[nr.status]}</span></td>
                <td>${nr.itemsIn} → ${nr.itemsOut}</td>
                <td><div class="fb-mono fb-clamp" title=${nr.error ?? nr.preview ?? ""}>${nr.error ?? nr.preview ?? ""}</div></td>
              </tr>`;
            })}</tbody></table></div>`
        : html`<div class="fb-card__sub">No step details yet.</div>`}
      <div class="fb-row">
        <button class="fb-btn fb-btn--sm" @click=${() => {
          this.activeRun = r;
          this.statuses = nodeStatusMap(r);
        }}>${ico(P.eye)}<span>Show on canvas</span></button>
        ${this.statuses.size ? html`<button class="fb-btn fb-btn--sm" @click=${() => {
          this.statuses = new Map();
          this.activeRun = null;
        }}>Clear</button>` : nothing}
      </div>
    </div>`;
  }

  // files ---------------------------------------------------------------

  private async upload(file: File) {
    const problem = checkUpload(file);
    if (problem) {
      this.fileError = problem;
      return;
    }
    if (!this.host?.uploadFile) return;
    this.fileError = null;
    this.uploading = true;
    try {
      const entry = await this.host.uploadFile(file);
      this.files = [entry, ...this.files.filter((f) => f.id !== entry.id)];
      const sel = this.graph.nodes.find((n) => n.id === this.selectedNode);
      if (sel?.type === "file.input") this.useFile(entry);
      else this.flash("Uploaded");
    } catch (err) {
      this.fileError = errText(err);
    } finally {
      this.uploading = false;
    }
  }

  private useFile(f: FlowFileEntry) {
    const sel = this.graph.nodes.find((n) => n.id === this.selectedNode && n.type === "file.input") ?? this.graph.nodes.find((n) => n.type === "file.input");
    if (!sel) return this.flash("Add a Load a file step first.", "err");
    this.edit(patchConfig(this.graph, sel.id, { source: "kv_upload", kvFileId: f.id }));
    this.selectedNode = sel.id;
    this.flash(`${this.stepName(sel)} now uses ${f.name}`);
  }

  private async unload(f: FlowFileEntry) {
    if (!this.host?.deleteFile) return;
    if (!window.confirm(`Unload ${f.name}? It is deleted now.`)) return;
    try {
      await this.host.deleteFile(f.id);
      this.files = this.files.filter((x) => x.id !== f.id);
    } catch (err) {
      this.flash(errText(err), "err");
    }
  }

  private renderFiles() {
    const types = [...new Set(Object.keys(FLOW_INPUT_MIME).map((e) => (e === "jpeg" ? "jpg" : e)))].map((e) => e.toUpperCase()).join(", ");
    const used = new Set(this.graph.nodes.filter((n) => n.type === "file.input").map((n) => String(n.config.kvFileId ?? "")));
    const hasFileStep = this.graph.nodes.some((n) => n.type === "file.input");
    return html`
      <div class="fb-row">
        <button class="fb-btn fb-btn--primary" ?disabled=${this.uploading || !this.host?.uploadFile || this.readonly} @click=${() => this.uploadInput?.click()}>
          ${ico(this.uploading ? P.loader : P.upload, this.uploading ? "fb-spin" : "")}<span>${this.uploading ? "Uploading..." : "Upload a file"}</span>
        </button>
        <span class="fb-field__help">${types} up to ${formatBytes(FLOW_LIMITS.maxInputFileBytes)}. Files are only read, never run.</span>
        <input class="fb-hidden-input fb-upload" type="file" accept=${FLOW_INPUT_ACCEPT} @change=${(e: Event) => {
          const f = (e.target as HTMLInputElement).files?.[0];
          (e.target as HTMLInputElement).value = "";
          if (f) void this.upload(f);
        }} />
      </div>
      ${this.fileError ? html`<div class="fb-note fb-note--err">${this.fileError}</div>` : nothing}
      ${this.files.length
        ? html`<div class="fb-list">${this.files.map(
            (f) => html`<div class="fb-filerow ${used.has(f.id) ? "fb-filerow--sel" : ""}">
              <span class="fb-filerow__main">
                <div class="fb-filerow__name">${f.name}</div>
                <div class="fb-filerow__s">${f.kind === "input" ? "Uploaded" : f.kind === "output" ? "Made by a run" : "Flow export"} · ${formatBytes(f.size)}${f.expiresAt ? ` · removed ${formatWhen(f.expiresAt)}` : ""}${used.has(f.id) ? " · used in this flow" : ""}</div>
              </span>
              ${f.kind === "input" && hasFileStep && !this.readonly
                ? html`<button class="fb-btn fb-btn--sm" @click=${() => this.useFile(f)}>${ico(P.check)}<span>Use in step</span></button>`
                : nothing}
              ${this.host?.downloadUrl
                ? html`<button class="fb-btn fb-btn--sm" @click=${() => void this.downloadOutput({ id: f.runId ?? "", preview: false } as AnyRun, f.id)}>${ico(P.download)}<span class="fb-lbl-wide">Download</span></button>`
                : nothing}
              ${this.host?.deleteFile && !this.readonly
                ? html`<button class="fb-btn fb-btn--sm fb-btn--danger" @click=${() => void this.unload(f)}>${ico(P.trash)}<span>Unload</span></button>`
                : nothing}
            </div>`,
          )}</div>`
        : html`<div class="fb-empty">No files yet. Upload a CSV or JSON file to use in a Load a file step.</div>`}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-flow-builder": FlowBuilder;
  }
}
