import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkPackagedApp,
  requiredExtensionDeps,
  requiredShellFiles,
} from './scripts/verify-packaged-app.mjs';

// Guard for the PACKAGED app (scripts/verify-packaged-app.mjs runs it on the
// real linux-unpacked / win-unpacked output during a release). These tests
// pin down that it fails on the two packaging misses that shipped or nearly
// shipped: ./gpu-mode not packaged (2026.11.6 candidate 1) and gramjs missing
// for Infinitrade (2026.11.6).

const tmp = [];
afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function fakeApp({ dropShell = [], dropDeps = [], version = '2026.11.7', commit = 'abc123', mobileWeb = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-pkg-guard-'));
  tmp.push(root);
  const res = path.join(root, 'resources');
  const app = path.join(res, 'app');
  fs.mkdirSync(path.join(app, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(app, 'dist', 'entry.js'), '');
  fs.writeFileSync(path.join(app, 'dist', 'build-info.json'), JSON.stringify({ version, commit }));
  fs.writeFileSync(path.join(res, 'app.asar'), '');
  if (mobileWeb) {
    fs.mkdirSync(path.join(app, 'mobile-web'), { recursive: true });
    fs.writeFileSync(path.join(app, 'mobile-web', 'index.html'), '<html></html>');
  }
  for (const [id, names] of Object.entries(extensionDeps)) {
    fs.mkdirSync(path.join(app, 'extensions', id), { recursive: true });
    for (const n of names) {
      if (dropDeps.includes(n)) continue;
      const d = path.join(app, 'node_modules', n);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'package.json'), '{}');
    }
  }
  const listing = shellFiles.filter((f) => !dropShell.includes(f));
  return { root, listAsar: () => listing };
}

const shellFiles = requiredShellFiles();
const extensionDeps = await requiredExtensionDeps();

describe('packaged app guard', () => {
  it('knows the runtime-required shell files and extension deps', () => {
    expect(shellFiles).toEqual(expect.arrayContaining(['main.js', 'preload.js', 'launcher.js', 'gpu-mode.js']));
    expect(extensionDeps.infinitrade).toContain('telegram');
  });

  it('passes a complete package', () => {
    const { root, listAsar } = fakeApp();
    expect(checkPackagedApp(root, { shellFiles, extensionDeps, listAsar, version: '2026.11.7', commit: 'abc' })).toEqual([]);
  });

  it('fails when an electron/*.js file is not in app.asar', () => {
    const { root, listAsar } = fakeApp({ dropShell: ['gpu-mode.js'] });
    expect(checkPackagedApp(root, { shellFiles, extensionDeps, listAsar })).toEqual([
      'shell file missing from the package: gpu-mode.js',
    ]);
  });

  it('fails when gramjs (telegram) is missing for Infinitrade', () => {
    const { root, listAsar } = fakeApp({ dropDeps: ['telegram'] });
    expect(checkPackagedApp(root, { shellFiles, extensionDeps, listAsar })).toEqual([
      'extension runtime dep missing: infinitrade → telegram',
    ]);
  });

  it('fails when the phone web app (resources/app/mobile-web) is missing', () => {
    const { root, listAsar } = fakeApp({ mobileWeb: false });
    expect(checkPackagedApp(root, { shellFiles, extensionDeps, listAsar })).toEqual([
      'phone web app missing: resources/app/mobile-web/index.html (run pnpm mobile:web:build before stage-bundle)',
    ]);
  });

  it('fails on a wrong build-info version', () => {
    const { root, listAsar } = fakeApp({ version: '2026.11.6' });
    expect(checkPackagedApp(root, { shellFiles, extensionDeps, listAsar, version: '2026.11.7' })).toEqual([
      'build-info version 2026.11.6 != 2026.11.7',
    ]);
  });
});
