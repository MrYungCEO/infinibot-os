import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { runPreUpdateBackup, installWithVerifiedBackup } = require('./desktop-update');

function fakeSpawn({ code, stdout = '', stderr = '' }) {
  const calls = [];
  const fn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      if (stdout) child.stdout.emit('data', stdout);
      if (stderr) child.stderr.emit('data', stderr);
      child.emit('close', code);
    });
    return child;
  };
  fn.calls = calls;
  return fn;
}

describe('desktop update: no install without a verified backup', () => {
  it('runs the bundled CLI backup with the app + target version', async () => {
    const spawnFn = fakeSpawn({ code: 0, stdout: JSON.stringify({ ok: true, backup: { id: 'b1', fileCount: 42, dir: '/x' } }) });
    const r = await runPreUpdateBackup({
      spawnFn,
      invocation: { command: '/app/InfiniBot', args: ['/app/launcher.js', '--'], electronAsNode: true },
      env: {},
      cwd: '/tmp',
      appVersion: '2026.12.12',
      targetVersion: '2026.12.13',
    });
    expect(r).toEqual({ ok: true, id: 'b1', fileCount: 42, dir: '/x' });
    const c = spawnFn.calls[0];
    expect(c.args).toEqual(['/app/launcher.js', '--', 'backup', 'create', '--reason', 'desktop-update', '--json', '--progress', '--app-version', '2026.12.12', '--target-version', '2026.12.13']);
    expect(c.opts.env.ELECTRON_RUN_AS_NODE).toBe('1');
  });

  it('a failing backup (exit 1, disk full) is reported with the CLI reason', async () => {
    const r = await runPreUpdateBackup({
      spawnFn: fakeSpawn({ code: 1, stderr: 'not enough free disk space for a backup: 100 MB free' }),
      invocation: { command: 'infinibot', args: [], electronAsNode: false },
      env: {},
    });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not enough free disk space/);
  });

  it('install runs only after the backup succeeded', async () => {
    const order = [];
    const r = await installWithVerifiedBackup({
      backup: async () => { order.push('backup'); return { ok: true, id: 'b1' }; },
      install: () => { order.push('install'); return true; },
    });
    expect(order).toEqual(['backup', 'install']);
    expect(r.installed).toBe(true);
  });

  it('backup failure aborts the update: installer never called, clear message', async () => {
    const install = vi.fn(() => true);
    const refused = vi.fn();
    const r = await installWithVerifiedBackup({
      backup: async () => ({ ok: false, error: 'disk full' }),
      install,
      onRefused: refused,
    });
    expect(install).not.toHaveBeenCalled();
    expect(r.installed).toBe(false);
    expect(r.error).toMatch(/Update cancelled.*verified backup.*disk full.*Nothing was changed/);
    expect(refused).toHaveBeenCalledWith(r.error);
  });

  it('a throwing backup also aborts', async () => {
    const install = vi.fn(() => true);
    const r = await installWithVerifiedBackup({ backup: async () => { throw new Error('spawn ENOENT'); }, install });
    expect(install).not.toHaveBeenCalled();
    expect(r.error).toMatch(/spawn ENOENT/);
  });
});

describe('the CLI finished but did not answer in JSON (2026.12.13 - 2026.12.17)', () => {
  const idNow = (offset = 1000) => `${new Date(Date.now() + offset).toISOString().replace(/[:.]/g, '-')}_desktop-update`;
  /** One answer per command, in order. */
  function script(...answers) {
    const calls = [];
    const fn = (cmd, args, opts) => {
      calls.push(args);
      return fakeSpawn(answers[calls.length - 1] ?? { code: 99 })(cmd, args, opts);
    };
    return { fn, calls };
  }
  const run = (s) => runPreUpdateBackup({ spawnFn: s.fn, invocation: { command: 'infinibot', args: [] }, env: {} });
  const text = (id) => `Backup verified: ${id} (263 files, 313.5 MB) -> ~/.infinibot-backups/${id}\n`;

  it('plain text + a backup that checks out on disk is accepted', async () => {
    const id = idNow();
    for (const stdout of [JSON.stringify({ ok: true, id, fileCount: 263 }), `Backup ${id} is intact (263 files, every checksum matches).`]) {
      const s = script({ code: 0, stdout: text(id) }, { code: 0, stdout });
      expect(await run(s)).toEqual({ ok: true, id, fileCount: 263 });
      expect(s.calls[1]).toEqual(['backup', 'verify', id, '--json']);
    }
  });

  it('plain text claiming success without a valid backup is refused', async () => {
    const id = idNow();
    const s = script({ code: 0, stdout: text(id) }, { code: 1, stderr: `no backup with id ${id}` });
    expect(await run(s)).toMatchObject({ ok: false, code: 'verify-failed', error: expect.stringContaining('no backup with id') });
    // Exit 0 alone is not a check, and neither is the answer for another backup.
    for (const stdout of ['', 'ok', JSON.stringify({ ok: true, id: idNow(5000) }), JSON.stringify({ ok: false, id })])
      expect((await run(script({ code: 0, stdout: text(id) }, { code: 0, stdout }))).ok).toBe(false);
  });

  it('text without a backup id, an old backup, or a failed exit is refused without a second look', async () => {
    for (const answer of [
      { code: 0, stdout: 'Backup verified!' },
      { code: 0, stdout: '' },
      { code: 0, stdout: text(idNow(-60_000)) },
      { code: 1, stdout: text(idNow()) },
    ]) {
      const s = script(answer, { code: 0, stdout: 'is intact' });
      expect((await run(s)).ok).toBe(false);
      expect(s.calls).toHaveLength(1);
    }
  });
});
