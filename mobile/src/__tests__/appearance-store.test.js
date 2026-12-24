/** The background follows the web live, survives offline, and is never written back. */
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('../theme/appearance/photo-files', () => {
  const files = new Map();
  return {
    PHONE_EDGE: 1600,
    files,
    savePhoto: jest.fn(async (name, dataUrl) => { files.set(name, dataUrl); return { uri: `file:///${name}`, file: name, bytes: new Uint8Array([1]) }; }),
    photoUri: jest.fn(async (f) => (f && files.has(f) ? `file:///${f}` : null)),
    removePhoto: jest.fn(async (f) => { files.delete(f); }),
  };
});
jest.mock('../theme/appearance/jpeg-luma', () => ({ ...jest.requireActual('../theme/appearance/jpeg-luma'), jpegBrightnessGrid: jest.fn(async () => ({ cols: 2, rows: 1, width: 1200, height: 800, min: [0, 0], max: [0.5, 1] })) }));

const photos = require('../theme/appearance/photo-files');
const store = require('../theme/appearance/appearance-store');

const rec = (p = {}) => ({ backgroundPhoto: 'custom', backgroundBlur: 5, backgroundDim: 21, glassClarity: 52, photoId: 'p1', updatedAt: 1, ...p });
const gateway = (record, { fail } = {}) => {
  const calls = [];
  const send = jest.fn(async (method, params) => {
    calls.push([method, params]);
    if (fail) throw new Error(fail);
    if (method === 'ui.appearance.get') return send.record;
    if (method === 'ui.appearance.photo.get') return { photoId: send.record.photoId, dataUrl: 'data:image/jpeg;base64,AAAA' };
    throw new Error(`unexpected ${method}`);
  });
  send.record = record;
  send.calls = calls;
  return send;
};

beforeEach(async () => { store.__resetAppearanceForTests(); photos.files.clear(); await AsyncStorage.clear(); jest.clearAllMocks(); });

test('shows the account photo and settings, asking for a phone-sized copy', async () => {
  const gw = gateway(rec());
  await store.openAccount('home');
  await store.syncAppearance(gw);
  const a = store.getAppearance();
  expect(a).toMatchObject({ ref: 'custom', blur: 5, dim: 0.21, clarity: 0.52, status: 'ready' });
  expect(a.photo.source.uri).toMatch(/^file:/);
  expect(a.photo.width).toBe(1200);
  expect(gw.calls).toContainEqual(['ui.appearance.photo.get', { maxEdge: 1600 }]);
});

test('a change on the web shows at once; the photo is only fetched again when it is a new one', async () => {
  const gw = gateway(rec());
  await store.openAccount('home');
  await store.syncAppearance(gw);
  const seen = jest.fn();
  store.subscribeAppearance(seen);
  gw.record = rec({ backgroundBlur: 12, updatedAt: 2 });
  expect(store.isNewer({ updatedAt: 2 })).toBe(true);
  await store.syncAppearance(gw);
  expect(seen).toHaveBeenCalled();
  expect(store.getAppearance().blur).toBe(12);
  expect(gw.calls.filter(([m]) => m === 'ui.appearance.photo.get')).toHaveLength(1);
  expect(store.isNewer({ updatedAt: 2 })).toBe(false);
  gw.record = rec({ photoId: 'p2', updatedAt: 3 });
  await store.syncAppearance(gw);
  expect(store.getAppearance().photo.key).toContain('p2');
  expect(photos.files.size).toBe(1); // the old file is gone
});

test('offline start shows the last photo', async () => {
  await store.openAccount('home');
  await store.syncAppearance(gateway(rec()));
  store.__resetAppearanceForTests();
  await store.openAccount('home');
  expect(store.getAppearance().photo.source.uri).toMatch(/^file:/);
  await store.syncAppearance(gateway(rec(), { fail: 'not connected' }));
  expect(store.getAppearance()).toMatchObject({ status: 'error', ref: 'custom', blur: 5 });
  expect(store.getAppearance().photo).toBeTruthy();
});

test('each saved connection keeps its own look', async () => {
  await store.openAccount('home');
  await store.syncAppearance(gateway(rec()));
  await store.openAccount('cloud');
  expect(store.getAppearance().photo?.key || '').not.toContain('custom');
  await store.openAccount('home');
  expect(store.getAppearance().photo.key).toContain('custom');
});

test('an answer for the previous connection is dropped', async () => {
  let release;
  const slow = jest.fn(() => new Promise((ok) => { release = () => ok(rec({ backgroundPhoto: 'builtin:lake' })); }));
  await store.openAccount('home');
  const p = store.syncAppearance(slow);
  await store.openAccount('cloud');
  release();
  await p;
  expect(store.getAppearance().ref).not.toBe('builtin:lake');
});

test('a gateway from before this feature leaves the app working', async () => {
  await store.openAccount('old');
  await store.syncAppearance(gateway(rec(), { fail: 'unknown method: ui.appearance.get' }));
  expect(store.getAppearance().status).toBe('unsupported');
});

test('own photo, off and own levels stay on the phone and survive a restart', async () => {
  const gw = gateway(rec());
  await store.openAccount('home');
  await store.syncAppearance(gw);
  const before = gw.calls.length;
  await store.setOwnPhoto('data:image/jpeg;base64,BBBB');
  await store.setDeviceAppearance({ blur: 0 });
  expect(store.getAppearance()).toMatchObject({ ref: 'own', blur: 0, dim: 0.21 });
  store.__resetAppearanceForTests();
  await store.loadDeviceAppearance();
  expect(store.getAppearance()).toMatchObject({ ref: 'own', blur: 0 });
  await store.setDeviceAppearance({ source: 'off' });
  expect(store.getAppearance().photo).toBeNull();
  await store.resetDeviceAppearance();
  expect(store.getAppearance().device.source).toBe('web');
  expect(gw.calls).toHaveLength(before);
});

test('the app only ever reads from the gateway', async () => {
  const gw = gateway(rec());
  await store.openAccount('home');
  await store.syncAppearance(gw);
  expect(new Set(gw.calls.map(([m]) => m))).toEqual(new Set(['ui.appearance.get', 'ui.appearance.photo.get']));
});

test('a timeout is tried again by itself; a gateway without the feature is left alone', async () => {
  jest.useFakeTimers();
  try {
    const gw = gateway(rec());
    let down = true;
    const flaky = jest.fn(async (...a) => { if (down) throw new Error('timeout'); return gw(...a); });
    await store.openAccount('home');
    await store.syncAppearance(flaky);
    expect(store.getAppearance().status).toBe('error');
    down = false;
    await jest.advanceTimersByTimeAsync(store.RETRY_MS[0]);
    expect(store.getAppearance()).toMatchObject({ status: 'ready', ref: 'custom' });

    const old = gateway(rec(), { fail: 'unknown method: ui.appearance.get' });
    await store.syncAppearance(old);
    await jest.advanceTimersByTimeAsync(120000);
    expect(old).toHaveBeenCalledTimes(1);
    expect(store.getAppearance().status).toBe('unsupported');
  } finally {
    jest.useRealTimers();
  }
});
