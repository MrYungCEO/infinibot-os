/**
 * The MCP server a routed CLI turn spawns must carry the credential the
 * gateway really accepts. A Cloud member Machine has its token only in
 * INFINIBOT_GATEWAY_TOKEN (no gateway.auth in config); before this the entry
 * had none, the MCP server got "unauthorized: gateway token missing", listed
 * 0 tools and the first Claude Code message failed ("Connection closed" ->
 * subscription_timeout). Reproduced on the canary: rootcause/canary-probe.txt.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildInfinibotStdioEntry } from "../agents/cli-runner/mcp.js";
import { resolveSelfGatewayCredentials } from "./self-gateway-auth.js";

describe("resolveSelfGatewayCredentials", () => {
  it("Cloud Machine: no gateway.auth in config -> the env token the gateway runs with", () => {
    expect(resolveSelfGatewayCredentials({}, { INFINIBOT_GATEWAY_TOKEN: "fleet-abc" })).toEqual({
      token: "fleet-abc",
    });
  });
  it("config wins over env (same precedence as src/gateway/auth.ts)", () => {
    expect(
      resolveSelfGatewayCredentials(
        { gateway: { auth: { token: " cfg-tok " } } },
        { INFINIBOT_GATEWAY_TOKEN: "env-tok" },
      ),
    ).toEqual({ token: "cfg-tok" });
  });
  it("password from env when the config has none", () => {
    expect(resolveSelfGatewayCredentials(undefined, { INFINIBOT_GATEWAY_PASSWORD: "pw" })).toEqual({
      password: "pw",
    });
  });
  it("a redacted member view is not a credential; blanks are ignored", () => {
    expect(
      resolveSelfGatewayCredentials(
        { gateway: { auth: { token: "__REDACTED__", password: "  " } } },
        { INFINIBOT_GATEWAY_TOKEN: "env-tok" },
      ),
    ).toEqual({ token: "env-tok" });
    expect(resolveSelfGatewayCredentials({}, {})).toEqual({});
  });
});

describe("buildInfinibotStdioEntry on a Cloud Machine", () => {
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    saved = {
      t: process.env.INFINIBOT_GATEWAY_TOKEN,
      p: process.env.INFINIBOT_GATEWAY_PORT,
    };
    process.env.INFINIBOT_GATEWAY_TOKEN = "fleet-boot-token";
    process.env.INFINIBOT_GATEWAY_PORT = "18080";
  });
  afterEach(() => {
    if (saved.t === undefined) delete process.env.INFINIBOT_GATEWAY_TOKEN;
    else process.env.INFINIBOT_GATEWAY_TOKEN = saved.t;
    if (saved.p === undefined) delete process.env.INFINIBOT_GATEWAY_PORT;
    else process.env.INFINIBOT_GATEWAY_PORT = saved.p;
  });
  it("hands the MCP server the env token and the internal port", () => {
    const entry = buildInfinibotStdioEntry({} as never, "agent:main:main");
    expect(entry.env.MOLTBOT_GATEWAY_URL).toBe("ws://127.0.0.1:18080");
    expect(entry.env.MOLTBOT_GATEWAY_TOKEN).toBe("fleet-boot-token");
  });
});
