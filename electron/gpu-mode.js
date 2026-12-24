/**
 * Desktop GPU mode — mirrors the control UI's GPU-mode setting
 * (ui/src/ui/perf/gpu-mode.ts: auto | full | low | none) in the Electron main
 * process.
 *
 * The renderer gates its own WebGL / blur / animation work via
 * <html data-gpu-mode>. What only the main process can do is turn Chromium's
 * hardware acceleration off — that is what takes the GPU process (and its
 * VRAM) out of the picture entirely — and it must happen before `ready`. So
 * the renderer reports its preference here, we persist it, and the next launch
 * honours it:
 *
 *   pref none            → app.disableHardwareAcceleration()
 *   pref low             → app.disableHardwareAcceleration()  ("low at startup")
 *   pref auto / full     → hardware acceleration on (auto drops to low in the
 *                          renderer while a local LLM runs; no restart needed)
 *
 * INFINIBOT_GPU_MODE=full|low|none overrides the stored preference (support).
 * Changing between "accelerated" and "not" needs a restart; `restartRequired`
 * tells the UI to offer one.
 */

const fs = require('fs');
const path = require('path');

const FILE = 'gpu-mode.json';
const PREFS = new Set(['auto', 'full', 'low', 'none']);

function isPref(v) {
  return typeof v === 'string' && PREFS.has(v);
}

function readGpuPrefs(userDataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(userDataDir, FILE), 'utf8'));
    return { pref: isPref(raw.pref) ? raw.pref : 'auto', mode: isPref(raw.mode) ? raw.mode : 'full' };
  } catch {
    return { pref: 'auto', mode: 'full' };
  }
}

function writeGpuPrefs(userDataDir, prefs) {
  const next = {
    pref: isPref(prefs && prefs.pref) ? prefs.pref : 'auto',
    mode: isPref(prefs && prefs.mode) && prefs.mode !== 'auto' ? prefs.mode : 'full',
    at: Date.now(),
  };
  fs.mkdirSync(userDataDir, { recursive: true });
  const file = path.join(userDataDir, FILE);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next));
  fs.renameSync(tmp, file);
  return next;
}

/** Should this launch run without hardware acceleration? */
function shouldDisableHardwareAcceleration(prefs, env = process.env) {
  const forced = env.INFINIBOT_GPU_MODE;
  const pref = isPref(forced) ? forced : prefs.pref;
  return pref === 'none' || pref === 'low';
}

/**
 * Call at module load, before app `ready`. Returns whether acceleration was
 * disabled for this process (the UI compares it with the current preference).
 */
function applyGpuModeAtStartup(app, env = process.env) {
  let userData;
  try {
    userData = app.getPath('userData');
  } catch {
    return { disabled: false, prefs: { pref: 'auto', mode: 'full' } };
  }
  const prefs = readGpuPrefs(userData);
  const disabled = shouldDisableHardwareAcceleration(prefs, env);
  if (disabled) {
    try {
      app.disableHardwareAcceleration();
    } catch {
      /* already ready (shouldn't happen at module load) */
    }
  }
  return { disabled, prefs };
}

/** State for the renderer: is a restart needed to match the stored preference? */
function gpuStateFor(startup, prefs, env = process.env) {
  const want = shouldDisableHardwareAcceleration(prefs, env);
  return {
    pref: prefs.pref,
    mode: prefs.mode,
    hardwareAcceleration: !startup.disabled,
    restartRequired: want !== startup.disabled,
  };
}

module.exports = {
  readGpuPrefs,
  writeGpuPrefs,
  shouldDisableHardwareAcceleration,
  applyGpuModeAtStartup,
  gpuStateFor,
};
