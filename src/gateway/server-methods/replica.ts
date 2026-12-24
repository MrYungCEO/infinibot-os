/**
 * Federation replica sync RPCs.
 *   replica.status    → journal stats, peers, pending, last satellite round
 *   replica.syncNow   → satellite: run one exchange with the master now
 *                       master: scan local stores now
 *   replica.snapshot  → back up this node's replicated state (timestamped folder)
 */

import type { GatewayRequestHandlers } from "./types.js";

export const replicaHandlers: GatewayRequestHandlers = {
  "replica.status": async ({ respond }) => {
    try {
      const { replicaWorker } = await import("../../federation/replica/gateway-integration.js");
      respond(true, await replicaWorker.status());
    } catch (err) {
      respond(false, undefined, { code: "UNAVAILABLE", message: String(err) });
    }
  },
  "replica.syncNow": async ({ respond }) => {
    try {
      const m = await import("../../federation/replica/gateway-integration.js");
      const { loadConfig } = await import("../../config/config.js");
      if (loadConfig().federation?.mode === "satellite") {
        const { readSatelliteCredential } = await import("../../federation/paired-devices.js");
        const { getFederationSatellite } = await import("../../federation/satellite.js");
        const sat = getFederationSatellite?.() as unknown as {
          config?: { masterUrl?: string };
        } | null;
        const masterUrl = sat?.config?.masterUrl ?? readSatelliteCredential()?.masterUrl;
        const token = readSatelliteCredential()?.token;
        if (!masterUrl || !token) {
          respond(false, undefined, { code: "UNAVAILABLE", message: "not paired with a master" });
          return;
        }
        respond(true, await m.replicaWorker.satelliteSync({ masterUrl, token }));
        return;
      }
      respond(true, { role: "master", scan: await m.replicaWorker.scan(true) });
    } catch (err) {
      respond(false, undefined, { code: "UNAVAILABLE", message: String(err) });
    }
  },
  "replica.snapshot": async ({ respond }) => {
    try {
      const { replicaWorker } = await import("../../federation/replica/gateway-integration.js");
      respond(true, await replicaWorker.snapshot("replica-snapshot"));
    } catch (err) {
      respond(false, undefined, { code: "UNAVAILABLE", message: String(err) });
    }
  },
};
