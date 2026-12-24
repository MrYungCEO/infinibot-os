/**
 * secure-temp — the only place decrypted Secure Files bytes may touch disk.
 *
 * Native share sheets (and the system PDF / video players) need a file:// URI,
 * so a share writes the plaintext into ONE dedicated cache sub-directory,
 * hands it to the OS, and wipes it the moment the share sheet returns — in a
 * `finally`, so a failed/cancelled share wipes too. Every unlock, lock and
 * screen mount also sweeps the directory, so a crash mid-share can't leave a
 * copy behind. The file is overwritten with zeros before it is deleted.
 *
 * Previews never come here: they render from memory (data: URIs / Blob URLs
 * revoked on close). On web nothing is written at all — the browser gets a
 * Blob URL that is revoked right after the download/share.
 *
 * The filesystem is injected (`fs` = { File, Directory, Paths }) so the wipe
 * logic is unit-tested in node: src/__tests__/secure-temp.test.js.
 */

export const SECURE_TMP_DIR = 'ib-secure-tmp';

/**
 * Shares in flight. Android's share chooser backgrounds the app; the
 * background sweep must not pull the file out from under the receiving app —
 * the share's own `finally` wipes it as soon as the sheet returns.
 */
let activeShares = 0;
export function secureShareActive() { return activeShares > 0; }

function dirOf(fs) {
  if (!fs?.Directory || !fs?.Paths?.cache) return null;
  return new fs.Directory(fs.Paths.cache, SECURE_TMP_DIR);
}

/** expo-file-system SDK 58: writeSync() is sync, write() is async. */
async function writeAll(file, bytes) {
  if (typeof file.writeSync === 'function') file.writeSync(bytes);
  else await file.write(bytes);
}

function zeroAndDelete(file) {
  try {
    if (!file.exists) return;
    try {
      const size = Number(file.size) || 0;
      if (size > 0 && typeof file.writeSync === 'function') file.writeSync(new Uint8Array(Math.min(size, 64 * 1024 * 1024)));
    } catch { /* best effort — delete regardless */ }
    file.delete();
  } catch { /* already gone */ }
}

/** Remove every file in the secure temp dir (and the dir). Returns how many were wiped. */
export function wipeSecureTemp(fs) {
  const dir = dirOf(fs);
  if (!dir) return 0;
  let n = 0;
  try {
    if (!dir.exists) return 0;
    for (const entry of dir.list()) {
      if (entry && typeof entry.list === 'function') {
        try { entry.delete(); } catch { /* ignore */ }
        n += 1;
        continue;
      }
      zeroAndDelete(entry);
      n += 1;
    }
    try { dir.delete(); } catch { /* ignore */ }
  } catch { /* ignore */ }
  return n;
}

/** What's left in the secure temp dir (names only) — the security check reads this. */
export function listSecureTemp(fs) {
  const dir = dirOf(fs);
  try {
    if (!dir || !dir.exists) return [];
    return dir.list().map((e) => e.name || String(e.uri || '').split('/').pop());
  } catch {
    return [];
  }
}

/**
 * Write `bytes` to a temp file, run `use(uri)`, then wipe — always.
 * `bytes` is zeroed after the write so the JS copy goes too.
 */
export async function withSecureTempFile(fs, name, bytes, use) {
  const dir = dirOf(fs);
  if (!dir) throw new Error('File access is unavailable in this build.');
  wipeSecureTemp(fs);
  try { dir.create({ intermediates: true, idempotent: true }); } catch { /* exists */ }
  const safe = String(name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 120) || 'file';
  const file = new fs.File(dir, safe);
  try {
    file.create({ overwrite: true });
    await writeAll(file, bytes);
    if (bytes && typeof bytes.fill === 'function') bytes.fill(0);
    activeShares += 1;
    try {
      return await use(file.uri);
    } finally {
      activeShares -= 1;
    }
  } finally {
    zeroAndDelete(file);
    wipeSecureTemp(fs);
  }
}
