/**
 * Desktop orb for the packaged InfiniBot desktop app (Windows / macOS / Linux X11).
 *
 * CommonJS port of apps/desktop/src/orb-window.ts for the release shell
 * (electron/main.js, packaged by electron-builder.release.cjs). Same feature as
 * the Hyprland orb shell (extensions/infinibot-overlay/orb-shell.py):
 *   - global shortcuts from <stateDir>/desktop-orb.json (Setup › Desktop orb),
 *     re-read when the file changes; OFF unless `enabled`
 *   - the orb: frameless, transparent, always-on-top window over the gateway's
 *     /orb.html (pinned agents, quick voice, Hand control toggle, lasso sheet)
 *   - the lasso: freeze-frame of the display under the cursor (desktopCapturer),
 *     never written to disk
 *   - data cards: click-through window over /orb.html#mode=cards
 *
 * Camera / microphone: this module installs NO permission handler. The main
 * window and the orb share the default session, and a restrictive handler here
 * would deny the main window's camera (hand control) and mic (voice). Electron's
 * default grants media requests from our own pages.
 *
 * On Hyprland the gateway owns all of this (layer-shell); this module stays off.
 */
'use strict';

const { BrowserWindow, desktopCapturer, globalShortcut, ipcMain, screen, shell } = require('electron');
const fs = require('fs');
const path = require('path');

const ORB_W = 440;
const ORB_H = 560;

/** "Super+Shift+X" (settings) → Electron accelerator. */
function toAccelerator(combo) {
  return String(combo || '')
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const l = p.toLowerCase();
      if (l === 'super' || l === 'meta' || l === 'win' || l === 'cmd' || l === 'command') return 'Super';
      if (l === 'ctrl' || l === 'control') return 'Control';
      if (l === 'alt' || l === 'option') return 'Alt';
      if (l === 'shift') return 'Shift';
      if (l === 'space') return 'Space';
      if (l === 'return' || l === 'enter') return 'Enter';
      return p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1);
    })
    .join('+');
}

function defaultHotkey() {
  if (process.platform === 'darwin') return 'Alt+Space';
  if (process.platform === 'win32') return 'Ctrl+Alt+Space';
  return 'Super+Space';
}

function readOrbSettings(stateDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(stateDir, 'desktop-orb.json'), 'utf-8')) || {};
    return {
      enabled: raw.enabled === true,
      hotkey: typeof raw.hotkey === 'string' ? raw.hotkey : defaultHotkey(),
      lassoEnabled: raw.lassoEnabled !== false,
      lassoHotkey: typeof raw.lassoHotkey === 'string' ? raw.lassoHotkey : 'Super+Shift+X',
      overlays: { enabled: Boolean(raw.overlays && raw.overlays.enabled === true) },
    };
  } catch {
    return null;
  }
}

/** URL fragment with the gateway credential: token, or password on password-auth gateways. */
function readGatewayAuthFragment(stateDir) {
  const q = new URLSearchParams();
  let token = process.env.INFINIBOT_GATEWAY_TOKEN || '';
  let password = process.env.INFINIBOT_GATEWAY_PASSWORD || '';
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(stateDir, 'infinibot.json'), 'utf-8')) || {};
    const auth = (cfg.gateway && cfg.gateway.auth) || {};
    token = token || auth.token || '';
    password = password || auth.password || '';
  } catch {
    /* no config: unauthenticated local gateway */
  }
  q.set('token', token);
  if (password) q.set('password', password);
  return q.toString();
}

/**
 * Start the desktop orb. `gatewayUrl` = http://127.0.0.1:<port>; `isReady`
 * tells whether the gateway answers (the orb page needs it).
 */
function initDesktopOrb(opts) {
  const log = opts.log || (() => undefined);
  const onHyprland = process.platform === 'linux' && Boolean(process.env.HYPRLAND_INSTANCE_SIGNATURE);
  let orb = null;
  let cards = null;
  const lassoWins = [];
  let clip = null;
  let mode = 'orb';
  let dragTimer = null;
  let registered = { orb: false, lasso: false, error: undefined };
  let current = null;
  const settingsFile = path.join(opts.stateDir, 'desktop-orb.json');

  const pageUrl = (hash) => `${opts.gatewayUrl}/orb.html#${readGatewayAuthFragment(opts.stateDir)}&host=electron${hash}`;
  const send = (win, msg) => {
    if (win && !win.isDestroyed()) win.webContents.send('orb:host', msg);
  };
  const cursorDisplay = () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

  function ensureOrb() {
    if (orb && !orb.isDestroyed()) return orb;
    orb = new BrowserWindow({
      width: ORB_W,
      height: ORB_H,
      frame: false,
      transparent: true,
      resizable: false,
      show: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      backgroundColor: '#00000000',
      title: 'InfiniBot Orb',
      webPreferences: {
        preload: path.join(__dirname, 'orb-preload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    orb.setAlwaysOnTop(true, 'screen-saver');
    orb.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    orb.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    orb.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith(opts.gatewayUrl)) {
        e.preventDefault();
        if (/^https?:\/\//.test(url)) void shell.openExternal(url);
      }
    });
    void orb.loadURL(pageUrl(''));
    return orb;
  }

  function showOrb(nextMode = 'orb') {
    if (!opts.isReady()) return log('[orb] gateway not ready yet');
    const w = ensureOrb();
    mode = nextMode;
    const d = cursorDisplay().workArea;
    w.setBounds({
      x: Math.round(d.x + Math.max(0, (d.width - ORB_W) / 2)),
      y: Math.round(d.y + Math.max(0, (d.height - ORB_H) * 0.38)),
      width: ORB_W,
      height: ORB_H,
    });
    w.show();
    w.focus();
    send(w, { type: 'state', mode, visible: true, clip, share: false });
    send(w, { type: 'shown', mode });
  }

  function stopDrag() {
    if (dragTimer) clearInterval(dragTimer);
    dragTimer = null;
  }

  function hideOrb() {
    stopDrag();
    if (orb && !orb.isDestroyed()) orb.hide();
    send(orb, { type: 'hidden' });
  }

  function toggleOrb() {
    if (orb && !orb.isDestroyed() && orb.isVisible()) hideOrb();
    else showOrb('orb');
  }

  function startDrag() {
    if (!orb) return;
    stopDrag();
    const start = screen.getCursorScreenPoint();
    const [wx, wy] = orb.getPosition();
    dragTimer = setInterval(() => {
      if (!orb || orb.isDestroyed()) return stopDrag();
      const p = screen.getCursorScreenPoint();
      orb.setPosition(wx + p.x - start.x, wy + p.y - start.y);
    }, 16);
  }

  // ── lasso (freeze-frame) ───────────────────────────────────────────────
  async function startLasso(frameOverride) {
    if (lassoWins.length) return;
    hideOrb();
    await new Promise((r) => setTimeout(r, 120));
    const d = cursorDisplay();
    const scale = d.scaleFactor || 1;
    let frame;
    if (frameOverride) frame = frameOverride;
    else {
      try {
        const sources = await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: Math.round(d.size.width * scale), height: Math.round(d.size.height * scale) },
        });
        const src = sources.find((s) => s.display_id === String(d.id)) || sources[0];
        if (!src) throw new Error('no screen source');
        frame = src.thumbnail.toDataURL();
      } catch (e) {
        showOrb('lasso');
        send(orb, {
          type: 'clip-error',
          error: `Screen capture is not allowed (${String((e && e.message) || e)}). On macOS: System Settings › Privacy & Security › Screen Recording › InfiniBot.`,
        });
        return;
      }
    }
    const win = new BrowserWindow({
      x: d.bounds.x,
      y: d.bounds.y,
      width: d.bounds.width,
      height: d.bounds.height,
      frame: false,
      transparent: false,
      fullscreenable: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#000000',
      webPreferences: {
        preload: path.join(__dirname, 'lasso-preload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    lassoWins.push(win);
    win.on('closed', () => {
      const i = lassoWins.indexOf(win);
      if (i >= 0) lassoWins.splice(i, 1);
    });
    await win.loadFile(path.join(__dirname, 'lasso.html'));
    win.webContents.send('lasso:init', { frame, width: d.bounds.width, height: d.bounds.height });
    win.show();
    win.focus();
  }

  function closeLasso() {
    for (const w of [...lassoWins]) if (!w.isDestroyed()) w.close();
  }

  // ── cards (click-through) ───────────────────────────────────────────────
  function ensureCards() {
    if (cards && !cards.isDestroyed()) return;
    if (!opts.isReady()) return;
    const d = screen.getPrimaryDisplay().workArea;
    cards = new BrowserWindow({
      x: d.x + d.width - 440,
      y: d.y + 56,
      width: 430,
      height: Math.min(900, d.height - 80),
      frame: false,
      transparent: true,
      resizable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: { preload: path.join(__dirname, 'orb-preload.js'), contextIsolation: true, sandbox: true },
    });
    cards.setAlwaysOnTop(true, 'screen-saver');
    cards.setIgnoreMouseEvents(true, { forward: true });
    void cards.loadURL(pageUrl('&mode=cards')).then(() => cards && !cards.isDestroyed() && cards.showInactive());
  }

  // ── IPC from the pages ──────────────────────────────────────────────────
  const onOrbMsg = (e, raw) => {
    let msg;
    try {
      msg = JSON.parse(raw) || {};
    } catch {
      return;
    }
    const fromOrb = orb && !orb.isDestroyed() && e.sender === orb.webContents;
    const fromCards = cards && !cards.isDestroyed() && e.sender === cards.webContents;
    if (fromCards) {
      if (msg.op === 'cards-empty') cards.hide();
      else if (msg.op === 'hello') cards.showInactive();
      return;
    }
    if (!fromOrb) return;
    switch (msg.op) {
      case 'hello':
        send(orb, { type: 'state', mode, visible: Boolean(orb && orb.isVisible()), clip, share: false });
        break;
      case 'close':
        hideOrb();
        break;
      case 'drag-start':
        startDrag();
        break;
      case 'drag-end':
        stopDrag();
        break;
      case 'resize': {
        const w = Math.max(240, Math.min(900, Number(msg.w) || ORB_W));
        const h = Math.max(120, Math.min(1000, Number(msg.h) || ORB_H));
        if (orb) orb.setSize(w, h);
        break;
      }
      case 'lasso':
        void startLasso();
        break;
      case 'clip-done':
        clip = null;
        mode = 'orb';
        break;
      case 'mode':
        mode = String(msg.mode || 'orb');
        break;
      case 'open-external':
        if (typeof msg.url === 'string' && /^https?:\/\//.test(msg.url)) void shell.openExternal(msg.url);
        break;
      default:
        break; // keyboard / share: Hyprland-only ops
    }
  };
  const onLassoDone = (_e, result) => {
    closeLasso();
    if (!result || !result.dataUrl) return;
    clip = { ...result, source: 'lasso', privateHidden: 0, capturedAt: Date.now() };
    showOrb('lasso');
  };
  const onLassoCancel = () => closeLasso();
  ipcMain.on('orb:msg', onOrbMsg);
  ipcMain.on('lasso:done', onLassoDone);
  ipcMain.on('lasso:cancel', onLassoCancel);

  // ── shortcuts from the settings file ────────────────────────────────────
  // Only our own accelerators are unregistered (other modules may own others).
  const ownAccelerators = new Set();
  function unregisterOwn() {
    for (const acc of ownAccelerators) {
      try {
        globalShortcut.unregister(acc);
      } catch {
        /* ignore */
      }
    }
    ownAccelerators.clear();
  }
  function register(acc, fn) {
    const ok = globalShortcut.register(acc, fn);
    if (ok) ownAccelerators.add(acc);
    return ok;
  }

  function apply() {
    const s = readOrbSettings(opts.stateDir);
    if (JSON.stringify(s) === JSON.stringify(current)) return;
    current = s;
    unregisterOwn();
    registered = { orb: false, lasso: false, error: undefined };
    if (onHyprland || !s || !s.enabled) {
      if (orb && !orb.isDestroyed()) orb.hide();
      log(`[orb] off (${onHyprland ? 'Hyprland: gateway orb shell' : 'disabled in Setup › Desktop orb'})`);
      return;
    }
    try {
      registered.orb = register(toAccelerator(s.hotkey), toggleOrb);
      if (s.lassoEnabled) registered.lasso = register(toAccelerator(s.lassoHotkey), () => void startLasso());
      if (!registered.orb) registered.error = `${s.hotkey} is taken by another app — pick another in Setup › Desktop orb`;
    } catch (e) {
      registered.error = String((e && e.message) || e);
    }
    if (s.overlays && s.overlays.enabled) ensureCards();
    else if (cards && !cards.isDestroyed()) cards.hide();
    log(`[orb] shortcuts orb=${registered.orb} lasso=${registered.lasso}${registered.error ? ` (${registered.error})` : ''}`);
  }
  apply();
  fs.watchFile(settingsFile, { interval: 2000 }, () => apply());

  return {
    status: () => ({ ...registered }),
    toggle: () => toggleOrb(),
    lasso: () => startLasso(),
    lassoWithFrame: (frame) => startLasso(frame),
    windows: () => ({ orb, cards, lasso: [...lassoWins] }),
    dispose() {
      fs.unwatchFile(settingsFile);
      ipcMain.removeListener('orb:msg', onOrbMsg);
      ipcMain.removeListener('lasso:done', onLassoDone);
      ipcMain.removeListener('lasso:cancel', onLassoCancel);
      unregisterOwn();
      closeLasso();
      for (const w of [orb, cards]) if (w && !w.isDestroyed()) w.destroy();
    },
  };
}

module.exports = { initDesktopOrb, readOrbSettings, toAccelerator };
