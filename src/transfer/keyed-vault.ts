/**
 * Keyed secret sets inside plugin data ("vaults").
 *
 * Plugins such as Infinitrade keep ONE 32-byte key in `<plugin data>/…/secrets/.key`
 * (base64) and seal every credential file next to it with it (AES-256-GCM,
 * `{v:1, iv, tag, data}` envelopes): telegram.enc (the Telegram session),
 * broker-logins.enc, tradelocker.enc, signal-alert tokens …
 *
 * A plain file-by-file merge broke that set on 11-16: the target already had
 * its own `.key` (merge kept it) while the source's telegram.enc came across
 * sealed with the SOURCE key → the Telegram login was undecryptable on the new
 * PC. This module treats `.key` + its `*.enc` files as one consistent set:
 *
 *   adopt     the target has no key / the same key / "replace": the incoming key
 *             and files are written as they are, and the target's OWN extra .enc
 *             files are re-sealed with the incoming key (so they stay readable);
 *   reseal    "merge" and the target keeps its own (different) key: every incoming
 *             file is decrypted with the source key and re-sealed with the
 *             target's key (credential maps are unioned, incoming wins per entry).
 *
 * verifyVaultDir() decrypts every file afterwards; the import reports any file
 * that was readable on the source but is not readable on the target.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const KEY_NAME = ".key";

type Envelope = { v: 1; iv: string; tag: string; data: string };

/** `plugin-data/<id>/…/<file>` where file is `.key` or `*.enc` (optionally under users/<u>/). */
const VAULT_RE = /^((?:users\/[^/]+\/)?plugin-data\/([^/]+)\/(?:[^/]+\/)*)(\.key|[^/]+\.enc)$/;

export type VaultPath = { dirRel: string; pluginId: string; name: string };

/** Is this state-relative path part of a keyed set? */
export function vaultPathOf(rel: string): VaultPath | null {
  const m = VAULT_RE.exec(rel.replace(/\\/g, "/"));
  if (!m) return null;
  return {
    dirRel: (m[1] as string).replace(/\/$/, ""),
    pluginId: m[2] as string,
    name: m[3] as string,
  };
}

export function parseKey(raw: Buffer | string | null | undefined): Buffer | null {
  if (raw == null) return null;
  const k = Buffer.from(String(raw).trim(), "base64");
  return k.length === 32 ? k : null;
}

export function openEnvelope(key: Buffer, text: Buffer | string): Buffer | null {
  try {
    const env = JSON.parse(String(text)) as Envelope;
    if (!env || typeof env.iv !== "string" || typeof env.data !== "string") return null;
    const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(env.iv, "base64"));
    d.setAuthTag(Buffer.from(env.tag, "base64"));
    return Buffer.concat([d.update(Buffer.from(env.data, "base64")), d.final()]);
  } catch {
    return null;
  }
}

export function sealEnvelope(key: Buffer, plain: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(plain), c.final()]);
  const env: Envelope = {
    v: 1,
    iv: iv.toString("base64"),
    tag: c.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
  return Buffer.from(JSON.stringify(env, null, 2));
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);

function nonEmpty(plain: Buffer | null): boolean {
  if (!plain) return false;
  try {
    const v = JSON.parse(plain.toString("utf8")) as unknown;
    if (isObj(v)) return Object.keys(v).length > 0;
    if (Array.isArray(v)) return v.length > 0;
    return v != null && v !== "";
  } catch {
    return plain.length > 0;
  }
}

/** Union of two decrypted docs: objects shallow-merged (incoming wins per key), else incoming. */
export function mergePlain(target: Buffer | null, incoming: Buffer): Buffer {
  if (!target || !nonEmpty(target)) return incoming;
  if (!nonEmpty(incoming)) return target;
  try {
    const t = JSON.parse(target.toString("utf8")) as unknown;
    const i = JSON.parse(incoming.toString("utf8")) as unknown;
    if (isObj(t) && isObj(i)) {
      // A finished Telegram login on the incoming side replaces a pending one here.
      return Buffer.from(JSON.stringify({ ...t, ...i }));
    }
  } catch {
    // not JSON
  }
  return incoming;
}

export type VaultFileAction =
  | "as-is" //            incoming file written unchanged (incoming key adopted)
  | "resealed" //         incoming content sealed with the target's key
  | "merged" //           both sides' entries, sealed with the target's key
  | "target-resealed" //  the target's own file, sealed with the adopted incoming key
  | "unreadable"; //      the incoming file can't be decrypted with the incoming key

export type VaultPlan = {
  dirRel: string;
  pluginId: string;
  /** Which key the set uses after the import. */
  key: "incoming" | "target";
  /** Final bytes per file name (`.key` included when it changes). */
  writes: Map<string, Buffer>;
  files: { name: string; action: VaultFileAction; readableAtSource: boolean }[];
  /** Saved for "repair": the incoming set exactly as it came. */
  incoming: Map<string, Buffer>;
};

/**
 * Decide the final content of one keyed set.
 * `target` = the files in that directory on the target now (name → bytes).
 */
export function planVaultSet(params: {
  dirRel: string;
  pluginId: string;
  incoming: Map<string, Buffer>;
  target: Map<string, Buffer>;
  mode: "merge" | "replace";
}): VaultPlan {
  const { incoming, target } = params;
  const inKey = parseKey(incoming.get(KEY_NAME));
  const tgKey = parseKey(target.get(KEY_NAME));
  const encNames = [...incoming.keys()].filter((n) => n !== KEY_NAME);
  const writes = new Map<string, Buffer>();
  const files: VaultPlan["files"] = [];
  const plainIn = new Map<string, Buffer | null>();
  for (const n of encNames)
    plainIn.set(n, inKey ? openEnvelope(inKey, incoming.get(n) as Buffer) : null);

  if (!inKey) {
    // No readable incoming key (none in the bundle, or not this scheme's key):
    // plain file semantics — nothing here can be checked by decrypting.
    for (const [n, buf] of incoming) {
      if (params.mode === "replace" || !target.has(n)) writes.set(n, buf);
      if (n !== KEY_NAME) files.push({ name: n, action: "unreadable", readableAtSource: false });
    }
    return { ...base(params), key: "incoming", writes, files, incoming };
  }
  const adopt =
    Boolean(inKey) && (!tgKey || tgKey.equals(inKey as Buffer) || params.mode === "replace");
  if (adopt && inKey) {
    if (!tgKey || !tgKey.equals(inKey)) writes.set(KEY_NAME, incoming.get(KEY_NAME) as Buffer);
    for (const n of encNames) {
      const ok = plainIn.get(n) != null;
      // An unreadable incoming file would only replace a readable one with garbage.
      if (!ok && target.has(n)) {
        files.push({ name: n, action: "unreadable", readableAtSource: false });
        continue;
      }
      writes.set(n, incoming.get(n) as Buffer);
      files.push({ name: n, action: ok ? "as-is" : "unreadable", readableAtSource: ok });
    }
    // The target's own sealed files the bundle doesn't carry: keep them readable under the new key.
    if (tgKey && !tgKey.equals(inKey))
      for (const [n, buf] of target) {
        if (n === KEY_NAME || incoming.has(n) || !n.endsWith(".enc")) continue;
        const plain = openEnvelope(tgKey, buf);
        if (!plain) continue;
        writes.set(n, sealEnvelope(inKey, plain));
        files.push({ name: n, action: "target-resealed", readableAtSource: true });
      }
    return { ...base(params), key: "incoming", writes, files, incoming };
  }
  // Merge into a target that keeps its own (different, readable) key.
  if (!tgKey) throw new Error("internal: vault plan without a target key");
  for (const n of encNames) {
    const plain = plainIn.get(n) ?? null;
    if (!plain) {
      files.push({ name: n, action: "unreadable", readableAtSource: false });
      continue;
    }
    const cur = target.has(n) ? openEnvelope(tgKey, target.get(n) as Buffer) : null;
    const final = mergePlain(cur, plain);
    writes.set(n, sealEnvelope(tgKey, final));
    files.push({
      name: n,
      action: cur && nonEmpty(cur) ? "merged" : "resealed",
      readableAtSource: true,
    });
  }
  return { ...base(params), key: "target", writes, files, incoming };
}

function base(p: { dirRel: string; pluginId: string }) {
  return { dirRel: p.dirRel, pluginId: p.pluginId };
}

/** Files of a vault directory on disk (`.key` + `*.enc`, never temp files). */
export function readVaultDir(absDir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let names: string[] = [];
  try {
    names = fs.readdirSync(absDir);
  } catch {
    return out;
  }
  for (const n of names) {
    if (n !== KEY_NAME && !/^[^/]+\.enc$/.test(n)) continue;
    try {
      const st = fs.statSync(path.join(absDir, n));
      if (st.isFile() && st.size <= 16 * 1024 * 1024)
        out.set(n, fs.readFileSync(path.join(absDir, n)));
    } catch {
      // vanished
    }
  }
  return out;
}

export type VaultCheck = {
  dirRel: string;
  pluginId: string;
  hasKey: boolean;
  files: { name: string; readable: boolean; empty: boolean }[];
};

/** Decrypt every `.enc` in a directory with its `.key`. */
export function verifyVaultDir(absDir: string, dirRel: string, pluginId: string): VaultCheck {
  const files = readVaultDir(absDir);
  const key = parseKey(files.get(KEY_NAME));
  const out: VaultCheck = { dirRel, pluginId, hasKey: Boolean(key), files: [] };
  for (const [n, buf] of files) {
    if (n === KEY_NAME) continue;
    const plain = key ? openEnvelope(key, buf) : null;
    out.files.push({ name: n, readable: Boolean(plain), empty: !nonEmpty(plain) });
  }
  return out;
}

/** Every vault directory under a state dir (export summary / post-import check). */
export function findVaultDirs(
  stateDir: string,
): { abs: string; dirRel: string; pluginId: string }[] {
  const out: { abs: string; dirRel: string; pluginId: string }[] = [];
  const roots = [path.join(stateDir, "plugin-data")];
  const walk = (abs: string, rel: string, depth: number) => {
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    if (ents.some((e) => e.isFile() && e.name === KEY_NAME)) {
      const vp = vaultPathOf(`${rel}/${KEY_NAME}`);
      if (vp) out.push({ abs, dirRel: vp.dirRel, pluginId: vp.pluginId });
    }
    if (depth >= 3) return;
    for (const e of ents)
      if (e.isDirectory() && !/^(node_modules|cache|\.git)$/.test(e.name))
        walk(path.join(abs, e.name), `${rel}/${e.name}`, depth + 1);
  };
  for (const r of roots) {
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(r, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents)
      if (e.isDirectory()) walk(path.join(r, e.name), `plugin-data/${e.name}`, 1);
  }
  return out;
}

/** Plain-language name of a sealed file (checklist). */
export function vaultFileLabel(pluginId: string, name: string): string {
  if (pluginId === "infinitrade") {
    if (name === "telegram.enc") return "Telegram login";
    if (name === "broker-logins.enc") return "Broker logins";
    if (name === "tradelocker.enc") return "TradeLocker login";
  }
  return `${pluginId} ${name.replace(/\.enc$/, "")}`;
}

/**
 * "Fix logins": put the incoming key + sealed files saved by import `importId`
 * in place as one set (the target's other sealed files are re-sealed with that
 * key so nothing becomes unreadable). The files being replaced are kept in the
 * import's journal (vaults/<n>/before-repair-<ts>/).
 */
export async function repairVaultsFromImport(
  stateDir: string,
  importId: string,
): Promise<{ ok: boolean; importId: string; sets: (VaultCheck & { ok: boolean })[] }> {
  if (!/^imp-[\w-]+$/.test(importId)) throw new Error("bad import id");
  const root = path.join(stateDir, "transfer", "rollback", importId, "vaults");
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(root);
  } catch {
    throw new Error("this import carried no sealed logins to repair");
  }
  const base = path.resolve(stateDir);
  const sets: (VaultCheck & { ok: boolean })[] = [];
  for (const d of dirs.sort()) {
    const saveDir = path.join(root, d);
    let meta: { dirRel: string; pluginId: string; names: string[] };
    try {
      meta = JSON.parse(fs.readFileSync(path.join(saveDir, "meta.json"), "utf8"));
    } catch {
      continue;
    }
    const abs = path.resolve(base, meta.dirRel);
    if (!abs.startsWith(base + path.sep)) continue;
    const incoming = new Map<string, Buffer>();
    for (const n of meta.names) {
      const f = path.join(saveDir, n === KEY_NAME ? "_key" : n);
      if (fs.existsSync(f)) incoming.set(n, fs.readFileSync(f));
    }
    const current = readVaultDir(abs);
    const plan = planVaultSet({
      dirRel: meta.dirRel,
      pluginId: meta.pluginId,
      incoming,
      target: current,
      mode: "replace",
    });
    const backup = path.join(saveDir, `before-repair-${Date.now()}`);
    fs.mkdirSync(backup, { recursive: true, mode: 0o700 });
    for (const [n, buf] of current)
      fs.writeFileSync(path.join(backup, n === KEY_NAME ? "_key" : n), buf, { mode: 0o600 });
    fs.mkdirSync(abs, { recursive: true, mode: 0o700 });
    for (const [n, buf] of plan.writes) {
      const dest = path.join(abs, n);
      const tmp = `${dest}.ib-repair-${process.pid}`;
      fs.writeFileSync(tmp, buf, { mode: 0o600 });
      fs.renameSync(tmp, dest);
    }
    const check = verifyVaultDir(abs, meta.dirRel, meta.pluginId);
    const expected = plan.files.filter((f) => f.readableAtSource).map((f) => f.name);
    sets.push({
      ...check,
      ok: expected.every((n) => check.files.find((x) => x.name === n)?.readable),
    });
  }
  return { ok: sets.length > 0 && sets.every((s) => s.ok), importId, sets };
}
