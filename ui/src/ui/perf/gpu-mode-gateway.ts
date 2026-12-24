/**
 * Gateway side of the `auto` GPU mode: read `localRuntimes.gpuActivity` on
 * every hello, follow its broadcasts, and re-check on a slow timer (events are
 * dropIfSlow, and older gateways don't broadcast at all).
 */

import { getGpuModeState, setLocalLlmActivity } from "./gpu-mode";
import { managedInterval, type SchedulerHandle } from "./visibility-scheduler";

export const GPU_ACTIVITY_EVENT = "localRuntimes.gpuActivity";
const METHOD = "localRuntimes.gpuActivity";

type RequestClient = {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  supports?: (method: string) => boolean;
};

let client: RequestClient | null = null;
let poll: SchedulerHandle | null = null;

async function refresh(): Promise<void> {
  const c = client;
  if (!c) return;
  try {
    const res = await c.request<unknown>(METHOD, {});
    if (c === client) setLocalLlmActivity(res);
  } catch {
    /* older gateway / transient: keep the last answer */
  }
}

/** Called on every gateway hello. */
export function attachGpuModeClient(next: RequestClient | null): void {
  client = next;
  poll?.cancel();
  poll = null;
  if (!next) return;
  if (typeof next.supports === "function" && !next.supports(METHOD)) {
    // Gateway predates the signal: nothing is "active" as far as we know.
    if (getGpuModeState().localLlm?.active) setLocalLlmActivity({ active: false, runtimes: [] });
    return;
  }
  void refresh();
  poll = managedInterval(() => void refresh(), 45_000, { hiddenMs: 180_000 });
}

/** Route a gateway event; true when it was the GPU-activity broadcast. */
export function handleGpuModeEvent(event: string, payload: unknown): boolean {
  if (event !== GPU_ACTIVITY_EVENT) return false;
  setLocalLlmActivity(payload);
  return true;
}
