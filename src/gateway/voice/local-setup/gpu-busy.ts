/**
 * Turn a speech-to-text "CUDA out of memory" failure into a plain answer for
 * the browser: who holds the graphics card and the ways out. Also records the
 * error on the local voice pipeline so Setup › Voice shows it live.
 */

import {
  checkGpu,
  explainGpuBusy,
  isGpuOutOfMemory,
  realGpuCheckDeps,
  type GpuFix,
  type GpuProcess,
} from "./gpu-check.js";
import { realExec } from "./detect.js";

export interface GpuBusyBody {
  error: string;
  code: "gpu_busy";
  holders: Array<Pick<GpuProcess, "label" | "usedMb" | "container">>;
  fixes: GpuFix[];
  fixHere: string;
}

/**
 * `status`: the upstream HTTP status. A CUDA OOM text always counts; a bare
 * 5xx counts when the GPU is nearly full right now (Speaches often answers
 * just "Internal Server Error").
 */
export async function gpuBusyResponse(
  upstreamBody: string,
  status = 500,
): Promise<GpuBusyBody | null> {
  const oom = isGpuOutOfMemory(upstreamBody);
  if (!oom && status < 500) return null;
  let message = "Your graphics card ran out of memory for speech-to-text.";
  let holders: GpuBusyBody["holders"] = [];
  let fixes: GpuFix[] = [];
  try {
    const gpu = await checkGpu(realGpuCheckDeps(realExec));
    if (!oom && !(gpu.available && gpu.busy)) return null;
    const e = explainGpuBusy(gpu);
    message = oom
      ? e.message
      : `Speech-to-text failed while your graphics card is nearly full, so it most likely ran out of memory. ${e.message.replace(/^Your graphics card ran out of memory for speech-to-text\.\s*/, "")}`.trim();
    fixes = e.fixes;
    holders = e.holders.slice(0, 5).map((h) => ({
      label: h.label,
      usedMb: h.usedMb,
      ...(h.container ? { container: h.container } : {}),
    }));
  } catch {
    // Can't read the GPU: only a clear CUDA OOM text is answered here.
    if (!oom) return null;
  }
  try {
    const { peekLocalVoicePipeline } = await import("./pipeline.js");
    peekLocalVoicePipeline()?.noteError(
      "stt",
      oom
        ? upstreamBody.slice(0, 400)
        : `speech-to-text HTTP ${status}: ${upstreamBody.slice(0, 300)}`,
    );
  } catch {
    /* status display only */
  }
  return {
    error: message,
    code: "gpu_busy",
    holders,
    fixes,
    fixHere: "Setup › Voice → Local voice",
  };
}
