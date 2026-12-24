/**
 * Standalone ES-module entry for <ib-flow-builder> (KinglyVault loads this
 * from /vendor/ib-flow-builder/<version>/ib-flow-builder.js).
 * Lit is bundled in; all styles live in shadow DOM.
 */
import { FLOW_BUILDER_TAG, FlowBuilder } from "./flow-builder.js";

export const FLOW_BUILDER_VERSION = "1.0.0";

/** Make sure <ib-flow-builder> is defined (safe to call many times) and return its class. */
export function defineFlowBuilder(): CustomElementConstructor {
  const existing = customElements.get(FLOW_BUILDER_TAG);
  if (existing) return existing;
  customElements.define(FLOW_BUILDER_TAG, FlowBuilder);
  return FlowBuilder;
}

export { FlowBuilder, FLOW_BUILDER_TAG };
export type { FlowTemplate } from "./flow-builder.js";
export { simulateFlow, previewRunSummary } from "./simulate.js";
export {
  FLOW_NODE_SPECS,
  FLOW_NODE_SPEC_BY_TYPE,
  FLOW_CATEGORY_LABEL,
  isRiskyNode,
  defaultConfig,
} from "../../../../../src/shared/flows/catalog.js";
export {
  validateFlowGraph,
  sanitizeGraph,
  topoOrder,
  emptyGraph,
  findSecretLikeStrings,
} from "../../../../../src/shared/flows/graph.js";
export { flowHookSigningString, FLOW_HOOK_HEADERS, FLOW_HOOK_WINDOW_SECONDS } from "../../../../../src/shared/flows/host.js";
export { FLOW_LIMITS, FLOW_INPUT_MIME, FLOW_OUTPUT_FORMATS, FLOW_OUTPUT_MIME, FLOW_SCHEMA_VERSION, KV_FLOW_EVENTS } from "../../../../../src/shared/flows/types.js";
export type * from "../../../../../src/shared/flows/types.js";
export type * from "../../../../../src/shared/flows/host.js";
export type { FlowField, FlowFieldKind, FlowNodeSpec } from "../../../../../src/shared/flows/catalog.js";
