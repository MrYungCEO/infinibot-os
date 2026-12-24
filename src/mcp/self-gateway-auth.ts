/**
 * The credential a loopback client (the InfiniBot MCP server a CLI spawns)
 * needs to reach THIS gateway. Resolved the same way the gateway resolves its
 * own auth (src/gateway/auth.ts resolveGatewayAuth): `gateway.auth.*` in the
 * config first, then INFINIBOT_GATEWAY_TOKEN / INFINIBOT_GATEWAY_PASSWORD.
 *
 * Why it exists: a Cloud member Machine gets its token ONLY from the
 * environment (deploy/fly/gateway/entrypoint.sh) and has no gateway.auth in its
 * config. The MCP entries read the config alone, so the MCP server dialled the
 * gateway with no credential ("unauthorized: gateway token missing"), listed 0
 * tools, and the member's first Claude Code message ended in MCP "Connection
 * closed" + "Claude Code didn't answer in time".
 */
export type SelfGatewayCredentials = { token?: string; password?: string };

/** A member's redacted config view (src/saas/tenant-config.ts REDACTED) is not a credential. */
const REDACTED = "__REDACTED__";

function clean(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() && v.trim() !== REDACTED ? v.trim() : undefined;
}

export function resolveSelfGatewayCredentials(
  cfg: { gateway?: { auth?: unknown } } | undefined | null,
  env: NodeJS.ProcessEnv = process.env,
): SelfGatewayCredentials {
  const auth = (cfg?.gateway?.auth ?? {}) as { token?: unknown; password?: unknown };
  const token = clean(auth.token) ?? clean(env.INFINIBOT_GATEWAY_TOKEN);
  const password = clean(auth.password) ?? clean(env.INFINIBOT_GATEWAY_PASSWORD);
  return {
    ...(token ? { token } : {}),
    ...(password ? { password } : {}),
  };
}
