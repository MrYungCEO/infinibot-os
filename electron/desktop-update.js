/**
 * Desktop update helpers shared by main.js and its tests.
 *
 * The desktop app updates from the PUBLIC releases repo (electron-updater's
 * latest.yml / latest-linux.yml), never from the npm registry: npm `latest`
 * can be older than the desktop build, which made the sidebar say "Up to
 * date" on stale installs.
 */
'use strict';

const RELEASES_OWNER = 'MrYungCEO';
const RELEASES_REPO = 'infinibot-desktop-releases';
const RELEASES_URL = `https://github.com/${RELEASES_OWNER}/${RELEASES_REPO}/releases`;
/**
 * Update feed origin. github.com/<repo>/releases/latest/download/* returned 504s
 * (2026-11-08), which broke every self-update; infinibotos.com/update/<file> is a
 * Netlify function that resolves the newest release asset through the GitHub API
 * and redirects to the signed asset URL. electron-updater's generic provider
 * follows those redirects (electron-builder.release.cjs `publish`).
 */
const UPDATE_FEED_URL = 'https://infinibotos.com/update';

/** Which installer this copy came from; decides whether it can self-update. */
function desktopPackageType({ platform = process.platform, isPackaged = true, env = process.env } = {}) {
  if (!isPackaged) return 'dev';
  if (platform === 'win32') return 'nsis';
  // AppImages run with $APPIMAGE set; a packaged Linux build without it is
  // the .deb, which electron-updater can't replace in place without root.
  if (platform === 'linux') return env.APPIMAGE ? 'appimage' : 'deb';
  return 'other';
}

/**
 * Whether this install can replace itself. NSIS and AppImage always can. A
 * .deb can when the host has dpkg + pkexec (polkit asks for the password,
 * then electron-updater's DebUpdater runs `dpkg -i` on the downloaded
 * package); without them the user gets the manual download link instead.
 */
function canSelfUpdate(packageType, { hasCommand = defaultHasCommand } = {}) {
  if (packageType === 'nsis' || packageType === 'appimage') return true;
  if (packageType === 'deb') return hasCommand('dpkg') && hasCommand('pkexec');
  return false;
}

function defaultHasCommand(cmd) {
  const fs = require('node:fs');
  const path = require('node:path');
  return String(process.env.PATH || '/usr/bin:/bin')
    .split(path.delimiter)
    .some((dir) => {
      try { fs.accessSync(path.join(dir, cmd), fs.constants.X_OK); return true; } catch { return false; }
    });
}

/**
 * electron-updater logger that also appends to a file, so a failed update
 * leaves a readable trace (userData/logs/updater.log) instead of only console
 * output nobody sees. Rotates at ~1 MB (keeps one .1 copy).
 */
function createUpdaterFileLogger(file, { maxBytes = 1_000_000, now = () => new Date(), sink = console } = {}) {
  const fs = require('node:fs');
  const path = require('node:path');
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch {/* best effort */}
  const write = (level, args) => {
    const line = `[${now().toISOString()}] ${level} ${args.map((a) => (a instanceof Error ? (a.stack || a.message) : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > maxBytes) fs.renameSync(file, `${file}.1`);
      fs.appendFileSync(file, line);
    } catch {/* never let logging break the updater */}
  };
  return {
    file,
    info: (...a) => { write('INFO', a); sink?.info?.(...a); },
    warn: (...a) => { write('WARN', a); sink?.warn?.(...a); },
    error: (...a) => { write('ERROR', a); sink?.error?.(...a); },
    debug: (...a) => { write('DEBUG', a); },
  };
}

/** Where a human downloads the newest installer for this package type. */
function desktopDownloadUrl(packageType) {
  switch (packageType) {
    case 'nsis':
      return 'https://infinibotos.com/download/windows';
    case 'appimage':
      return 'https://infinibotos.com/download/linux';
    case 'deb':
      return `${RELEASES_URL}/latest/download/infinibot_amd64.deb`;
    default:
      return `${RELEASES_URL}/latest`;
  }
}

/** electron-updater feed file for a platform. */
function feedFileFor(platform = process.platform) {
  return platform === 'linux' ? 'latest-linux.yml' : 'latest.yml';
}

function feedUrlFor(platform = process.platform) {
  return `${UPDATE_FEED_URL}/${feedFileFor(platform)}`;
}

/** The same feed straight from GitHub (fallback when infinibotos.com is unreachable). */
function githubFeedUrlFor(platform = process.platform) {
  return `${RELEASES_URL}/latest/download/${feedFileFor(platform)}`;
}

/** Pull `version:` out of a latest*.yml body (no YAML dependency needed). */
function parseFeedVersion(yml) {
  const m = /^version:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(String(yml ?? ''));
  return m ? m[1] : null;
}

/**
 * Semver-style compare for calendar versions (2026.10.18, 2026.10.18-beta.1,
 * v2026.10.9). Returns -1 / 0 / 1; unparseable input sorts as 0 so it never
 * claims an update.
 */
function compareVersions(a, b) {
  const parse = (v) => {
    const s = String(v ?? '').trim().replace(/^v/i, '');
    if (!s) return null;
    const [core, pre = ''] = s.split('+')[0].split(/-(.*)/s);
    const nums = core.split('.').map((p) => Number(p));
    if (nums.some((n) => !Number.isFinite(n))) return null;
    return { nums, pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return 0;
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i++) {
    const d = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  // A release outranks its own prerelease.
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre, undefined, { numeric: true }) > 0 ? 1 : -1;
}

/** Fetch the latest published desktop version from the feed. Throws on failure. */
async function fetchLatestDesktopVersion({ platform = process.platform, fetchImpl = globalThis.fetch } = {}) {
  let lastErr = null;
  for (const url of [feedUrlFor(platform), githubFeedUrlFor(platform)]) {
    try {
      const res = await fetchImpl(url, { redirect: 'follow' });
      if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
      const version = parseFeedVersion(await res.text());
      if (!version) throw new Error('feed has no version');
      return version;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error('feed unavailable');
}


// ── Verified backup before every desktop update ─────────────────────────────
// The bundled CLI (`infinibot backup create --reason desktop-update --json`)
// snapshots ~/.infinibot (archive + manifest + checksums, read back before it
// counts). No verified backup → the installer never runs.

/** `2026-12-18T07-21-33-104Z_desktop-update` (src/infra/update-backup.ts backupId). */
const BACKUP_ID = /\b(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z_desktop-update\b/;

function parseJsonOutput(out) {
  const start = out.search(/^\{/m);
  if (start < 0) return null;
  try { return JSON.parse(out.slice(start)); } catch { return null; }
}

/**
 * Run one bundled-CLI command to its end. Resolves { code, out, err } or
 * { failed: { code, error } } when it could not start or stopped moving.
 */
function runCli({ spawnFn, invocation, env, cwd, args, stallMs, onProgress }) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let timer = null;
    let done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    let child;
    try {
      child = spawnFn(invocation.command, [...invocation.args, ...args], {
        cwd,
        env: { ...env, ...(invocation.electronAsNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (e) {
      finish({ failed: { code: 'start-failed', error: `could not start the backup: ${e && e.message ? e.message : e}` } });
      return;
    }
    // A big data folder on a slow disk can take longer than any fixed limit:
    // only a backup that stops moving is given up on.
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        try { child.kill(); } catch {/* gone */}
        finish({ failed: { code: 'stalled', error: 'the backup stopped making progress' } });
      }, stallMs);
    };
    alive();
    let line = '';
    child.stdout && child.stdout.on('data', (d) => { alive(); out += d; });
    child.stderr && child.stderr.on('data', (d) => {
      alive();
      line += d;
      const lines = line.split(/\r?\n/);
      line = lines.pop();
      for (const l of lines) {
        const m = /^progress (\d+)$/.exec(l);
        if (!m) err = `${err}${l}\n`.slice(-4000);
        else if (onProgress) onProgress(Number(m[1]));
      }
    });
    child.on('error', (e) => finish({ failed: { code: 'start-failed', error: String(e && e.message ? e.message : e) } }));
    child.on('close', (code) => finish({ code, out, err: `${err}${line}` }));
  });
}

/**
 * Run the bundled CLI backup. `spawnFn` is child_process.spawn (injected for tests);
 * `invocation` is main.js resolveInfinibotInvocation() ({ command, args, electronAsNode }).
 * Resolves { ok: true, id, fileCount } or { ok: false, error }.
 */
async function runPreUpdateBackup({ spawnFn, invocation, env, cwd, appVersion, targetVersion, stallMs = 15 * 60_000, onProgress }) {
  const cli = (args, progress) => runCli({ spawnFn, invocation, env, cwd, stallMs, args, onProgress: progress });
  const startedAt = Date.now();
  const r = await cli([
    'backup', 'create', '--reason', 'desktop-update', '--json', '--progress',
    ...(appVersion ? ['--app-version', String(appVersion)] : []),
    ...(targetVersion ? ['--target-version', String(targetVersion)] : []),
  ], onProgress);
  if (r.failed) return { ok: false, ...r.failed };
  const parsed = parseJsonOutput(r.out);
  if (r.code === 0 && parsed && parsed.ok && parsed.backup && parsed.backup.id) {
    return { ok: true, id: parsed.backup.id, fileCount: parsed.backup.fileCount, dir: parsed.backup.dir };
  }
  if (parsed && parsed.ok === false && parsed.error) {
    return { ok: false, code: parsed.code || 'create-failed', error: String(parsed.error) };
  }
  // Finished without an error, but the answer isn't the JSON we asked for
  // (2026.12.13 – 2026.12.17 printed text). The text only says WHICH backup to
  // look at; a second command re-reads the files on disk and decides.
  const made = r.code === 0 ? BACKUP_ID.exec(r.out) : null;
  // Only a backup made by this very run counts, never an older one.
  if (made && Date.parse(`${made[1]}T${made[2]}:${made[3]}:${made[4]}.${made[5]}Z`) >= startedAt) {
    const id = made[0];
    const v = await cli(['backup', 'verify', id, '--json']);
    const checked = v.failed ? null : parseJsonOutput(v.out);
    const intact = checked ? checked.ok === true && checked.id === id : !v.failed && v.out.includes(`${id} is intact`);
    if (v.code === 0 && intact) {
      const files = checked ? checked.fileCount : Number((/\((\d+) files/.exec(v.out) || [])[1]);
      return { ok: true, id, fileCount: Number.isFinite(files) ? files : undefined };
    }
    return { ok: false, code: 'verify-failed', error: `backup ${id} could not be checked: ${(v.failed ? v.failed.error : `${v.err} ${v.out}`.trim()) || `exit ${v.code}`}` };
  }
  const tail = `${r.err}\n${parsed ? '' : r.out}`.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
  return { ok: false, code: 'create-failed', error: tail || `backup exited with code ${r.code}` };
}

// ── What went wrong, in words the user can act on ───────────────────────────

/** Problems another try can't fix by itself: don't burn automatic retries on them. */
function isPermanentUpdateError(err) {
  return /ENOSPC|EDQUOT|EROFS|disk[ -](space|full)|not signed by the application owner|ERR_UPDATER_INVALID_(SIGNATURE|UPDATE_INFO)/i
    .test(`${(err && err.code) || ''} ${(err && err.message) || err || ''}`);
}

/** Plain-English reason for a failed stage (check | download | backup | install). */
function explainUpdateError(stage, err) {
  const text = `${(err && err.code) || ''} ${(err && (err.error || err.message)) || err || ''}`;
  const space = /([\d.]+ [KMGT]?B) free, ([\d.]+ [KMGT]?B) needed/.exec(text);
  if (space) return `There isn't enough free disk space: ${space[1]} free, ${space[2]} needed. Free up some space, then try again.`;
  if (/ENOSPC|EDQUOT|disk[ -](space|full)/i.test(text)) return "There isn't enough free disk space. Free up some space, then try again.";
  if (stage === 'backup') {
    const locked = /"([^"]+)" is being used by another program/.exec(text);
    if (locked) return `Another program is using ${locked[1]}, so your data couldn't be backed up. Close that program, then try again.`;
    if (/stalled|stopped making progress/i.test(text)) return 'Backing up your data stopped part way. Nothing was changed.';
    return "Your data couldn't be backed up, so the update was stopped. Nothing was changed.";
  }
  if (stage === 'install') {
    if (/pkexec|dpkg|exited with code 12[67]|auth/i.test(text)) return "The update needs your computer's password to install. Nothing was changed.";
    return "The installer didn't finish. You're still on the old version and your data is safe.";
  }
  if (/sha512|checksum|size mismatch/i.test(text)) return 'The download arrived damaged.';
  if (/stalled/i.test(text)) return 'The download stopped moving. Your internet connection may be slow or unstable.';
  if (/ENOTFOUND|EAI_AGAIN|INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED|ENETUNREACH|ADDRESS_UNREACHABLE/i.test(text)) {
    return "InfiniBot couldn't reach the update server. Check your internet connection.";
  }
  if (/CERT_|certificate|SSL/i.test(text)) return "The connection to the update server isn't trusted on this network. A VPN, proxy or antivirus may be blocking it.";
  if (/EBUSY|EPERM|EACCES/i.test(text)) return "The update file couldn't be saved. Your antivirus may be scanning it.";
  if (/\b(4\d\d|5\d\d)\b|HTTP/.test(text)) return "The update server didn't answer properly.";
  return stage === 'download' ? 'The download was interrupted.' : "InfiniBot couldn't check for updates.";
}

// ── When the automatic backup fails: the two dialogs ────────────────────────

const BACKUP_FAILED_CHOICES = ['retry', 'manual', 'later'];

/** First dialog. Its buttons are BACKUP_FAILED_CHOICES, in order. */
function backupFailedDialog(state) {
  return {
    type: 'warning',
    title: 'InfiniBot updates',
    message: state.version ? `InfiniBot ${state.version} isn't installed yet.` : "The update isn't installed yet.",
    detail: `${state.reason || explainUpdateError('backup', state.error)}\n\nYou can also copy your data yourself and then update.`,
    buttons: ['Try again', 'Back up manually', 'Not now'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  };
}

/** Second dialog. Only button 0 installs without a verified backup; Esc and Enter cancel. */
function manualBackupDialog({ dataDir, gatewayStopped }) {
  return {
    type: 'warning',
    title: 'Back up manually',
    message: 'Copy your InfiniBot data first',
    detail: [
      `1. Copy this whole folder:\n${dataDir}`,
      '2. Put the copy somewhere outside that folder, like your Documents folder or a USB drive.',
      gatewayStopped
        ? 'InfiniBot is paused while you copy.'
        : 'InfiniBot is still running, so make the copy while nothing is working in it.',
      "InfiniBot can't check your copy. If the update goes wrong, your data can't be restored automatically. You would have to put the copy back yourself.",
    ].join('\n\n'),
    buttons: ["I've made a copy, update now", 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
}

// ── Update flow: check → download → backup → install ────────────────────────

/**
 * Owns the update state. Every failure keeps the stage it happened in
 * (`stage`) and a readable `reason`; retry() restarts exactly that stage.
 * The browser download is never the only way on.
 *
 * deps: updater (electron-updater), CancellationToken, currentVersion,
 * canSelfUpdate, base (static state), onState(state), log(msg, level),
 * fetchLatest(), setFeed(attempt), backup({ onProgress }) → runPreUpdateBackup
 * result, stopGateway() → bool, startGateway(), runInstaller() → bool,
 * confirmManualBackup({ gatewayStopped }) → true only when the user pressed
 * "I've made a copy, update now",
 * onReady(version), onInstallFailed(state), marker { read, write, clear }.
 */
function createUpdateController(deps) {
  const {
    updater, CancellationToken, currentVersion, canSelfUpdate: selfUpdating, log = () => {},
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    checkDelaysMs = [3_000, 10_000], downloadDelaysMs = [2_000, 10_000, 30_000], stallMs = 90_000,
  } = deps;
  let state = {
    status: 'idle', // idle | checking | available | downloading | ready | up-to-date | error
    currentVersion, version: null, percent: 0, error: null,
    stage: null, // the failed stage while status is 'error'
    reason: null, backingUp: false, backupPercent: 0, attempt: 1, checkedAt: null,
    manualBackup: false, // the user is copying the data folder by hand
    canSelfUpdate: selfUpdating, ...deps.base,
  };
  let downloaded = false;
  let running = null; // one check/download at a time
  let installing = null;
  const set = (patch) => { state = { ...state, ...patch }; deps.onState(state); return state; };
  const newer = (v) => Boolean(v) && compareVersions(v, currentVersion) > 0;
  const messageOf = (err) => String((err && (err.error || err.message)) || err);

  const fail = async (stage, err) => {
    log(`updater: ${stage} failed: ${messageOf(err)}`, 'error');
    let version = state.version;
    if (!version) version = await deps.fetchLatest().then((v) => (newer(v) ? v : null), () => null);
    return set({
      status: 'error', stage, error: messageOf(err), reason: explainUpdateError(stage, err),
      version, backingUp: false, manualBackup: false, attempt: 1, checkedAt: Date.now(),
    });
  };

  /** Run fn up to delays.length + 1 times; each try gets a freshly resolved feed. */
  const withRetries = async (stage, delays, fn) => {
    for (let attempt = 1; ; attempt++) {
      try {
        deps.setFeed && deps.setFeed(attempt);
        return await fn(attempt);
      } catch (err) {
        if (attempt > delays.length || isPermanentUpdateError(err)) throw err;
        log(`updater: ${stage} attempt ${attempt} failed (${messageOf(err)}); trying again`, 'warn');
        await sleep(delays[attempt - 1]);
      }
    }
  };

  const ask = async () => {
    const r = await updater.checkForUpdates();
    const version = r && r.updateInfo ? r.updateInfo.version : null;
    if (!version) throw new Error('the update feed has no version');
    return version;
  };

  const downloadOnce = async () => {
    const token = new CancellationToken();
    let stalled = false;
    let timer = null;
    const alive = (p) => {
      clearTimeout(timer);
      timer = setTimeout(() => { stalled = true; token.cancel(); }, stallMs);
      if (p) set({ status: 'downloading', percent: Math.round(p.percent || 0) });
    };
    updater.on('download-progress', alive);
    alive();
    try {
      await updater.downloadUpdate(token);
    } catch (err) {
      throw stalled ? new Error('download stalled') : err;
    } finally {
      clearTimeout(timer);
      updater.removeListener('download-progress', alive);
    }
  };

  const download = async () => {
    try {
      await withRetries('download', downloadDelaysMs, async (attempt) => {
        set({ status: 'downloading', percent: 0, attempt, error: null, reason: null, stage: null });
        // A new try asks the feed again: the file behind it may have changed
        // and its signed link expires.
        if (attempt > 1) set({ version: await ask() });
        await downloadOnce();
      });
    } catch (err) {
      return fail('download', err);
    }
    downloaded = true;
    log(`updater: downloaded ${state.version}`, 'info');
    set({ status: 'ready', percent: 100, attempt: 1 });
    deps.onReady && deps.onReady(state.version);
    return state;
  };

  const checkAndDownload = async () => {
    set({ status: 'checking', error: null, reason: null, stage: null });
    let version;
    try {
      version = await withRetries('check', checkDelaysMs, () => (selfUpdating ? ask() : deps.fetchLatest()));
    } catch (err) {
      return fail('check', err);
    }
    if (!newer(version)) return set({ status: 'up-to-date', version, checkedAt: Date.now() });
    log(`updater: update available ${version} (current ${currentVersion})`, 'info');
    set({ status: 'available', version, percent: 0, checkedAt: Date.now() });
    return selfUpdating ? download() : state;
  };

  const exclusive = (fn) => {
    if (!running) running = fn().finally(() => { running = null; });
    return running;
  };
  const check = () => (state.status === 'ready' || installing ? Promise.resolve(state) : exclusive(checkAndDownload));

  const takeBackup = async () => {
    set({ status: 'ready', backingUp: true, backupPercent: 0, error: null, reason: null, stage: null });
    log('updater: backing up your data before installing', 'info');
    let r;
    try {
      r = await deps.backup({ onProgress: (p) => set({ backupPercent: p }) });
    } catch (err) {
      r = { ok: false, code: 'start-failed', error: messageOf(err) };
    }
    set({ backingUp: false });
    log(r.ok ? `updater: backup verified (${r.id}, ${r.fileCount} files)` : `updater: backup failed: ${r.code || ''} ${r.error}`, r.ok ? 'info' : 'error');
    return r;
  };

  const startInstaller = () => {
    deps.marker && deps.marker.write({ from: currentVersion, to: state.version, at: new Date().toISOString() });
    const started = deps.runInstaller();
    if (!started && deps.marker) deps.marker.clear();
    return started;
  };

  const installNow = async () => {
    let stopped = false;
    const r = await installWithVerifiedBackup({
      backup: async () => {
        let b = await takeBackup();
        // The gateway writes to the folder being copied. Give the backup a
        // second chance with it stopped; the install stops it anyway.
        if (!b.ok && !/disk-space|start-failed/.test(b.code || '')) {
          stopped = await deps.stopGateway();
          if (stopped) b = await takeBackup();
        }
        return b;
      },
      install: startInstaller,
      onRefused: () => {},
    });
    if (r.installed) return true;
    if (stopped) Promise.resolve(deps.startGateway()).catch(() => {});
    if (r.error) await fail('backup', r.refusal);
    else if (state.status !== 'error') await fail('install', new Error('the installer could not be started'));
    deps.onInstallFailed && deps.onInstallFailed(state);
    return false;
  };
  const oneInstall = (allowed, fn) => {
    if (installing) return installing;
    if (!downloaded || !allowed) return Promise.resolve(false);
    installing = fn().finally(() => { installing = null; });
    return installing;
  };
  const install = () => oneInstall(/^(ready|error)$/.test(state.status), installNow);

  /**
   * The only way to install without a verified backup. It exists only right
   * after a backup failed, and the yes is asked for here and used here: nothing
   * is remembered, so the next try needs a backup (or a new yes) again.
   */
  const manualNow = async () => {
    const why = state.error;
    set({ manualBackup: true });
    let stopped = false;
    let confirmed = false;
    try {
      // Files may be locked or changing while the user copies them.
      stopped = await deps.stopGateway();
      confirmed = (await deps.confirmManualBackup({ gatewayStopped: stopped })) === true;
    } catch (err) {
      log(`updater: manual backup step failed: ${messageOf(err)}`, 'error');
    }
    set({ manualBackup: false });
    if (confirmed) {
      log(`updater: BACKUP SKIPPED BY THE USER for ${currentVersion} -> ${state.version}: they confirmed their own copy after the automatic backup failed (${why})`, 'warn');
      set({ status: 'ready', error: null, reason: null, stage: null });
      if (startInstaller()) return true;
    } else {
      log('updater: manual backup cancelled; nothing was installed', 'info');
    }
    if (stopped) Promise.resolve(deps.startGateway()).catch(() => {});
    if (confirmed) {
      if (state.status !== 'error') await fail('install', new Error('the installer could not be started'));
      deps.onInstallFailed && deps.onInstallFailed(state);
    }
    return false;
  };
  const installAfterManualBackup = () => oneInstall(state.status === 'error' && state.stage === 'backup', manualNow);

  /** "Later": install while quitting. Nobody is there to ask, so no verified backup means no install. */
  const installOnQuit = async (start) => {
    if (!downloaded || installing || state.status !== 'ready') return false;
    const b = await takeBackup();
    if (!b.ok) {
      log(`updater: ${state.version} was not installed on quit: no verified backup`, 'warn');
      return false;
    }
    deps.marker && deps.marker.write({ from: currentVersion, to: state.version, at: new Date().toISOString() });
    await start();
    return true;
  };

  return {
    getState: () => state,
    check,
    install,
    installAfterManualBackup,
    installOnQuit,
    /** The manual "Update" click: download here, never in the browser. */
    download: () => (state.status === 'available' ? exclusive(download) : check()),
    /** Restart the stage that failed. */
    retry: async () => {
      if (state.status !== 'error') return state;
      if (downloaded && /backup|install/.test(state.stage || '')) { await install(); return state; }
      return check();
    },
    /** electron-updater reports installer problems as an event, not a rejection. */
    installerError: (err) => (running ? Promise.resolve(state) : fail('install', err)),
    /** Was the last install left unfinished? Say so instead of looking normal. */
    reportUnfinishedInstall: () => {
      const m = deps.marker && deps.marker.read();
      if (!m) return false;
      deps.marker.clear();
      if (!newer(m.to)) return false;
      set({ version: m.to });
      void fail('install', new Error(`still on ${currentVersion} after installing ${m.to} at ${m.at}`));
      return true;
    },
  };
}

/** Small JSON note that survives the restart of an update. */
function createInstallMarker(file) {
  const fs = require('node:fs');
  return {
    read: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } },
    write: (v) => { try { fs.writeFileSync(file, JSON.stringify(v)); } catch {/* best effort */} },
    clear: () => { try { fs.rmSync(file, { force: true }); } catch {/* best effort */} },
  };
}

/**
 * Install only after a verified backup. Returns { installed, backup?, error? }.
 * `backup()` → { ok, id?, error? }; `install()` runs the platform installer.
 */
async function installWithVerifiedBackup({ backup, install, onRefused }) {
  let b;
  try {
    b = await backup();
  } catch (e) {
    b = { ok: false, error: String(e && e.message ? e.message : e) };
  }
  if (!b || !b.ok) {
    const error = `Update cancelled: InfiniBot could not make a verified backup of your data first (${(b && b.error) || 'unknown error'}). Nothing was changed.`;
    if (onRefused) onRefused(error);
    return { installed: false, error, refusal: b };
  }
  const installed = Boolean(await install());
  return { installed, backup: b };
}

module.exports = {
  runPreUpdateBackup,
  installWithVerifiedBackup,
  isPermanentUpdateError,
  explainUpdateError,
  backupFailedDialog,
  BACKUP_FAILED_CHOICES,
  manualBackupDialog,
  createUpdateController,
  createInstallMarker,
  RELEASES_OWNER,
  RELEASES_REPO,
  RELEASES_URL,
  UPDATE_FEED_URL,
  desktopPackageType,
  canSelfUpdate,
  createUpdaterFileLogger,
  desktopDownloadUrl,
  feedFileFor,
  feedUrlFor,
  githubFeedUrlFor,
  parseFeedVersion,
  compareVersions,
  fetchLatestDesktopVersion,
};
