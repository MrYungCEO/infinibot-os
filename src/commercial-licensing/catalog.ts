// Open-source build stub: the real module is part of the hosted product (see LICENSING.md).
export const COMMERCIAL_LICENSE_VERSION = "1.0";
export const COMMERCIAL_LICENSOR = "InfiniBot";
export const COMMERCIAL_LICENSE_AGREEMENT_URL = "";
export const COMMERCIAL_LICENSE_ISSUER = "";
export const COMMERCIAL_LICENSE_AUDIENCE = "infinibot-commercial";
export const COMMERCIAL_LICENSE_KEY_ID = "";
export const COMMERCIAL_LICENSE_GRACE_DAYS = 14;
export type CommercialTierId = "indie" | "business" | "agency" | "enterprise";
export type CommercialTier = any;
export const COMMERCIAL_TIERS: readonly CommercialTier[] = [];
export function commercialUsesForTier(_id: CommercialTierId, _whiteLabel: boolean): string[] {
  return [];
}
export function commercialTier(_id: unknown): CommercialTier | null {
  return null;
}
export function licenseExpirySeconds(issuedAtSeconds: number, years = 1): number {
  return issuedAtSeconds + years * 365 * 86400;
}
