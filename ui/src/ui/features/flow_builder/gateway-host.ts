/**
 * FlowHost for InfiniBot's own control UI: maps every call to a gateway RPC
 * (`flows.*`, see docs/kv-flows-contract.md §2). Runs always execute on this
 * gateway, so the builder is live; files + webhook log are KV-only features.
 */
import type { GatewayBrowserClient } from "../../gateway";
import type { FlowDoc, FlowHost, FlowRunSummary, FlowSummary } from "../../../../../src/shared/flows/host.js";
import type { FlowIssue } from "../../../../../src/shared/flows/types.js";

type RequestClient = Pick<GatewayBrowserClient, "request">;

const cache = new WeakMap<object, FlowHost>();

export function createGatewayFlowHost(client: RequestClient): FlowHost {
  const hit = cache.get(client);
  if (hit) return hit;
  const rpc = <T>(method: string, params: Record<string, unknown>) => client.request<T>(method, params);
  const host: FlowHost = {
    capabilities: () => ({ live: true, files: false, webhookLog: false }),
    async listFlows() {
      return (await rpc<{ flows: FlowSummary[] }>("flows.list", {})).flows ?? [];
    },
    async getFlow(id) {
      return (await rpc<{ flow: FlowDoc }>("flows.get", { id })).flow;
    },
    async saveFlow(input) {
      const res = await rpc<{ flow: FlowDoc; issues?: FlowIssue[] }>("flows.save", {
        ...(input.id ? { id: input.id } : {}),
        name: input.name,
        ...(input.description ? { description: input.description } : {}),
        graph: input.graph,
      });
      return { flow: res.flow, issues: res.issues ?? [] };
    },
    async deleteFlow(id) {
      await rpc("flows.delete", { id });
    },
    async runFlow(id, opts) {
      return (await rpc<{ run: FlowRunSummary }>("flows.run", { id, ...(opts?.payload ? { payload: opts.payload } : {}) })).run;
    },
    async listRuns(flowId, limit = 20) {
      return (await rpc<{ runs: FlowRunSummary[] }>("flows.runs", { id: flowId, limit })).runs ?? [];
    },
    async getRun(runId) {
      return (await rpc<{ run: FlowRunSummary }>("flows.run.get", { runId })).run;
    },
    async setTriggerEnabled(flowId, nodeId, enabled) {
      await rpc("flows.trigger.set", { id: flowId, nodeId, enabled });
    },
    async revealHookSecret(flowId, nodeId, rotate = false) {
      return rpc<{ secret: string; hookUrl: string }>("flows.hook.secret", { id: flowId, nodeId, rotate });
    },
  };
  cache.set(client, host);
  return host;
}
