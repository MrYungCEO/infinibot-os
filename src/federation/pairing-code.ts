/**
 * Short pairing codes (2026-12-06): "K7QF-29XM" → the full signed invite.
 *
 * The code is only a short-lived, single-use handle for an invite the master
 * already minted (signed satellite token inside). 40 bits of entropy, 10 min
 * TTL, per-IP failure limit + global lockout make online guessing useless.
 */

import { randomBytes } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32 (no I L O U)

export interface PairingEntry {
  code: string;
  encodedInvite: string;
  label: string;
  createdAt: number;
  expiresAt: number;
  redeemedAt?: number;
  redeemedBy?: string;
}

export function normalizeCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}

export function formatCode(raw: string): string {
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function generateCode(rand: (n: number) => Buffer = randomBytes): string {
  const bytes = rand(8);
  let s = "";
  for (let i = 0; i < 8; i++) s += ALPHABET[bytes[i] % 32];
  return s;
}

export type RedeemResult =
  | { ok: true; entry: PairingEntry }
  | { ok: false; reason: "invalid" | "expired" | "used" | "rate-limited" | "locked" };

export class PairingCodeStore {
  private entries = new Map<string, PairingEntry>();
  private failures = new Map<string, number[]>();
  private globalFailures: number[] = [];

  constructor(
    private readonly now: () => number = Date.now,
    private readonly opts: {
      ttlMs?: number;
      perIpFailuresPerMin?: number;
      globalFailuresPerMin?: number;
    } = {},
  ) {}

  create(
    encodedInvite: string,
    label: string,
    ttlMs = this.opts.ttlMs ?? 10 * 60_000,
  ): PairingEntry {
    this.gc();
    let code = generateCode();
    while (this.entries.has(code)) code = generateCode();
    const entry: PairingEntry = {
      code,
      encodedInvite,
      label,
      createdAt: this.now(),
      expiresAt: this.now() + ttlMs,
    };
    this.entries.set(code, entry);
    return entry;
  }

  list(): PairingEntry[] {
    this.gc();
    return [...this.entries.values()];
  }

  revoke(code: string): boolean {
    return this.entries.delete(normalizeCode(code));
  }

  redeem(input: string, ip: string): RedeemResult {
    const now = this.now();
    const minute = now - 60_000;
    this.globalFailures = this.globalFailures.filter((t) => t > minute);
    if (this.globalFailures.length >= (this.opts.globalFailuresPerMin ?? 30))
      return { ok: false, reason: "locked" };
    const ipFails = (this.failures.get(ip) ?? []).filter((t) => t > minute);
    if (ipFails.length >= (this.opts.perIpFailuresPerMin ?? 5))
      return { ok: false, reason: "rate-limited" };

    const fail = (reason: "invalid" | "expired" | "used"): RedeemResult => {
      ipFails.push(now);
      this.failures.set(ip, ipFails);
      this.globalFailures.push(now);
      return { ok: false, reason };
    };
    const code = normalizeCode(input);
    const entry = this.entries.get(code);
    if (!entry) return fail("invalid");
    if (entry.redeemedAt != null) return fail("used");
    if (entry.expiresAt < now) {
      this.entries.delete(code);
      return fail("expired");
    }
    entry.redeemedAt = now;
    entry.redeemedBy = ip;
    return { ok: true, entry };
  }

  private gc(): void {
    const now = this.now();
    for (const [k, e] of this.entries) if (e.expiresAt < now - 60 * 60_000) this.entries.delete(k);
  }
}

let store: PairingCodeStore | null = null;
export function getPairingCodeStore(): PairingCodeStore {
  store ??= new PairingCodeStore();
  return store;
}
