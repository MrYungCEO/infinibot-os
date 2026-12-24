import { createSign, generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  packageErrorDetails,
  paymentMessage,
  planLabel,
} from "../../gateway/server-methods/plugins-packages.js";
import { __setEntitlementPublicKeyForTests } from "../entitlements/store.js";
import { startMockRegistry, type MockRegistry } from "./mock-registry.js";
import { fixturePackageZip } from "./package-fixtures.js";
import { PaymentRequiredError } from "./registry-client.js";
import { fetchRegistryPackage, paymentEntitlementContext } from "./updates.js";

// A registry 402 must not tell a member with a valid KinglyVault plan that
// their plan doesn't include the plugin (owner bug 2026-11-09).

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function sign(payload: Record<string, unknown>) {
  const head = `${b64({ alg: "RS256", typ: "JWT" })}.${b64(payload)}`;
  const s = createSign("RSA-SHA256");
  s.update(head);
  return `${head}.${s.sign(privateKey).toString("base64url")}`;
}
const nowSec = () => Math.floor(Date.now() / 1000);
const token = (ent: unknown[], exp = nowSec() + 14 * 86400) =>
  sign({
    iss: "kinglyvault",
    aud: "infinibot-plugins",
    sub: "user_test",
    iat: nowSec(),
    exp,
    ent,
  });
const CEO = [{ p: "*", src: "plan:ceo", until: null }];

beforeAll(() =>
  __setEntitlementPublicKeyForTests(publicKey.export({ type: "spki", format: "pem" }).toString()),
);
afterAll(() => __setEntitlementPublicKeyForTests(null));

describe("paymentEntitlementContext", () => {
  it("a CEO token covering the plugin → valid, with its plan source", () => {
    const ctx = paymentEntitlementContext("pro-tool", token(CEO), true);
    expect(ctx).toMatchObject({ sent: true, state: "valid", source: "plan:ceo", until: null });
    expect(ctx.tokenExpiresAt).toMatch(/^\d{4}-/);
  });
  it("no token → none; a garbage token → invalid; a lapsed purchase → expired", () => {
    expect(paymentEntitlementContext("pro-tool", undefined, false).state).toBe("none");
    expect(paymentEntitlementContext("pro-tool", "a.b.c", true).state).toBe("invalid");
    const lapsed = token([{ p: "pro-tool", src: "purchase", until: nowSec() - 60 }]);
    expect(paymentEntitlementContext("pro-tool", lapsed, true).state).toBe("expired");
  });
});

describe("402 copy", () => {
  it("rejected (member has the plan) never says the plan doesn't include it", () => {
    const err = new PaymentRequiredError("infinitrade", null, "payment_required");
    err.entitlement = paymentEntitlementContext("infinitrade", token(CEO), true);
    const d = packageErrorDetails(err);
    expect(d).toMatchObject({
      code: "payment_required",
      reason: "rejected",
      action: "retry",
      plan: "CEO",
      entitlementSent: true,
      serverError: "payment_required",
    });
    expect(JSON.stringify(d)).not.toMatch(/eyJ/); // never the token
    const msg = paymentMessage(err);
    expect(msg).toMatch(/your plan: CEO/);
    expect(msg).toMatch(/not your plan/);
    expect(msg).not.toMatch(/doesn't include/);
  });
  it("no access on this device → connect / unlock copy", () => {
    const err = new PaymentRequiredError("infinitrade", "https://x.example/buy");
    expect(packageErrorDetails(err)).toMatchObject({ reason: "none", action: "unlock" });
    expect(paymentMessage(err)).toMatch(/no KinglyVault access/);
  });
  it("planLabel", () => {
    expect(planLabel("plan:ceo")).toBe("CEO");
    expect(planLabel("purchase")).toBe("Purchased");
    expect(planLabel(null)).toBeNull();
  });
});

describe("fetchRegistryPackage attaches the install's entitlement to a 402", () => {
  let server: MockRegistry | undefined;
  afterAll(async () => server?.close());
  it("sent + valid CEO token, registry still 402 → rejected", async () => {
    const zip = await fixturePackageZip({ id: "pro-tool", name: "Pro Tool", version: "2.0.0" });
    server = await startMockRegistry([
      {
        releases: [{ zip }],
        firstParty: true,
        pricing: { model: "paid", priceCents: 900 },
        tokens: [],
      },
    ]);
    const env = { INFINIBOT_PLUGIN_REGISTRY_URL: server.url } as NodeJS.ProcessEnv;
    const err = await fetchRegistryPackage({
      id: "pro-tool",
      registryUrl: server.url,
      hostVersion: "2026.11.9",
      env,
      entitlement: () => token(CEO),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaymentRequiredError);
    const ctx = (err as PaymentRequiredError).entitlement;
    expect(ctx).toMatchObject({ sent: true, state: "valid", source: "plan:ceo" });
    expect(packageErrorDetails(err).reason).toBe("rejected");
  });
});

describe("Cloud workspace 402 copy (fleet tenant auth)", () => {
  const cloudErr = (workspace?: { plan: string | null; ceo: boolean; label: string | null }) => {
    const e = new PaymentRequiredError("infinitrade", null, "payment_required");
    e.entitlement = {
      sent: true,
      state: "none",
      tokenExpiresAt: null,
      cloud: true,
    };
    if (workspace) e.workspace = workspace;
    return e;
  };
  it("a CEO workspace the store refused: on our side, never 'plan doesn't include'", () => {
    const e = cloudErr({ plan: "ceo", ceo: true, label: "KinglyVault CEO" });
    expect(paymentMessage(e)).toMatch(/Cloud workspace's access.*KinglyVault CEO.*not your plan/);
    expect(paymentMessage(e)).not.toMatch(/doesn't include/);
    expect(packageErrorDetails(e)).toMatchObject({
      reason: "rejected",
      cloud: true,
      plan: "KinglyVault CEO",
      workspacePlan: "ceo",
    });
  });
  it("an older registry that didn't recognise the workspace: neutral 'rejected', not 'no plan'", () => {
    const e = cloudErr();
    expect(packageErrorDetails(e)).toMatchObject({
      reason: "rejected",
      cloud: true,
    });
    expect(paymentMessage(e)).not.toMatch(/doesn't include|no KinglyVault access/);
  });
  it("a workspace whose detected plan really doesn't include it says which plan", () => {
    const e = cloudErr({ plan: "free", ceo: false, label: "KinglyVault Free" });
    expect(packageErrorDetails(e)).toMatchObject({
      reason: "none",
      workspacePlan: "free",
    });
    expect(paymentMessage(e)).toMatch(/workspace's plan \(free\)/);
  });
});
