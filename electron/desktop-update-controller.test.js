import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createUpdateController, explainUpdateError, backupFailedDialog, BACKUP_FAILED_CHOICES, manualBackupDialog } = require('./desktop-update');
const { CancellationToken } = createRequire(require.resolve('electron-updater'))('builder-util-runtime');

function rig(over = {}) {
  const updater = new EventEmitter();
  updater.checkForUpdates = vi.fn(async () => ({ updateInfo: { version: '2026.12.18' } }));
  updater.downloadUpdate = vi.fn(async () => { updater.emit('download-progress', { percent: 50 }); return ['f']; });
  const seen = [];
  const deps = {
    updater, CancellationToken, currentVersion: '2026.12.17', canSelfUpdate: true,
    onState: (s) => seen.push(s),
    fetchLatest: async () => '2026.12.18',
    setFeed: vi.fn(),
    backup: vi.fn(async () => ({ ok: true, id: 'b1', fileCount: 3 })),
    stopGateway: vi.fn(async () => true),
    startGateway: vi.fn(async () => {}),
    runInstaller: vi.fn(() => true),
    confirmManualBackup: vi.fn(async () => true),
    log: vi.fn(),
    onReady: vi.fn(), onInstallFailed: vi.fn(),
    sleep: async () => {},
    marker: { v: null, read() { return this.v; }, write(v) { this.v = v; }, clear() { this.v = null; } },
    ...over,
  };
  return { c: createUpdateController(deps), deps, updater, seen };
}

describe('update controller', () => {
  it('check → download → verified backup → install', async () => {
    const { c, deps, seen } = rig();
    expect((await c.check()).status).toBe('ready');
    expect(deps.onReady).toHaveBeenCalledWith('2026.12.18');
    expect(seen.some((s) => s.status === 'downloading' && s.percent === 50)).toBe(true);
    expect(await c.install()).toBe(true);
    expect(deps.backup).toHaveBeenCalledTimes(1);
    expect(deps.stopGateway).not.toHaveBeenCalled();
  });

  it('retries a broken download by itself and asks the feed again each time', async () => {
    const { c, deps, updater } = rig();
    updater.downloadUpdate.mockRejectedValueOnce(new Error('net::ERR_CONNECTION_RESET')).mockRejectedValueOnce(new Error('HTTP 403'));
    expect((await c.check()).status).toBe('ready');
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(3);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(3);
    expect(deps.setFeed.mock.calls.map((x) => x[0])).toEqual([1, 1, 2, 3]);
  });

  it('a download that stops moving is cancelled and tried again', async () => {
    const { c, updater } = rig({ stallMs: 20 });
    updater.downloadUpdate.mockImplementationOnce((token) => new Promise((_, rej) => token.onCancel(() => rej(new Error('cancelled')))));
    expect((await c.check()).status).toBe('ready');
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(2);
  });

  it('gives up with the stage and a readable reason; retry() starts the download again', async () => {
    const { c, updater } = rig();
    updater.downloadUpdate.mockRejectedValue(new Error('net::ERR_INTERNET_DISCONNECTED'));
    expect(await c.check()).toMatchObject({ status: 'error', stage: 'download', version: '2026.12.18', reason: expect.stringMatching(/internet connection/) });
    updater.downloadUpdate.mockResolvedValue(['f']);
    expect((await c.retry()).status).toBe('ready');
  });

  it('does not repeat a download that failed on a full disk', async () => {
    const { c, updater } = rig();
    updater.downloadUpdate.mockRejectedValue(Object.assign(new Error('write'), { code: 'ENOSPC' }));
    expect(await c.check()).toMatchObject({ stage: 'download', reason: expect.stringMatching(/disk space/) });
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it('a failed check keeps the stage, and retry() checks again', async () => {
    const { c, updater } = rig();
    updater.checkForUpdates.mockRejectedValue(new Error('getaddrinfo ENOTFOUND infinibotos.com'));
    expect(await c.check()).toMatchObject({ status: 'error', stage: 'check' });
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(3);
    updater.checkForUpdates.mockResolvedValue({ updateInfo: { version: '2026.12.17' } });
    expect((await c.retry()).status).toBe('up-to-date');
  });

  it('backup fails while the gateway runs → second try with it stopped → installs', async () => {
    const { c, deps } = rig();
    deps.backup.mockResolvedValueOnce({ ok: false, code: 'file-locked', error: '"a.db" is being used by another program' });
    await c.check();
    expect(await c.install()).toBe(true);
    expect(deps.stopGateway).toHaveBeenCalledTimes(1);
    expect(deps.backup).toHaveBeenCalledTimes(2);
    expect(deps.startGateway).not.toHaveBeenCalled();
  });

  it('no verified backup → never installs, gateway comes back, retry() restarts the backup only', async () => {
    const { c, deps, updater } = rig();
    deps.backup.mockResolvedValue({ ok: false, code: 'file-locked', error: '"memory/a.db" is being used by another program and can\'t be read (EBUSY)' });
    await c.check();
    expect(await c.install()).toBe(false);
    expect(deps.runInstaller).not.toHaveBeenCalled();
    expect(deps.startGateway).toHaveBeenCalledTimes(1);
    expect(deps.onInstallFailed).toHaveBeenCalledTimes(1);
    expect(c.getState()).toMatchObject({ status: 'error', stage: 'backup', reason: expect.stringContaining('memory/a.db') });
    deps.backup.mockResolvedValue({ ok: true, id: 'b2', fileCount: 1 });
    await c.retry();
    expect(deps.runInstaller).toHaveBeenCalledTimes(1);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it('a full disk is not retried with the gateway stopped', async () => {
    const { c, deps } = rig();
    deps.backup.mockResolvedValue({ ok: false, code: 'disk-space', error: 'not enough free disk space for a backup: 1.2 GB free, 3.4 GB needed (…)' });
    await c.check();
    await c.install();
    expect(deps.stopGateway).not.toHaveBeenCalled();
    expect(c.getState().reason).toMatch(/1\.2 GB free, 3\.4 GB needed/);
  });

  it('an installer that refuses to run lands on the install stage', async () => {
    const r = rig();
    r.deps.runInstaller.mockImplementation(() => { void r.c.installerError(new Error('Command pkexec exited with code 126')); return false; });
    await r.c.check();
    expect(await r.c.install()).toBe(false);
    expect(r.c.getState()).toMatchObject({ status: 'error', stage: 'install', reason: expect.stringMatching(/password/) });
    expect(r.deps.marker.v).toBeNull();
  });

  it('still on the old version after a restart → says so and retry() downloads again', async () => {
    const { c, deps, updater } = rig();
    deps.marker.v = { from: '2026.12.17', to: '2026.12.18', at: 'x' };
    expect(c.reportUnfinishedInstall()).toBe(true);
    expect(c.getState()).toMatchObject({ status: 'error', stage: 'install', version: '2026.12.18' });
    await c.retry();
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    const ok = rig({ currentVersion: '2026.12.18' });
    ok.deps.marker.v = { to: '2026.12.18' };
    expect(ok.c.reportUnfinishedInstall()).toBe(false);
    expect(ok.deps.marker.v).toBeNull();
  });

  it('reasons never show codes', () => {
    for (const stage of ['check', 'download', 'backup', 'install'])
      for (const e of ['net::ERR_FAILED', 'sha512 checksum mismatch, expected a, got b', 'HTTP 502', 'EBUSY: resource busy', 'ENOENT: lstat'])
        expect(explainUpdateError(stage, new Error(e))).not.toMatch(/E[A-Z]{4,}|sha512|net::|HTTP/);
  });
});

describe('the automatic backup failed: manual backup', () => {
  const broken = { ok: false, code: 'file-locked', error: '"memory/a.db" is being used by another program' };
  async function failed(over) {
    const r = rig({ backup: vi.fn(async () => broken), ...over });
    await r.c.check();
    expect(await r.c.install()).toBe(false);
    expect(r.c.getState()).toMatchObject({ status: 'error', stage: 'backup' });
    r.deps.startGateway.mockClear();
    r.deps.stopGateway.mockClear();
    r.deps.onInstallFailed.mockClear();
    return r;
  }
  const bypasses = (deps) => deps.log.mock.calls.filter(([m]) => /BACKUP SKIPPED BY THE USER/.test(m));

  it('never installs by itself: not on failure, not on retry, not on a background check', async () => {
    const { c, deps } = await failed();
    await c.retry();
    await c.check();
    await c.install();
    expect(deps.runInstaller).not.toHaveBeenCalled();
    expect(deps.confirmManualBackup).not.toHaveBeenCalled();
    expect(bypasses(deps)).toHaveLength(0);
  });

  it('confirm installs once, with the gateway held stopped, and writes it to the log', async () => {
    const order = [];
    const { c, deps, seen } = await failed();
    deps.stopGateway.mockImplementation(async () => { order.push('stop'); return true; });
    deps.confirmManualBackup.mockImplementation(async (i) => { order.push(`ask ${i.gatewayStopped}`); return true; });
    deps.runInstaller.mockImplementation(() => { order.push('install'); return true; });
    // A double click can't ask or install twice.
    expect(await Promise.all([c.installAfterManualBackup(), c.installAfterManualBackup()])).toEqual([true, true]);
    expect(order).toEqual(['stop', 'ask true', 'install']);
    expect(deps.startGateway).not.toHaveBeenCalled();
    expect(deps.marker.v).toMatchObject({ from: '2026.12.17', to: '2026.12.18' });
    expect(seen.some((s) => s.manualBackup)).toBe(true);
    expect(c.getState().manualBackup).toBe(false);
    expect(bypasses(deps)).toEqual([[expect.stringMatching(/2026\.12\.17 -> 2026\.12\.18.*memory\/a\.db/), 'warn']]);
  });

  it('cancel does not install and brings the gateway back', async () => {
    const { c, deps } = await failed({ confirmManualBackup: vi.fn(async () => false) });
    expect(await c.installAfterManualBackup()).toBe(false);
    expect(deps.runInstaller).not.toHaveBeenCalled();
    expect(deps.startGateway).toHaveBeenCalledTimes(1);
    expect(c.getState()).toMatchObject({ status: 'error', stage: 'backup', manualBackup: false, reason: expect.stringContaining('memory/a.db') });
    expect(bypasses(deps)).toHaveLength(0);
  });

  it('only a real yes counts, and a dialog that breaks is a no', async () => {
    for (const answer of [async () => undefined, async () => 1, async () => { throw new Error('window gone'); }]) {
      const { c, deps } = await failed({ confirmManualBackup: vi.fn(answer) });
      expect(await c.installAfterManualBackup()).toBe(false);
      expect(deps.runInstaller).not.toHaveBeenCalled();
      expect(deps.startGateway).toHaveBeenCalledTimes(1);
    }
  });

  it('a gateway that is not ours is neither stopped nor started', async () => {
    const { c, deps } = await failed({ stopGateway: vi.fn(async () => false), confirmManualBackup: vi.fn(async () => false) });
    await c.installAfterManualBackup();
    expect(deps.confirmManualBackup).toHaveBeenCalledWith({ gatewayStopped: false });
    expect(deps.startGateway).not.toHaveBeenCalled();
  });

  it('the yes is used up: an installer that fails to start needs a backup again', async () => {
    const { c, deps } = await failed();
    deps.runInstaller.mockReturnValueOnce(false);
    expect(await c.installAfterManualBackup()).toBe(false);
    expect(c.getState()).toMatchObject({ status: 'error', stage: 'install' });
    expect(deps.startGateway).toHaveBeenCalledTimes(1);
    expect(deps.onInstallFailed).toHaveBeenCalledTimes(1);
    expect(await c.installAfterManualBackup()).toBe(false); // no failed backup right now
    deps.backup.mockClear();
    await c.retry();
    expect(deps.backup).toHaveBeenCalled();
    expect(deps.runInstaller).toHaveBeenCalledTimes(1);
    expect(deps.confirmManualBackup).toHaveBeenCalledTimes(1);
  });

  it('is not offered unless a backup just failed', async () => {
    const { c, deps } = rig();
    expect(await c.installAfterManualBackup()).toBe(false);
    await c.check();
    expect(await c.installAfterManualBackup()).toBe(false);
    expect(deps.confirmManualBackup).not.toHaveBeenCalled();
    expect(deps.runInstaller).not.toHaveBeenCalled();
  });

  it('install on quit: verified backup installs, a failed one never does and never asks', async () => {
    const start = vi.fn();
    const good = rig();
    await good.c.check();
    expect(await good.c.installOnQuit(start)).toBe(true);
    expect(start).toHaveBeenCalledTimes(1);
    expect(good.deps.marker.v).toMatchObject({ to: '2026.12.18' });
    const bad = rig({ backup: vi.fn(async () => broken) });
    await bad.c.check();
    expect(await bad.c.installOnQuit(start)).toBe(false);
    expect(start).toHaveBeenCalledTimes(1);
    expect(bad.deps.confirmManualBackup).not.toHaveBeenCalled();
    expect(bad.deps.marker.v).toBeNull();
    // Nor after a failure the user has not answered yet.
    const pending = await failed();
    expect(await pending.c.installOnQuit(start)).toBe(false);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('dialogs: the order of the choices, the real folder, the risk, and Cancel as the default', () => {
    const first = backupFailedDialog({ version: '2026.12.20', reason: 'Another program is using a.db.' });
    expect(first.buttons).toEqual(['Try again', 'Back up manually', 'Not now']);
    expect(BACKUP_FAILED_CHOICES[first.cancelId]).toBe('later');
    expect(first.detail).toContain('Another program is using a.db.');
    const second = manualBackupDialog({ dataDir: 'D:\\My data\\infinibot', gatewayStopped: true });
    expect(second.buttons).toEqual(["I've made a copy, update now", 'Cancel']);
    expect([second.defaultId, second.cancelId]).toEqual([1, 1]);
    expect(second.detail).toContain('D:\\My data\\infinibot');
    expect(second.detail).toMatch(/outside that folder/);
    expect(second.detail).toMatch(/can't be restored automatically/);
    expect(second.detail).toMatch(/paused while you copy/);
    expect(manualBackupDialog({ dataDir: '/x', gatewayStopped: false }).detail).toMatch(/still running/);
  });
});
