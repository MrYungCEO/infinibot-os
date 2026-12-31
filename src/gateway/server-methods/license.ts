// Open-source build: offline Ed25519 Suite License + commercial license handlers.
import {
  activateCommercialLicense,
  commercialLicenseStatus,
} from "../../commercial-licensing/local.js";
import {
  SUITE_PLANS,
  SUITE_PRICING_URL,
  saveSuiteLicense,
  verifySuiteLicense,
} from "../../licensing/suite-license.js";
import type { GatewayRequestHandlers } from "./types.js";

export const licenseHandlers: GatewayRequestHandlers = {
  // Advisory proof of a commercial grant, read from the local state dir. Never gates use.
  "license.commercial.status": async ({ respond }) => {
    try {
      respond(true, commercialLicenseStatus());
    } catch (err) {
      respond(false, undefined, { code: "INTERNAL_ERROR", message: String(err) });
    }
  },
  "license.commercial.activate": async ({ params, respond, context }) => {
    try {
      const token = typeof params?.token === "string" ? params.token : "";
      const result = activateCommercialLicense(token);
      if (!result.valid) {
        respond(false, undefined, {
          code: "INVALID_LICENSE",
          message: result.reason ?? "License verification failed",
        });
        return;
      }
      context.broadcast("license.commercial.updated", result);
      respond(true, result);
    } catch (err) {
      respond(false, undefined, { code: "INTERNAL_ERROR", message: String(err) });
    }
  },
  // Unified Suite License (InfiniBot + RoboVoice + FlyPic) verified offline via Ed25519.
  "license.suite.status": async ({ respond }) => {
    try {
      const result = verifySuiteLicense();
      respond(true, {
        installed: result.source !== null,
        ...result,
        plans: SUITE_PLANS,
        pricingUrl: SUITE_PRICING_URL,
      });
    } catch (err) {
      respond(false, undefined, { code: "INTERNAL_ERROR", message: String(err) });
    }
  },
  "license.suite.activate": async ({ params, respond, context }) => {
    try {
      const token = typeof params?.token === "string" ? params.token : "";
      const saved = saveSuiteLicense(token);
      if (!saved.ok) {
        respond(false, undefined, {
          code: "INVALID_LICENSE",
          message: saved.verification.reason ?? "Suite license verification failed",
        });
        return;
      }
      context.broadcast("license.suite.updated", saved.verification);
      respond(true, {
        installed: true,
        ...saved.verification,
      });
    } catch (err) {
      respond(false, undefined, { code: "INTERNAL_ERROR", message: String(err) });
    }
  },
};
