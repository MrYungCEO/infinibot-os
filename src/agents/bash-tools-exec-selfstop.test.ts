import { describe, expect, it } from "vitest";
import { matchSelfStop } from "./bash-tools.exec.js";

const BLOCKED: string[] = [
  "infinibot gateway stop",
  "infinibot gateway shutdown",
  "systemctl --user stop infinibot-watchdog",
  "systemctl stop infinibot-gateway.service",
];

describe("matchSelfStop — self-preservation guard", () => {
  it("blocks self-stop commands", () => {
    for (const cmd of BLOCKED) {
      expect(matchSelfStop(cmd), cmd).not.toBe(null);
    }
  });

  it("does NOT block restart, status, or unrelated processes", () => {
    for (const cmd of [
      "systemctl --user restart infinibot-watchdog",
      "systemctl --user status infinibot-watchdog",
      "infinibot gateway start",
      "curl -s http://127.0.0.1:18789/health",
      "pkill -f some-other-thing",
      "",
    ]) {
      expect(matchSelfStop(cmd), cmd).toBe(null);
    }
  });
});
