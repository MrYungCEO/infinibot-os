/**
 * useFileAttach — the 1:1 chat composer's attach flow, at parity with the web
 * composer: several files per message, images AND videos from the camera /
 * library, and on web any supported document (PDF, DOCX, XLSX, PPTX, TXT/MD,
 * CSV) through the browser file picker. Picked files are
 * `{ uri, base64, mimeType, fileName, size }`; useChatSync.send() shapes them
 * into chat.send attachments (src/chat/chat-parity.js).
 *
 * Native document picking (PDF/DOCX from Files) needs expo-document-picker in
 * the native build; until that ships, native offers photos + videos only.
 */
import { useCallback, useState } from 'react';
import { Alert, Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { File } from 'expo-file-system';

import { tap } from '../utils/haptics';
import { CHAT_ATTACHMENT_ACCEPT, MAX_ATTACHMENTS, base64Bytes, mimeFor, safeFileName } from './chat-parity';

function readWebFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error(`Could not read ${file.name}`));
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      resolve({
        uri: file.type.startsWith('image/') ? dataUrl : null,
        base64: dataUrl.slice(dataUrl.indexOf(',') + 1),
        mimeType: mimeFor(file.name, file.type),
        fileName: safeFileName(file.name),
        size: file.size,
      });
    };
    reader.readAsDataURL(file);
  });
}

function pickWebFiles() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = CHAT_ATTACHMENT_ACCEPT;
    input.style.display = 'none';
    input.onchange = async () => {
      const files = Array.from(input.files || []).slice(0, MAX_ATTACHMENTS);
      input.remove();
      try { resolve(await Promise.all(files.map(readWebFile))); } catch { resolve([]); }
    };
    document.body.appendChild(input);
    input.click();
  });
}

export function useFileAttach(onPicked) {
  const [picking, setPicking] = useState(false);

  const pickNative = useCallback(async (fromCamera) => {
    const perm = fromCamera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (perm.status !== 'granted') {
      Alert.alert('Permission needed', fromCamera ? 'Allow camera access to take a photo.' : 'Allow photo access to attach files.');
      return [];
    }
    const opts = { allowsEditing: false, quality: 0.8, base64: true, exif: false };
    const res = fromCamera
      ? await ImagePicker.launchCameraAsync(opts)
      : await ImagePicker.launchImageLibraryAsync({
        ...opts,
        mediaTypes: ['images', 'videos'],
        allowsMultipleSelection: true,
        selectionLimit: MAX_ATTACHMENTS,
      });
    if (res.canceled) return [];
    const out = [];
    for (const a of res.assets || []) {
      // The picker only returns base64 for images; read videos from disk.
      let b64 = a?.base64 || null;
      if (!b64 && a?.uri) {
        try { b64 = await new File(a.uri).base64(); } catch { b64 = null; }
      }
      if (!b64) continue;
      out.push({
        uri: a.type === 'video' ? null : a.uri,
        base64: b64,
        mimeType: mimeFor(a.fileName, a.mimeType || (a.type === 'video' ? 'video/mp4' : 'image/jpeg')),
        fileName: a.fileName ? safeFileName(a.fileName) : (a.type === 'video' ? 'video.mp4' : undefined),
        size: a.fileSize || base64Bytes(b64),
      });
    }
    return out;
  }, []);

  const run = useCallback(async (fn) => {
    if (picking) return;
    setPicking(true);
    try {
      const files = await fn();
      if (files?.length) onPicked(files);
    } catch (err) {
      Alert.alert('Could not attach the file', String(err?.message || err));
    } finally {
      setPicking(false);
    }
  }, [picking, onPicked]);

  const attach = useCallback(() => {
    tap();
    if (Platform.OS === 'web') return run(pickWebFiles);
    Alert.alert('Attach', undefined, [
      { text: 'Take photo', onPress: () => run(() => pickNative(true)) },
      { text: 'Photos & videos', onPress: () => run(() => pickNative(false)) },
      { text: 'Cancel', style: 'cancel' },
    ]);
    return undefined;
  }, [run, pickNative]);

  return { attach, picking };
}
