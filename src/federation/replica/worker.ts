/**
 * Replica worker thread: owns the journal + store connections and runs every
 * replica operation one at a time, off the gateway's event loop.
 * Protocol: { id, op, args } → { id, ok, result | error }; logs → { log }.
 */

import { parentPort } from "node:worker_threads";
import * as local from "./local-node.js";

if (!parentPort) throw new Error("replica worker must run in a worker thread");
const port = parentPort;

local.setReplicaLogger({
  info: (msg) => port.postMessage({ log: { level: "info", msg } }),
  warn: (msg) => port.postMessage({ log: { level: "warn", msg } }),
});

type Op = "scan" | "masterExchange" | "satelliteSync" | "status" | "snapshot";

const ops: Record<Op, (args: any) => Promise<unknown>> = {
  scan: (a) => local.scanNow(Boolean(a?.force)),
  masterExchange: (a) => local.masterExchange(a),
  satelliteSync: (a) => local.runSatelliteSyncOnce(a),
  status: () => local.replicaStatus(),
  snapshot: (a) => local.snapshotNow(a?.label),
};

let chain: Promise<unknown> = Promise.resolve();

port.on("message", (msg: { id: number; op: Op; args?: unknown }) => {
  chain = chain.then(async () => {
    try {
      const fn = ops[msg.op];
      if (!fn) throw new Error(`unknown op ${msg.op}`);
      port.postMessage({ id: msg.id, ok: true, result: await fn(msg.args) });
    } catch (err) {
      port.postMessage({
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
});
