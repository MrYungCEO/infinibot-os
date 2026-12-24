/**
 * workspace.transcribe.file — Transcribe an uploaded audio/video file with the
 * gateway's local speech-to-text (stt-gpu / Speaches; the same endpoint the
 * voice stack uses) and save the result into the workspace as documents:
 *   transcripts/<name>-<stamp>.md  (timestamped document)
 *   transcripts/<name>-<stamp>.srt / .txt
 * Dictation and voice calls need no RPC — they ride /api/voice/stt and the
 * existing voice-call session code.
 */
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../../config/paths.js";
import { getDirectoryStore } from "../../directories/store.js";
import { guardPath } from "../../workspace/fs-guard.js";
import { localSttDecodeHints } from "../server-voice-stt.js";
import { resolveReachableVoiceUrl } from "../server-voice-urls.js";
import { localSttModel } from "../voice/local-setup/wire.js";
import {
  toMarkdownDoc,
  toPlainText,
  toSrt,
  toTimestampedTxt,
  transcribeFileBytes,
} from "../voice/file-transcribe.js";
import type { GatewayRequestHandlers } from "./types.js";

const MAX_BYTES = 200 * 1024 * 1024;

function slug(name: string): string {
  const base = name
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (base || "recording").slice(0, 60);
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export const workspaceVoiceHandlers: GatewayRequestHandlers = {
  "workspace.transcribe.file": async ({ params, respond }) => {
    try {
      const name = typeof params.name === "string" && params.name ? params.name : "recording";
      const b64 = typeof params.dataBase64 === "string" ? params.dataBase64 : "";
      if (!b64) throw new Error("dataBase64 is required");
      const bytes = Buffer.from(b64, "base64");
      if (!bytes.length) throw new Error("The file was empty");
      if (bytes.length > MAX_BYTES) throw new Error("File too large to transcribe (200 MB max)");

      const hints = localSttDecodeHints();
      const language =
        typeof params.language === "string" && params.language && params.language !== "auto"
          ? params.language
          : hints.language;
      const endpoint = await resolveReachableVoiceUrl("speaches");
      const model = localSttModel();
      const { segments, durationSec } = await transcribeFileBytes(bytes, {
        model,
        language: language || undefined,
        prompt: hints.prompt || undefined,
        call: async (fd) => {
          const r = await fetch(`${endpoint.url}/v1/audio/transcriptions`, {
            method: "POST",
            body: fd,
          });
          return { ok: r.ok, status: r.status, body: await r.text() };
        },
      });

      const srt = toSrt(segments);
      const txt = toTimestampedTxt(segments);
      const md = toMarkdownDoc(name, segments, { source: name, durationSec, language });
      const result: Record<string, unknown> = {
        name,
        durationSec,
        segments,
        text: toPlainText(segments),
        srt,
        txt,
        markdown: md,
        engine: model,
      };

      const directoryId = typeof params.directoryId === "string" ? params.directoryId : "";
      if (directoryId) {
        const entry = getDirectoryStore(resolveStateDir()).get(directoryId);
        const base =
          entry?.path ??
          (typeof params.workspacePath === "string" ? guardPath(params.workspacePath) : "");
        if (!base || !fs.existsSync(base)) throw new Error("Workspace directory was not found");
        const dir = path.join(path.resolve(base), "transcripts");
        fs.mkdirSync(dir, { recursive: true });
        const stem = `${slug(name)}-${stamp()}`;
        const files = {
          md: path.join(dir, `${stem}.md`),
          srt: path.join(dir, `${stem}.srt`),
          txt: path.join(dir, `${stem}.txt`),
        };
        fs.writeFileSync(files.md, md, "utf-8");
        fs.writeFileSync(files.srt, srt, "utf-8");
        fs.writeFileSync(files.txt, txt, "utf-8");
        result.files = files;
      }
      respond(true, result);
    } catch (err) {
      respond(false, undefined, {
        code: "TRANSCRIBE_FAILED",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  },
};
