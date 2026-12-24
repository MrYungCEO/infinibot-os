/**
 * Harness for <office-asset-picker> (screenshots / manual QA without a gateway).
 *   /office-asset-picker-harness.html?tab=upload|flypic&state=idle|preview|done|generating
 * RPCs are mocked; the library grid and the upload preview use real FlyPic
 * library images (copied to ui/public/__office-harness/, not committed).
 */
import "../ui/components/office-asset-picker";
import type { OfficeAssetPicker } from "../ui/components/office-asset-picker";
import type { OfficeClient } from "../ui/views/office3d/office-client";

// Downscaled local copies of real FlyPic library images (the CDN sends no
// CORS headers, so the upload-preview fetch needs a same-origin file).
const LIB = Array.from({ length: 9 }, (_, i) => ({
  id: `item-${i}`,
  url: `/__office-harness/lib-${i}.png`,
  prompt: "FlyPic library image",
  type: "image",
}));

const q = new URLSearchParams(location.search);
const tab = q.get("tab") === "flypic" ? "flypic" : "upload";
const state = q.get("state") ?? "idle";
const never = () => new Promise<never>(() => {});

const client = {
  assetUpload: async () => ({ url: "/office-assets/agent-image-demo.png" }),
  assetGenerate: () => never(),
} as unknown as OfficeClient;

const el = document.getElementById("picker") as OfficeAssetPicker;
el.kind = (q.get("kind") as OfficeAssetPicker["kind"]) ?? "agent-image";
el.agentId = q.get("agent") ?? "main";
el.client = client;
el.feedRpc = async () => ({ connected: true, items: LIB });
el.tab = tab;
el.addEventListener("asset-selected", (e) => console.log("asset-selected", (e as CustomEvent).detail));

(async () => {
  await el.updateComplete;
  const any = el as unknown as Record<string, unknown> & { pickFile(f: File): void; upload(): Promise<void>; generate(): Promise<void> };
  if (tab === "upload" && (state === "preview" || state === "done")) {
    const blob = await (await fetch(LIB[2]!.url)).blob();
    any.pickFile(new File([blob], "nova-avatar.png", { type: "image/png" }));
    if (state === "done") await any.upload();
  }
  if (tab === "flypic" && state === "generating") {
    any.prompt = "A confident trader in a navy suit with gold accents";
    void any.generate();
  }
  // Wait for every thumbnail / preview inside the shadow root to decode.
  await new Promise((r) => setTimeout(r, 300));
  const imgs = [...(el.shadowRoot?.querySelectorAll("img") ?? [])];
  await Promise.all(imgs.map((img) => (img.complete ? null : new Promise((r) => img.addEventListener("load", r, { once: true })))));
  document.body.dataset.ready = "1";
})();
