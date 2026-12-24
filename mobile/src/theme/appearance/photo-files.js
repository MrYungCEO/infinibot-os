/**
 * photo-files — keeps background photos on the phone, so they show instantly
 * and offline. Native: files in the app's documents folder. Web export: shrunk
 * to phone size and kept in local storage.
 */
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { base64ToBytes } from './jpeg-luma';

const DIR = 'appearance';
const WEB_KEY = (name) => `@infinibot/appearance/photo/${name}`;
const DATA_URL = /^data:image\/(jpeg|png|webp);base64,/;

function fs() {
  // eslint-disable-next-line global-require
  return require('expo-file-system');
}
function folder() {
  const FS = fs();
  const dir = new FS.Directory(FS.Paths.document, DIR);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

/** Longest side a phone needs: the photo is drawn softly blurred, full screen. */
export const PHONE_EDGE = 1600;

/** Web only: redraw at phone size, as a plain JPEG. */
async function shrinkOnWeb(dataUrl) {
  const img = new window.Image();
  await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('The photo could not be read.')); img.src = dataUrl; });
  const k = Math.min(1, PHONE_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * k));
  c.height = Math.max(1, Math.round(img.naturalHeight * k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.82);
}

/**
 * Save a photo under `name`.
 * @returns {{ uri: string, file: string, bytes: Uint8Array }} bytes are for measuring it
 */
export async function savePhoto(name, dataUrl) {
  if (!DATA_URL.test(dataUrl || '')) throw new Error('This is not a JPEG, PNG or WebP photo.');
  if (Platform.OS === 'web') {
    const small = await shrinkOnWeb(dataUrl);
    await AsyncStorage.setItem(WEB_KEY(name), small).catch(() => {}); // storage full: still shown this session
    return { uri: small, file: name, bytes: base64ToBytes(small.split(',')[1]) };
  }
  const ext = DATA_URL.exec(dataUrl)[1].replace('jpeg', 'jpg');
  const bytes = base64ToBytes(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const FS = fs();
  const file = new FS.File(folder(), `${name}.${ext}`);
  if (file.exists) file.delete();
  file.create();
  await file.write(bytes);
  return { uri: file.uri, file: `${name}.${ext}`, bytes };
}

/** The saved photo's address, or null. Built each time: iOS moves the app folder on updates. */
export async function photoUri(file) {
  if (!file) return null;
  try {
    if (Platform.OS === 'web') return await AsyncStorage.getItem(WEB_KEY(file));
    const FS = fs();
    const f = new FS.File(folder(), file);
    return f.exists ? f.uri : null;
  } catch {
    return null;
  }
}

export async function removePhoto(file) {
  if (!file) return;
  try {
    if (Platform.OS === 'web') { await AsyncStorage.removeItem(WEB_KEY(file)); return; }
    const FS = fs();
    const f = new FS.File(folder(), file);
    if (f.exists) f.delete();
  } catch { /* already gone */ }
}
