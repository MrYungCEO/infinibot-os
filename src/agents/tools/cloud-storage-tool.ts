// Open-source build stub: the real module is part of the hosted product (see docs/licensing/PRIVATE-SPLIT.md).
import { Type } from "@sinclair/typebox";
import { jsonResult, type AnyAgentTool } from "./common.js";

export function createCloudStorageTool(
  _opts: { agentSessionKey?: string; agentId?: string } = {},
): AnyAgentTool {
  return {
    label: "Cloud storage",
    name: "cloud_storage",
    description: "Workspace storage on the hosted service. Not included in the open-source build.",
    parameters: Type.Object({}),
    execute: async () => jsonResult({ error: "Cloud storage is not part of this build." }),
  };
}
