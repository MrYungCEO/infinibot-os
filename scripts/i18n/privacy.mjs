/**
 * Privacy filter for everything that ends up in a SHIPPED catalog.
 *
 * Catalogs are static files bundled into the control UI, the desktop app and
 * the cloud site. Strings harvested from rendered pages (and anything folded
 * from a runtime cache) can carry machine data: absolute paths with the user
 * name, host names, LAN/tailnet addresses, URLs, e-mails. None of that may
 * ship. This filter drops such entries (they simply stay untranslated and the
 * runtime fallback handles them on the user's own machine, never shipped).
 *
 * The local username / hostname are read at run time — never hard-coded.
 */
import os from "node:os";

const local = (() => {
  const out = new Set();
  try {
    const u = os.userInfo().username;
    if (u && u.length >= 3) out.add(u.toLowerCase());
  } catch {}
  try {
    const h = os.hostname();
    if (h && h.length >= 3) {
      out.add(h.toLowerCase());
      for (const part of h.toLowerCase().split(/[-.]/)) if (part.length >= 4) out.add(part);
    }
  } catch {}
  return [...out];
})();

const RULES = [
  /(?:^|[\s"'(=])(?:\/(?:home|Users|media|mnt|root|var|opt|tmp|srv|etc)\/|~\/|[A-Za-z]:\\)/, // absolute / home paths
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/, // IPv4
  /\b[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){3,}\b/i, // IPv6-ish
  /\b(?:https?|wss?|file):\/\//i, // URLs
  /\.ts\.net\b|\.local\b|\.lan\b|\.internal\b/i, // tailnet / mDNS hosts
  /[\w.+-]+@[\w-]+\.[\w.-]+/, // e-mails
  /\b[A-Za-z0-9]+-[A-Z]{2,}-[0-9A-Z]{3,}\b/, // machine names like box-AB-12C3
  /\b(?:sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9]{8,}/, // keys / tokens
  /\b[0-9a-f]{24,}\b/i, // long hex ids
];

/** True when the string must not go into a shipped catalog. */
export function isUnsafeCatalogString(s) {
  if (typeof s !== "string") return true;
  for (const re of RULES) if (re.test(s)) return true;
  const low = s.toLowerCase();
  for (const word of local) if (low.includes(word)) return true;
  return false;
}

/** Drop unsafe keys (and entries whose translation carries unsafe data). */
export function sanitizeEntries(entries) {
  const out = {};
  let dropped = 0;
  for (const [k, v] of Object.entries(entries ?? {})) {
    if (isUnsafeCatalogString(k) || isUnsafeCatalogString(v)) {
      dropped++;
      continue;
    }
    out[k] = v;
  }
  return { entries: out, dropped };
}
