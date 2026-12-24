import { describe, expect, it } from "vitest";
import { isStaticHostPath } from "../gateway-endpoint.ts";

describe("static host paths (cloud fetch routing)", () => {
  it("keeps the daily-usage meter and the voice broker on the static host", () => {
    expect(isStaticHostPath("/api/usage")).toBe(true);
    expect(isStaticHostPath("/api/usage/heartbeat")).toBe(true);
    expect(isStaticHostPath("/api/voice/connection-details")).toBe(true);
    expect(isStaticHostPath("/api/stt")).toBe(false); // a gateway route
  });

});
