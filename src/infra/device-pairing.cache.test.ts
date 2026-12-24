import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  approveDevicePairing,
  ensureDeviceToken,
  getPairedDevice,
  listDevicePairing,
  requestDevicePairing,
  resetDevicePairingCacheForTests,
  updatePairedDeviceMetadata,
  verifyDeviceToken,
} from "./device-pairing.js";

async function pairedDevice(baseDir: string) {
  const req = await requestDevicePairing(
    { deviceId: "dev-1", publicKey: "pk-1", role: "operator", scopes: ["operator.admin"] },
    baseDir,
  );
  await approveDevicePairing(req.request.requestId, baseDir);
  const token = await ensureDeviceToken({
    deviceId: "dev-1",
    role: "operator",
    scopes: ["operator.admin"],
    baseDir,
  });
  return token!;
}

const pairedFile = (baseDir: string) => join(baseDir, "devices", "paired.json");

describe("device pairing — connect path does not rewrite paired.json", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetDevicePairingCacheForTests();
  });

  test("same metadata on reconnect is a no-op write", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "ib-pairing-cache-"));
    await pairedDevice(baseDir);
    const meta = {
      displayName: "Chrome",
      platform: "Linux x86_64",
      clientId: "infinibot-control-ui",
      role: "operator",
      scopes: ["operator.admin"],
    };
    await updatePairedDeviceMetadata("dev-1", meta, baseDir);
    const before = await stat(pairedFile(baseDir));
    await new Promise((r) => setTimeout(r, 25));
    await updatePairedDeviceMetadata("dev-1", meta, baseDir);
    const after = await stat(pairedFile(baseDir));
    expect(after.mtimeMs).toBe(before.mtimeMs);
    // A real change still persists.
    await updatePairedDeviceMetadata("dev-1", { ...meta, remoteIp: "100.64.0.9" }, baseDir);
    const onDisk = JSON.parse(await readFile(pairedFile(baseDir), "utf8"));
    expect(onDisk["dev-1"].remoteIp).toBe("100.64.0.9");
  });

  test("verifyDeviceToken persists lastUsedAtMs at most every 10 min, memory stays exact", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "ib-pairing-cache-"));
    const token = await pairedDevice(baseDir);
    const ok = () =>
      verifyDeviceToken({
        deviceId: "dev-1",
        token: token.token,
        role: "operator",
        scopes: ["operator.admin"],
        baseDir,
      });
    expect((await ok()).ok).toBe(true); // first use is written
    const first = JSON.parse(await readFile(pairedFile(baseDir), "utf8"))["dev-1"].tokens.operator
      .lastUsedAtMs as number;
    expect(first).toBeGreaterThan(0);
    const mtime = (await stat(pairedFile(baseDir))).mtimeMs;
    await new Promise((r) => setTimeout(r, 25));
    expect((await ok()).ok).toBe(true);
    expect((await stat(pairedFile(baseDir))).mtimeMs).toBe(mtime);
    const mem = await getPairedDevice("dev-1", baseDir);
    expect(mem?.tokens?.operator?.lastUsedAtMs).toBeGreaterThanOrEqual(first);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    expect((await ok()).ok).toBe(true);
    const later = JSON.parse(await readFile(pairedFile(baseDir), "utf8"))["dev-1"].tokens.operator
      .lastUsedAtMs as number;
    expect(later).toBeGreaterThan(first + 10 * 60 * 1000);
  });

  test("a wrong token is still rejected from the cache", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "ib-pairing-cache-"));
    await pairedDevice(baseDir);
    const res = await verifyDeviceToken({
      deviceId: "dev-1",
      token: "nope",
      role: "operator",
      scopes: ["operator.admin"],
      baseDir,
    });
    expect(res).toEqual({ ok: false, reason: "token-mismatch" });
  });

  test("an edit by another process (CLI revoke) is picked up", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "ib-pairing-cache-"));
    const token = await pairedDevice(baseDir);
    const onDisk = JSON.parse(await readFile(pairedFile(baseDir), "utf8"));
    onDisk["dev-1"].tokens.operator.revokedAtMs = Date.now();
    onDisk["dev-1"].displayName = "edited elsewhere";
    await new Promise((r) => setTimeout(r, 25));
    await writeFile(pairedFile(baseDir), JSON.stringify(onDisk, null, 2));
    const res = await verifyDeviceToken({
      deviceId: "dev-1",
      token: token.token,
      role: "operator",
      scopes: ["operator.admin"],
      baseDir,
    });
    expect(res).toEqual({ ok: false, reason: "token-revoked" });
    expect((await getPairedDevice("dev-1", baseDir))?.displayName).toBe("edited elsewhere");
  });

  test("callers get copies — mutating a result never leaks into the cache", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "ib-pairing-cache-"));
    await pairedDevice(baseDir);
    const d = await getPairedDevice("dev-1", baseDir);
    d!.tokens!.operator!.token = "tampered";
    const list = await listDevicePairing(baseDir);
    list.paired[0]!.publicKey = "tampered";
    const again = await getPairedDevice("dev-1", baseDir);
    expect(again?.tokens?.operator?.token).not.toBe("tampered");
    expect(again?.publicKey).toBe("pk-1");
  });
});
