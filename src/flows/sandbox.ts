/**
 * Code node sandbox.
 *
 * The member's snippet runs in a separate worker thread, inside a fresh vm
 * context that has NO require, process, import(), fetch, timers, Buffer or
 * file system. Code generation from strings is disabled (no eval / Function
 * inside the context), the worker has a hard heap cap, and the whole call is
 * killed after FLOW_LIMITS.codeTimeoutMs. Data goes in and out as JSON only.
 *
 * Code nodes are still treated as untrusted: nothing they return is executed.
 */
import { Worker } from "node:worker_threads";
import { FLOW_LIMITS } from "../shared/flows/types.js";

const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const vm = require("node:vm");
const { code, itemsJson, timeoutMs } = workerData;
try {
  const ctx = vm.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: "afterEvaluate",
  });
  // Only plain data + safe built-ins are visible.
  vm.runInContext("globalThis.items = JSON.parse(" + JSON.stringify(itemsJson) + ");", ctx, { timeout: timeoutMs });
  const wrapped = "(function(){ 'use strict'; const require = undefined, process = undefined, module = undefined; " +
    code + "\\n})()";
  const result = vm.runInContext(wrapped, ctx, { timeout: timeoutMs, displayErrors: false });
  const out = vm.runInContext("(r) => JSON.stringify(r === undefined ? null : r)", ctx)(result);
  parentPort.postMessage({ ok: true, json: out });
} catch (e) {
  parentPort.postMessage({ ok: false, error: String(e && e.message ? e.message : e).slice(0, 500) });
}
`;

export async function runSandboxedCode(
  code: string,
  items: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  if (code.length > FLOW_LIMITS.maxCodeChars) throw new Error("Code is too long.");
  const timeoutMs = FLOW_LIMITS.codeTimeoutMs;
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: { code, itemsJson: JSON.stringify(items), timeoutMs },
    resourceLimits: {
      maxOldGenerationSizeMb: FLOW_LIMITS.codeMemoryMb,
      maxYoungGenerationSizeMb: 16,
      codeRangeSizeMb: 16,
      stackSizeMb: 4,
    },
    env: {},
    stdout: true,
    stderr: true,
  });
  try {
    const msg = await new Promise<{ ok: boolean; json?: string; error?: string }>(
      (resolve, reject) => {
        const killer = setTimeout(() => {
          void worker.terminate();
          reject(new Error(`Code took longer than ${timeoutMs / 1000} seconds.`));
        }, timeoutMs + 500);
        worker.once("message", (m) => {
          clearTimeout(killer);
          resolve(m as { ok: boolean; json?: string; error?: string });
        });
        worker.once("error", (e: Error) => {
          clearTimeout(killer);
          reject(new Error(`Code crashed: ${e.message}`));
        });
        worker.once("exit", (codeNum) => {
          clearTimeout(killer);
          if (codeNum !== 0) reject(new Error("Code was stopped (too much memory or time)."));
        });
      },
    );
    if (!msg.ok) throw new Error(`Code error: ${msg.error}`);
    const parsed = JSON.parse(msg.json ?? "null") as unknown;
    const arr = Array.isArray(parsed) ? parsed : parsed === null ? [] : [parsed];
    return arr
      .slice(0, FLOW_LIMITS.maxItems)
      .map((v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? (v as Record<string, unknown>)
          : { value: v },
      );
  } finally {
    void worker.terminate();
  }
}
