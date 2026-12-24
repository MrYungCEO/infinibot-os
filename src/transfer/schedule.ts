/**
 * Scheduled automatic backups: every N hours an .ibbundle is written to a local
 * folder (retention = keep newest K) and, optionally, sent to another instance's
 * long-lived *backup inbox* (e.g. your cloud tenant) — "optional cloud storage".
 *
 * Secrets: a scheduled backup can only include them when a passphrase is set;
 * it is stored encrypted with this machine's local key (transfer/.backup-key)
 * so it is never in plaintext on disk.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

import { sendToInstance } from "./direct.js";
import { exportBundle } from "./export.js";

export type BackupSchedule = {
  enabled: boolean;
  everyHours: number;
  dir: string;
  keep: number;
  components: string[] | string;
  /** Encrypted passphrase (local-key AES-GCM), or null = secrets excluded. */
  passphraseEnc?: string | null;
  /** Pairing code of a backup inbox on another instance (cloud storage). */
  remoteCode?: string | null;
  lastRunAt?: string | null;
  lastResult?: {
    ok: boolean;
    file?: string;
    bytes?: number;
    files?: number;
    error?: string;
    remote?: string | null;
  } | null;
};

function scheduleFile(stateDir: string) {
  return path.join(stateDir, "transfer", "schedule.json");
}

export function defaultSchedule(stateDir: string): BackupSchedule {
  return {
    enabled: false,
    everyHours: 24,
    dir: path.join(stateDir, "backups", "auto"),
    keep: 7,
    components: "full",
    passphraseEnc: null,
    remoteCode: null,
    lastRunAt: null,
    lastResult: null,
  };
}

export function loadSchedule(stateDir: string): BackupSchedule {
  try {
    return {
      ...defaultSchedule(stateDir),
      ...(JSON.parse(fs.readFileSync(scheduleFile(stateDir), "utf8")) as Partial<BackupSchedule>),
    };
  } catch {
    return defaultSchedule(stateDir);
  }
}

export function saveSchedule(stateDir: string, s: BackupSchedule): void {
  fs.mkdirSync(path.dirname(scheduleFile(stateDir)), { recursive: true, mode: 0o700 });
  fs.writeFileSync(scheduleFile(stateDir), JSON.stringify(s, null, 2), { mode: 0o600 });
}

function localKey(stateDir: string): Buffer {
  const f = path.join(stateDir, "transfer", ".backup-key");
  try {
    return Buffer.from(fs.readFileSync(f, "utf8").trim(), "base64");
  } catch {
    const k = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    fs.writeFileSync(f, k.toString("base64"), { mode: 0o600 });
    return k;
  }
}

export function sealPassphrase(stateDir: string, pass: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", localKey(stateDir), iv);
  const ct = Buffer.concat([c.update(pass, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

export function openPassphrase(
  stateDir: string,
  sealed: string | null | undefined,
): string | undefined {
  if (!sealed) return undefined;
  try {
    const raw = Buffer.from(sealed, "base64");
    const d = crypto.createDecipheriv("aes-256-gcm", localKey(stateDir), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  } catch {
    return undefined;
  }
}

/** Public view of the schedule (no secrets). */
export function publicSchedule(s: BackupSchedule) {
  return {
    ...s,
    passphraseEnc: undefined,
    remoteCode: undefined,
    encrypted: Boolean(s.passphraseEnc),
    remote: Boolean(s.remoteCode),
  };
}

export function isDue(s: BackupSchedule, now = Date.now()): boolean {
  if (!s.enabled) return false;
  if (!s.lastRunAt) return true;
  return now - Date.parse(s.lastRunAt) >= Math.max(1, s.everyHours) * 3600_000;
}

export async function runScheduledBackup(
  stateDir: string,
  opts: { homeDir?: string; now?: Date } = {},
): Promise<BackupSchedule["lastResult"]> {
  const s = loadSchedule(stateDir);
  const now = opts.now ?? new Date();
  const name = `infinibot-auto-${now.toISOString().replace(/[:.]/g, "-").slice(0, 19)}.ibbundle`;
  const file = path.join(s.dir, name);
  let result: NonNullable<BackupSchedule["lastResult"]>;
  try {
    const res = await exportBundle({
      stateDir,
      homeDir: opts.homeDir,
      outPath: file,
      components: s.components,
      passphrase: openPassphrase(stateDir, s.passphraseEnc),
    });
    result = { ok: true, file, bytes: res.bytes, files: res.manifest.totals.files, remote: null };
    // Retention: newest `keep`.
    const all = (await fsp.readdir(s.dir))
      .filter((f) => /^infinibot-auto-.*\.ibbundle$/.test(f))
      .sort();
    for (const old of all.slice(0, Math.max(0, all.length - Math.max(1, s.keep)))) {
      await fsp.rm(path.join(s.dir, old), { force: true });
      await fsp.rm(path.join(s.dir, `${old}.manifest.json`), { force: true });
    }
    if (s.remoteCode) {
      try {
        const sent = await sendToInstance({ code: s.remoteCode, stateDir, bundlePath: file });
        result.remote = sent.stored ?? "sent";
      } catch (err) {
        result.remote = `failed: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  } catch (err) {
    result = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const fresh = loadSchedule(stateDir);
  fresh.lastRunAt = now.toISOString();
  fresh.lastResult = result;
  saveSchedule(stateDir, fresh);
  return result;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

/** Gateway hook: check every 15 minutes whether a backup is due. */
export function startBackupScheduler(stateDir: string, log?: (m: string) => void): () => void {
  if (timer) return () => undefined;
  const tick = async () => {
    if (running) return;
    const s = loadSchedule(stateDir);
    if (!isDue(s)) return;
    running = true;
    try {
      const r = await runScheduledBackup(stateDir);
      log?.(`scheduled backup: ${r?.ok ? `ok ${r.file}` : `failed ${r?.error}`}`);
    } finally {
      running = false;
    }
  };
  timer = setInterval(() => void tick(), 15 * 60_000);
  timer.unref?.();
  const first = setTimeout(() => void tick(), 5 * 60_000);
  first.unref?.();
  return () => {
    if (timer) clearInterval(timer);
    clearTimeout(first);
    timer = null;
  };
}
