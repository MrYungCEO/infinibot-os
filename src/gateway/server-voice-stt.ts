/**
 * Browser-facing Speaches STT proxy.
 *
 * Same-origin so the UI can transcribe without CORS configuration on the
 * Speaches container. Forwards a multipart-audio POST to Speaches's
 * OpenAI-compatible /v1/audio/transcriptions and returns the JSON `{text}`
 * result straight back. Mirrors the shape of server-voice-tts.ts.
 *
 * Used by voice-chat's terminal mode — local Whisper STT in the browser
 * captures mic audio via VAD-Web, posts it here, and we relay to Speaches.
 */

import { restoreClearedVoiceUnit } from "../local-runtimes/gpu-clear.js";
import type { IncomingMessage, ServerResponse } from "node:http";

import { createSubsystemLogger } from "../logging/subsystem.js";

import { resolveReachableVoiceUrl, resolveVoiceUrls } from "./server-voice-urls.js";
import { createSttProvider, VoiceConfigError } from "./voice/providers/registry.js";
import { speachesSttLanguage } from "../media/speaches-stt-model.js";
import { localSttModel } from "./voice/local-setup/wire.js";
import { loadSttSettings } from "./voice/stt-settings.js";
import { sttVocabularyPrompt } from "../shared/stt/vocabulary.js";
import { gpuBusyResponse } from "./voice/local-setup/gpu-busy.js";
import { resolveSttRoute } from "./voice/runtime-status.js";
import { transcribeBuffer, type SttStartOptions } from "./voice/types.js";
import { localProvidersEnabled } from "../open-core/hosted-compat/config.js";
import {
  ServerWhisperBusyError,
  serverWhisperConfig,
  transcribeBufferOnServer,
} from "./voice/server-whisper.js";
import { finishTranscript, prepareSttAudio, transcribeSpeachesGuarded } from "./voice/stt-guard.js";

const log = createSubsystemLogger("voice/stt");

/** What one STT request did — filled in as it goes, logged once at the end. */
export type SttRequestMeta = {
  bytes: number;
  route?: string;
  model?: string;
  encoding?: string;
  chars?: number;
  error?: string;
  /** Anti-loop guard: seconds in → out after the silence trim, chunks, fallback retries. */
  guard?: string;
};

/** One log line per STT request so "nothing happens" is never invisible again. */
export function formatSttLogLine(status: number, ms: number, m: SttRequestMeta): string {
  const parts = [
    `POST /api/voice/stt ${status}`,
    `${ms}ms`,
    `in=${m.bytes}B`,
    m.encoding ? `enc=${m.encoding}` : "",
    m.route ? `route=${m.route}` : "",
    m.model ? `model=${m.model}` : "",
    typeof m.chars === "number" ? `text=${m.chars} chars` : "",
    m.guard ? `guard=${m.guard}` : "",
    m.error ? `error=${JSON.stringify(m.error.slice(0, 300))}` : "",
  ];
  return parts.filter(Boolean).join(" ");
}

/** Pull `text` / `error` out of a Speaches / provider reply body for the log. */
function noteReply(meta: SttRequestMeta, body: string, ok: boolean): void {
  try {
    const j = JSON.parse(body) as { text?: unknown; error?: unknown; detail?: unknown };
    if (ok && typeof j.text === "string") meta.chars = j.text.trim().length;
    if (!ok)
      meta.error =
        typeof j.error === "string" ? j.error : JSON.stringify(j.error ?? j.detail ?? body);
  } catch {
    if (ok) meta.chars = body.trim().length;
    else meta.error = body.slice(0, 300) || "empty upstream body";
  }
}

/**
 * Language + vocabulary prompt for local Whisper, read per request:
 * SPEACHES_STT_LANGUAGE env > voice-stt.json language (default en) ("auto" = detect);
 * prompt = the built-in product vocabulary + voice-stt.json vocabulary.
 */
export function localSttDecodeHints(): { language?: string; prompt: string } {
  const stt = loadSttSettings();
  const lang = speachesSttLanguage() || stt.language;
  return {
    language: lang && lang !== "auto" ? lang : undefined,
    prompt: sttVocabularyPrompt(stt.vocabulary),
  };
}

/** SPEACHES_MODEL env > voice.json stt.localModel > the one-click setup's model > SPEACHES_STT_MODEL / CPU default. */
function speachesModel(): string {
  return localSttModel();
}

/**
 * Pull the first file part out of a multipart/form-data body. Returns its raw
 * bytes plus a best-guess encoding hint from the filename/content-type. Used
 * to feed the non-Docker STT adapters, which take a buffer rather than a
 * forwarded multipart stream.
 */
function extractFilePart(
  body: Buffer,
  contentType: string,
): { bytes: Buffer; encoding: SttStartOptions["encoding"] } | null {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType);
  const boundary = m ? (m[1] || m[2]).trim() : null;
  if (!boundary) return null;
  const delim = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from("\r\n\r\n");

  let pos = 0;
  while (pos < body.length) {
    const start = body.indexOf(delim, pos);
    if (start < 0) break;
    const partStart = start + delim.length;
    const next = body.indexOf(delim, partStart);
    if (next < 0) break;
    const part = body.subarray(partStart, next);
    const sep = part.indexOf(headerSep);
    if (sep >= 0) {
      const headers = part.subarray(0, sep).toString("utf-8").toLowerCase();
      if (headers.includes('name="file"') || headers.includes("filename=")) {
        // Strip the leading CRLF after headers and the trailing CRLF before delim.
        let data = part.subarray(sep + headerSep.length);
        if (data.length >= 2 && data[data.length - 2] === 0x0d && data[data.length - 1] === 0x0a) {
          data = data.subarray(0, data.length - 2);
        }
        let encoding: SttStartOptions["encoding"] = "wav";
        if (headers.includes("webm")) encoding = "webm";
        else if (headers.includes("ogg")) encoding = "ogg";
        else if (headers.includes("mpeg") || headers.includes(".mp3")) encoding = "mp3";
        else if (headers.includes("wav")) encoding = "wav";
        return { bytes: Buffer.from(data), encoding };
      }
    }
    pos = next;
  }
  return null;
}

/** "12.4s→3.1s,1ch,r0" — what the guard did to this request's audio. */
function guardNote(p: Awaited<ReturnType<typeof prepareSttAudio>>, retries?: number): string {
  const t = p.trim;
  const span = t ? `${t.inSec}s→${t.outSec}s` : "undecoded";
  return `${span},${p.chunks.length}ch${retries !== undefined ? `,r${retries}` : ""}${p.nearSilent ? ",silent" : ""},${p.prepMs}ms`;
}

export async function handleVoiceSttRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  if (!req.url?.startsWith("/api/voice/stt")) return false;
  if (req.method !== "POST") return handleVoiceSttInner(req, res, { bytes: 0 });
  const started = Date.now();
  const meta: SttRequestMeta = { bytes: 0 };
  // The browser gave up (tab closed, network changed): say so, it explains a lost utterance.
  req.on("aborted", () => {
    meta.error ??= "client aborted the upload";
  });
  try {
    return await handleVoiceSttInner(req, res, meta);
  } finally {
    const status = res.statusCode || 0;
    const line = formatSttLogLine(status, Date.now() - started, meta);
    if (status >= 400 || meta.error) log.warn(line);
    else log.info(line);
  }
}

async function handleVoiceSttInner(
  req: IncomingMessage,
  res: ServerResponse,
  meta: SttRequestMeta,
): Promise<boolean> {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return true;
  }

  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return true;
  }

  try {
    // Buffer the inbound multipart body. The browser sends `multipart/form-data`
    // with one `file` part (audio blob) plus optional `model`/`language`/etc.
    // We don't need to parse it — just forward the raw bytes with the
    // original Content-Type header so the boundary stays intact.
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    const body = Buffer.concat(chunks);
    meta.bytes = body.length;

    const contentType = req.headers["content-type"];
    if (!contentType || !contentType.startsWith("multipart/")) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: "expected multipart/form-data with `file` (audio) and optional `model`/`language`",
        }),
      );
      return true;
    }

    // ── Runtime router ───────────────────────────────────────────────────
    // resolveSttRoute() is the single decision point: cloud / native / docker
    // / unconfigured. Only mode==='docker' falls through to the Speaches proxy
    // below. An unconfigured stack — or a cloud provider with no key, or a
    // native stack with no whisper binary — fails here with a specific,
    // actionable error and does NOT silently default to docker.
    const route = resolveSttRoute();
    meta.route =
      route.kind === "docker"
        ? "docker"
        : `${route.kind}${route.provider ? `:${route.provider}` : ""}`;
    // Nothing else set up (a fresh cloud Machine), or "local" STT on a cloud Machine
    // (no Speaches container there): the gateway's own whisper.cpp tiny answers —
    // queued, one at a time (voice/server-whisper.ts).
    const useServerWhisper =
      Boolean(serverWhisperConfig()) &&
      (Boolean(route.error) || !route.cfg || (route.kind === "docker" && !localProvidersEnabled()));
    if (route.kind !== "docker" || useServerWhisper) {
      if (useServerWhisper) {
        const part = extractFilePart(body, contentType);
        meta.encoding = part?.encoding;
        meta.route = "server-whisper";
        meta.model = "whisper.cpp";
        if (!part) {
          meta.error = "no file part";
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "could not find `file` part in multipart body" }));
          return true;
        }
        try {
          const text = await transcribeBufferOnServer(part.bytes, part.encoding ?? "wav");
          meta.chars = text.length;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ text, engine: "server-whisper" }));
        } catch (err) {
          const busy = err instanceof ServerWhisperBusyError;
          meta.error = (err as Error).message;
          res.writeHead(busy ? 429 : 502, {
            "Content-Type": "application/json",
            ...(busy ? { "Retry-After": "3" } : {}),
          });
          res.end(
            JSON.stringify({ error: `voice STT (server whisper): ${(err as Error).message}` }),
          );
        }
        return true;
      }
      // unconfigured / missing-key / missing-binary → specific 503, never docker.
      if (route.error || !route.cfg) {
        meta.error = route.error ?? "STT not configured";
        res.writeHead(503, {
          "Content-Type": "application/json",
        });
        res.end(JSON.stringify({ error: route.error ?? "STT not configured" }));
        return true;
      }
      const part = extractFilePart(body, contentType);
      meta.encoding = part?.encoding;
      if (!part) {
        meta.error = "no file part";
        res.writeHead(400, {
          "Content-Type": "application/json",
        });
        res.end(JSON.stringify({ error: "could not find `file` part in multipart body" }));
        return true;
      }
      try {
        const sttProvider = createSttProvider(route.cfg.stt);
        // Trim silence + chunk at pauses before the provider sees it (loops start in silence).
        const prepared = await prepareSttAudio(part.bytes, part.encoding ?? "wav");
        meta.guard = guardNote(prepared);
        const pieces: string[] = [];
        for (const c of prepared.chunks) {
          pieces.push(
            await transcribeBuffer(sttProvider, c.bytes, {
              encoding: c.encoding as SttStartOptions["encoding"],
            }),
          );
        }
        const text = finishTranscript(pieces.join(" "), {
          where: `api/voice/stt ${meta.route}`,
          nearSilent: prepared.nearSilent,
          extra: { trim: prepared.trim },
        });
        meta.chars = text.trim().length;
        res.writeHead(200, {
          "Content-Type": "application/json",
        });
        res.end(JSON.stringify({ text }));
        return true;
      } catch (err) {
        const status = err instanceof VoiceConfigError ? 503 : 502;
        meta.error = (err as Error).message;
        res.writeHead(status, {
          "Content-Type": "application/json",
        });
        res.end(
          JSON.stringify({
            error: `voice STT (${route.provider}): ${(err as Error).message}`,
          }),
        );
        return true;
      }
    }

    // ── Docker (Speaches) path — only when mode==='docker' ────────────────
    // Rebuild the multipart with the model Speaches ACTUALLY has loaded
    // (SPEACHES_MODEL env / DEFAULT_MODEL) rather than forwarding the browser's
    // hardcoded model name. The browser sends e.g. "Systran/faster-whisper-medium"
    // but the container is configured (compose WHISPER_MODEL) with a different
    // model — forwarding it verbatim makes Speaches 404 "model not installed"
    // and every transcription fails. Injecting the configured model here makes
    // STT work regardless of what any client sends.
    // Honor the satellite-wide voice node toggle with automatic fallback (same
    // as TTS): local Docker Speaches or the master's, whichever is selected and
    // reachable.
    const speachesEndpoint = await resolveReachableVoiceUrl("speaches");
    const SPEACHES_URL = speachesEndpoint.url;
    if (speachesEndpoint.fellBack) {
      console.warn(
        `[VoiceStt] preferred voice node "${speachesEndpoint.preferred}" unreachable — fell back to "${speachesEndpoint.node}" (${SPEACHES_URL})`,
      );
    }
    const part = extractFilePart(body, contentType);
    meta.encoding = part?.encoding;
    if (!part) {
      meta.error = "no file part";
      res.writeHead(400, {
        "Content-Type": "application/json",
      });
      res.end(JSON.stringify({ error: "could not find `file` part in multipart body" }));
      return true;
    }
    meta.model = speachesModel();
    // Language hint (SPEACHES_STT_LANGUAGE / voice.json stt.language) skips detection
    // (~1 s on a CPU, and no mis-detected language on short clips); the vocabulary
    // prompt biases Whisper toward the product names it otherwise mishears.
    const hints = localSttDecodeHints();
    const language = hints.language;
    // Anti-loop guard (voice/stt-guard.ts): lenient silence trim + ≤ 28 s chunks cut at
    // pauses, then one verbose_json decode per chunk with the temperature fallback
    // Speaches doesn't do on its own, then the repeat/hallucination post-filter.
    // Speaches' own VAD stays OFF — it used to strip whole clips ("kept: <none>").
    const prepared = await prepareSttAudio(part.bytes, part.encoding ?? "wav");
    const guarded = await transcribeSpeachesGuarded(prepared, {
      model: meta.model,
      language: language || undefined,
      prompt: hints.prompt || undefined,
      call: async (fd) => {
        const r = await fetch(`${SPEACHES_URL}/v1/audio/transcriptions`, {
          method: "POST",
          body: fd,
        }).catch((err) => {
          // Clear GPU stopped the STT unit: bring it back for the next utterance.
          void restoreClearedVoiceUnit(/stt/i).catch(() => false);
          throw err;
        });
        return {
          ok: r.ok,
          status: r.status,
          body: await r.text(),
          contentType: r.headers.get("content-type"),
        };
      },
    });
    meta.guard = guardNote(prepared, guarded.ok ? guarded.retries : undefined);
    if (guarded.ok) {
      const text = finishTranscript(guarded.text, {
        where: "api/voice/stt docker",
        nearSilent: prepared.nearSilent,
        extra: { trim: prepared.trim, attempts: guarded.attempts },
      });
      meta.chars = text.length;
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-cache" });
      res.end(JSON.stringify({ text }));
      return true;
    }
    noteReply(meta, guarded.body, false);
    // A full graphics card is not a server bug: answer 503 with who holds
    // the GPU and the ways out (processor / smaller model) instead of a 500.
    const busy = await gpuBusyResponse(guarded.body, guarded.status);
    if (busy) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify(busy));
      return true;
    }
    // Forward the upstream status + body so the browser sees the
    // real reason (model missing, bad request, etc.).
    res.writeHead(guarded.status || 502, {
      "Content-Type": guarded.contentType || "application/json",
    });
    res.end(guarded.body);
    return true;
  } catch (err: any) {
    meta.error = `proxy error: ${err?.message || err}`;
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: `STT proxy failed: ${err?.message || err}`,
          upstream: resolveVoiceUrls().speaches,
          defaultModel: speachesModel(),
        }),
      );
    }
    return true;
  }
}
