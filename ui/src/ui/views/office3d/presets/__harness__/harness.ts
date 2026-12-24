/**
 * Verification harness (dev-only, not bundled): renders a preset with the
 * preview renderer and optionally docks <office-editor> beside it.
 *   ?preset=<id>&lighting=<mode>&editor=1&tab=<tab>&label=0
 */
import "../../editor/office-editor";
import type { OfficeEditor } from "../../editor/office-editor";
import { createMemoryRpcPort } from "../../editor/rpc-port";
import { bindScene } from "../../editor/scene-port";
import type { LightingMode, OfficePresetId } from "../../types";
import { applyPreset, getPreset } from "../index";
import { createPreviewRenderer } from "../preview-renderer";

const q = new URLSearchParams(location.search);
const presetId = (q.get("preset") ?? "classic-agency") as OfficePresetId;
const agents = [
  { id: "main", name: "Jarvis" },
  { id: "coder", name: "Codey" },
  { id: "researcher", name: "Olivia" },
  { id: "designer", name: "Mika" },
  { id: "marketer", name: "Rex" },
  { id: "analyst", name: "Nova" },
  { id: "ops", name: "Atlas" },
  { id: "sales", name: "Vega" },
];
const layout = applyPreset(presetId, { agents, now: Date.now(), lighting: (q.get("lighting") as LightingMode) || undefined });

const canvas = document.getElementById("c") as HTMLCanvasElement;
const view = document.getElementById("view") as HTMLDivElement;
const r = createPreviewRenderer(canvas);
bindScene(r);
const label = document.getElementById("label")!;
const p = getPreset(presetId);
label.innerHTML = `<b>${p?.name ?? presetId}</b><span>${p?.tagline ?? ""}</span>`;
if (q.get("label") === "0") label.remove();
if (q.get("az")) r.setView({ azimuth: Number(q.get("az")) });
if (q.get("el")) r.setView({ elevation: Number(q.get("el")) });
if (q.get("zoom")) r.setView({ zoom: Number(q.get("zoom")) });

if (q.get("editor") === "1") {
  const ed = document.createElement("office-editor") as OfficeEditor;
  ed.rpc = createMemoryRpcPort([layout]);
  ed.layout = layout;
  ed.availableAgents = agents;
  if (q.get("tab")) ed.tab = q.get("tab") as OfficeEditor["tab"];
  document.getElementById("stage")!.appendChild(ed);
  ed.addEventListener("layout-change", (e) => r.setLayout((e as CustomEvent).detail.layout));
}

function fit() {
  r.resize(view.clientWidth, view.clientHeight);
}
new ResizeObserver(fit).observe(view);
r.setLayout(layout);
fit();
let frames = 0;
// Render a few frames for the screenshot, then only on demand (software GL is slow).
function loop() {
  r.render();
  if (++frames === 3) (window as unknown as { __ready: boolean }).__ready = true;
  if (frames < 3 || q.get("animate") === "1") requestAnimationFrame(loop);
}
loop();
