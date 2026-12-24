import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const gpu = createRequire(import.meta.url)('./gpu-mode.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ib-gpu-'));

describe('desktop gpu mode', () => {
  it('defaults to auto with acceleration on', () => {
    const dir = tmp();
    expect(gpu.readGpuPrefs(dir)).toEqual({ pref: 'auto', mode: 'full' });
    expect(gpu.shouldDisableHardwareAcceleration(gpu.readGpuPrefs(dir), {})).toBe(false);
  });

  it('persists the preference and disables acceleration for none and low', () => {
    const dir = tmp();
    gpu.writeGpuPrefs(dir, { pref: 'none', mode: 'none' });
    expect(gpu.readGpuPrefs(dir).pref).toBe('none');
    expect(gpu.shouldDisableHardwareAcceleration({ pref: 'none' }, {})).toBe(true);
    expect(gpu.shouldDisableHardwareAcceleration({ pref: 'low' }, {})).toBe(true);
    expect(gpu.shouldDisableHardwareAcceleration({ pref: 'full' }, {})).toBe(false);
    expect(gpu.shouldDisableHardwareAcceleration({ pref: 'auto' }, {})).toBe(false);
  });

  it('calls app.disableHardwareAcceleration before ready when stored pref is none', () => {
    const dir = tmp();
    gpu.writeGpuPrefs(dir, { pref: 'none', mode: 'none' });
    const app = { getPath: () => dir, disableHardwareAcceleration: vi.fn() };
    const r = gpu.applyGpuModeAtStartup(app, {});
    expect(r.disabled).toBe(true);
    expect(app.disableHardwareAcceleration).toHaveBeenCalledTimes(1);
  });

  it('reports restartRequired when the preference no longer matches this launch', () => {
    const startup = { disabled: false };
    expect(gpu.gpuStateFor(startup, { pref: 'none', mode: 'none' }, {}).restartRequired).toBe(true);
    expect(gpu.gpuStateFor(startup, { pref: 'auto', mode: 'low' }, {}).restartRequired).toBe(false);
    expect(gpu.gpuStateFor({ disabled: true }, { pref: 'full', mode: 'full' }, {}).restartRequired).toBe(true);
  });

  it('INFINIBOT_GPU_MODE overrides the stored preference', () => {
    expect(gpu.shouldDisableHardwareAcceleration({ pref: 'full' }, { INFINIBOT_GPU_MODE: 'none' })).toBe(true);
  });
});
