import { describe, expect, it } from "vitest";
import { normalizeFrame } from "../../views/office3d/comms-model";
import { AUDIT_HEX, REPORT_HEX, worldCommsVisuals } from "./world-comms";

const onMap = new Set(["agent:main:subagent:a", "agent:main:main"]);
const place = (k?: string) => (!k ? undefined : onMap.has(k) ? k : /^agent:main:/.test(k) ? "agent:main:main" : k === "operator" ? "__core" : undefined);

describe("mesh world comms parity", () => {
  it("in-audit ring, verdict ring + gold report beam to the spawner", () => {
    const [rev] = normalizeFrame({ event: "verification.completion", payload: { childSessionKey: "agent:main:subagent:a", state: "reviewing", label: "Ship VG" } });
    expect(worldCommsVisuals(rev!, place)).toEqual([expect.objectContaining({ kind: "ring", at: "agent:main:subagent:a", color: AUDIT_HEX })]);
    const [ver] = normalizeFrame({ event: "verification.completion", payload: { childSessionKey: "agent:main:subagent:a", requesterSessionKey: "agent:main:mcp-x", state: "verified", verdict: "VERIFIED" } });
    const v = worldCommsVisuals(ver!, place);
    expect(v.map((x) => x.kind)).toEqual(["ring", "beam"]);
    expect(v[1]).toMatchObject({ from: "agent:main:subagent:a", to: "agent:main:main", color: REPORT_HEX });
    const [fail] = normalizeFrame({ event: "verification.completion", payload: { childSessionKey: "agent:main:subagent:a", requesterSessionKey: "agent:main:mcp-x", state: "failed" } });
    expect(worldCommsVisuals(fail!, place).map((x) => x.kind)).toEqual(["ring"]);
  });

  it("operator / agent mail become beams; unknown targets draw nothing", () => {
    const [op] = normalizeFrame({ event: "subagent.message", payload: { sessionKey: "agent:main:subagent:a", text: "add tests", from: "operator", status: "queued" } });
    expect(worldCommsVisuals(op!, place)[0]).toMatchObject({ kind: "beam", from: "__core", to: "agent:main:subagent:a" });
    const [mail] = normalizeFrame({ event: "agent.mail", payload: { fromAgentId: "scout", toAgentId: "nobody", text: "x" } });
    expect(worldCommsVisuals(mail!, place)).toEqual([]);
  });
});
