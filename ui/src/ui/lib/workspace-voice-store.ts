/**
 * Workspace voice state shared by the composer buttons (<ws-voice-tools>) and
 * the panel above the composer (<ws-voice-panel>): the latest file
 * transcription job. Module-level so both elements — in different shadow
 * roots — see one job.
 */
import type { GatewayBrowserClient } from "../gateway";

export type TranscriptSegment = { start: number; end: number; text: string };

export type TranscribeJob =
  | { phase: "idle" }
  | { phase: "working"; name: string; note: string }
  | { phase: "error"; name: string; message: string }
  | {
      phase: "done";
      name: string;
      durationSec: number;
      segments: TranscriptSegment[];
      srt: string;
      txt: string;
      text: string;
      files?: { md: string; srt: string; txt: string };
    };

export const WS_TRANSCRIBE_EVENT = "infinibot:ws-transcribe";

let job: TranscribeJob = { phase: "idle" };
export const transcribeJob = {
  get: () => job,
  set(next: TranscribeJob) {
    job = next;
    window.dispatchEvent(new CustomEvent(WS_TRANSCRIBE_EVENT));
  },
};

/** The gateway takes up to ~18 MB per call over the socket: larger media is reduced to 16 kHz mono first. */
export const RAW_UPLOAD_LIMIT = 14 * 1024 * 1024;

export function bytesToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Decode any audio/video the browser can play and re-encode it as 16 kHz mono WAV (smaller upload). */
export async function downsampleToWav(file: File): Promise<Blob> {
  const { encodeWav } = await import("./stt/audio-capture.js");
  const ctx = new OfflineAudioContext(1, 16_000, 16_000);
  const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
  const len = Math.ceil(decoded.duration * 16_000);
  const off = new OfflineAudioContext(1, len, 16_000);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return encodeWav(rendered.getChannelData(0), 16_000);
}

export async function transcribeFile(
  client: GatewayBrowserClient,
  file: File,
  directoryId: string | null,
): Promise<void> {
  transcribeJob.set({ phase: "working", name: file.name, note: "Reading the file" });
  try {
    let payload: Blob = file;
    let name = file.name;
    if (file.size > RAW_UPLOAD_LIMIT) {
      transcribeJob.set({ phase: "working", name, note: "Preparing the audio" });
      payload = await downsampleToWav(file);
      if (payload.size > RAW_UPLOAD_LIMIT * 1.2)
        throw new Error("This recording is too long for one upload (about 9 minutes of audio at most). Trim it or split it.");
    }
    transcribeJob.set({ phase: "working", name, note: "Transcribing on this computer" });
    const dataBase64 = bytesToBase64(await payload.arrayBuffer());
    const res = await client.request<{
      name: string;
      durationSec: number;
      segments: TranscriptSegment[];
      srt: string;
      txt: string;
      text: string;
      files?: { md: string; srt: string; txt: string };
    }>("workspace.transcribe.file", { name, dataBase64, ...(directoryId ? { directoryId } : {}) });
    if (!res.segments?.length) throw new Error("No speech was found in this file.");
    transcribeJob.set({ phase: "done", ...res, name });
  } catch (err) {
    transcribeJob.set({ phase: "error", name: file.name, message: (err as Error).message || String(err) });
  }
}

export function downloadText(filename: string, text: string, mime = "text/plain"): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
