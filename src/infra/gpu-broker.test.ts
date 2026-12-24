import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { residentReady, withGpuLease } from "./gpu-broker.js";

const prev = process.env.INFINIBOT_GPU_BROKER;
afterEach(() => {
  process.env.INFINIBOT_GPU_BROKER = prev;
});

describe("gpu-broker client", () => {
  it("runs the work directly when no broker is listening", async () => {
    process.env.INFINIBOT_GPU_BROKER = "http://127.0.0.1:9"; // closed port
    const r = await withGpuLease("comfyui-image", "test", async (lease) =>
      lease === null ? "direct" : "leased",
    );
    expect(r).toBe("direct");
    expect(await residentReady()).toBeNull();
  });

  it("acquires (waiting while queued), heartbeats and always releases — also when the work throws", async () => {
    const calls: string[] = [];
    let polls = 0;
    const srv = http.createServer((req, res) => {
      calls.push(`${req.method} ${req.url}`);
      res.setHeader("content-type", "application/json");
      if (req.method === "POST" && req.url === "/v1/leases")
        return res.end(
          JSON.stringify({ id: "l1", profile: "comfyui-image", status: "queued", etaSec: 3 }),
        );
      if (req.method === "GET" && req.url?.startsWith("/v1/leases/l1"))
        return res.end(
          JSON.stringify({
            id: "l1",
            profile: "comfyui-image",
            status: ++polls > 1 ? "granted" : "queued",
          }),
        );
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    process.env.INFINIBOT_GPU_BROKER = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    const waits: string[] = [];
    await expect(
      withGpuLease(
        "comfyui-image",
        "test",
        async (l) => {
          expect(l?.id).toBe("l1");
          throw new Error("boom");
        },
        { onWait: (l) => waits.push(l.status) },
      ),
    ).rejects.toThrow("boom");
    srv.close();
    expect(waits).toEqual(["queued", "queued"]);
    expect(calls).toContain("POST /v1/leases/l1/release");
  });
});
