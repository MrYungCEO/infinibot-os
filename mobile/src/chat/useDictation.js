/**
 * useDictation — the chat composer's mic button (web: <chat-mic-button>,
 * ui/src/ui/components/chat-speech.ts). Tap to record, tap again to stop; the
 * clip goes to this gateway's speech-to-text (POST /api/voice/stt, local
 * Whisper or the Setup › Voice provider) and the transcript lands in the
 * composer for review — never auto-sent.
 *
 * Reuses the call page's pieces: the 16 kHz m4a preset, transcribeClip() and
 * the app-wide mic arbiter (so the "Hey Infini" wake listener lets go first).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Platform } from 'react-native';
import { requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from 'expo-audio';

import { WAKE_RECORDING } from '../infini/wake/useWakeWord';
import { deleteClipFile, gatewayHttp, NOISE, transcribeClip } from '../infini/voice-client';
import { micArbiter } from '../infini/mic-arbiter';
import { tap } from '../utils/haptics';

const OWNER = 'chat-dictation';
const MAX_MS = 120_000;

/** idle → recording → transcribing → idle */
export function useDictation(onTranscript) {
  const recorder = useAudioRecorder(WAKE_RECORDING);
  const [phase, setPhase] = useState('idle');
  const phaseRef = useRef('idle');
  const capRef = useRef(null);
  const setP = (p) => { phaseRef.current = p; setPhase(p); };

  const stopRecorder = useCallback(async () => {
    if (capRef.current) clearTimeout(capRef.current);
    capRef.current = null;
    try { await recorder.stop(); } catch { return null; }
    return recorder.uri || null;
  }, [recorder]);

  useEffect(() => micArbiter.register(OWNER, async () => {
    if (phaseRef.current === 'recording') {
      await stopRecorder();
      setP('idle');
    }
  }), [stopRecorder]);

  useEffect(() => () => {
    if (phaseRef.current === 'recording') stopRecorder();
    micArbiter.release(OWNER);
  }, [stopRecorder]);

  const finish = useCallback(async () => {
    const uri = await stopRecorder();
    micArbiter.release(OWNER);
    if (!uri) { setP('idle'); return; }
    setP('transcribing');
    try {
      const text = await transcribeClip(await gatewayHttp(), { uri, mimeType: Platform.OS === 'web' ? 'audio/webm' : 'audio/m4a' });
      if (text && !NOISE.test(text)) onTranscript?.(text);
    } catch (err) {
      Alert.alert('Dictation failed', String(err?.message || err));
    } finally {
      deleteClipFile(uri);
      setP('idle');
    }
  }, [stopRecorder, onTranscript]);

  const toggle = useCallback(async () => {
    tap();
    if (phaseRef.current === 'recording') return finish();
    if (phaseRef.current !== 'idle') return undefined;
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm?.granted) {
        Alert.alert('Microphone needed', 'Allow microphone access to dictate a message.');
        return undefined;
      }
      await micArbiter.acquire(OWNER);
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync(WAKE_RECORDING);
      recorder.record();
      setP('recording');
      capRef.current = setTimeout(() => { if (phaseRef.current === 'recording') finish(); }, MAX_MS);
    } catch (err) {
      micArbiter.release(OWNER);
      setP('idle');
      Alert.alert('Could not start the microphone', String(err?.message || err));
    }
    return undefined;
  }, [recorder, finish]);

  return { phase, toggle };
}
