/**
 * Workspace preview tools — registered only for `agent:*:workspace-<id>`
 * sessions. They let the Workspace agent see and drive the live preview the
 * owner is watching (gateway → UI tab → preview iframe, headless fallback).
 * Schemas are deliberately flat and tiny so local models (Qwen/Basalt) call
 * them reliably.
 */
import fs from "node:fs/promises";
import path from "node:path";

import { Type } from "@sinclair/typebox";

import { resolveStateDir } from "../../config/paths.js";
import {
  callWorkspacePreview,
  workspaceDirectoryIdFromSession,
  type PreviewCallResult,
} from "../../gateway/workspace-preview-bridge.js";
import { type AnyAgentTool, imageResult, jsonResult } from "./common.js";

type ToolDef = {
  name: string;
  op: string;
  description: string;
  properties: Record<string, ReturnType<typeof Type.String> | ReturnType<typeof Type.Number>>;
  required?: string[];
};

const DEFS: ToolDef[] = [
  {
    name: "preview_reload",
    op: "reload",
    description:
      "Reload the live preview the owner is watching. Usually unnecessary: it reloads by itself after you edit files.",
    properties: {},
  },
  {
    name: "preview_navigate",
    op: "navigate",
    description: "Open a page of the project in the live preview, e.g. path '/about.html' or '/'.",
    properties: { path: Type.String({ description: "Path inside the project, e.g. /about.html" }) },
    required: ["path"],
  },
  {
    name: "preview_highlight",
    op: "highlight",
    description:
      "Draw a gold outline and label around an element in the owner's live preview so they see what you changed. selector is a CSS selector (or the element's exact text).",
    properties: {
      selector: Type.String({ description: "CSS selector, e.g. '#cube' or '.hero h1'" }),
      label: Type.Optional(
        Type.String({ description: "Short label shown next to it, e.g. 'New red cube'" }),
      ),
    },
    required: ["selector"],
  },
  {
    name: "preview_click",
    op: "click",
    description: "Click an element in the live preview (shows a gold ring on it).",
    properties: { selector: Type.String({ description: "CSS selector" }) },
    required: ["selector"],
  },
  {
    name: "preview_type",
    op: "type",
    description: "Type text into an input or textarea in the live preview.",
    properties: {
      selector: Type.String({ description: "CSS selector of the input" }),
      text: Type.String({ description: "Text to enter" }),
    },
    required: ["selector", "text"],
  },
  {
    name: "preview_scroll",
    op: "scroll",
    description: "Scroll the live preview: to an element (selector) or by direction 'down'/'up'.",
    properties: {
      selector: Type.Optional(Type.String()),
      direction: Type.Optional(Type.String({ description: "down or up" })),
    },
  },
  {
    name: "preview_screenshot",
    op: "screenshot",
    description:
      "Take a screenshot of the live preview and get the image back so you can check your own work visually. Do this after edits.",
    properties: {},
  },
  {
    name: "preview_console",
    op: "console",
    description: "Read recent console errors and warnings from the live preview.",
    properties: {},
  },
  {
    name: "preview_dom",
    op: "dom",
    description:
      "Read an element's HTML, text, size and key styles from the live preview (omit selector for the page body).",
    properties: { selector: Type.Optional(Type.String({ description: "CSS selector" })) },
  },
];

async function toResult(op: string, res: PreviewCallResult) {
  if (!res.ok) return jsonResult({ ok: false, error: res.error ?? "preview call failed" });
  const data = res.data ?? {};
  const dataUrl = typeof data.dataUrl === "string" ? data.dataUrl : "";
  const m = /^data:(image\/(png|jpeg|webp));base64,(.+)$/.exec(dataUrl);
  if (op === "screenshot" && m) {
    const dir = path.join(resolveStateDir(), "media", "workspace-preview");
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `preview-${Date.now()}.${m[2] === "jpeg" ? "jpg" : m[2]}`);
    await fs.writeFile(file, Buffer.from(m[3]!, "base64"));
    const { dataUrl: _drop, ...meta } = data;
    return imageResult({
      label: "preview_screenshot",
      path: file,
      base64: m[3]!,
      mimeType: m[1]!,
      extraText: JSON.stringify({ ok: true, via: res.via, ...meta, media: `MEDIA:${file}` }),
      details: { ok: true, via: res.via, ...meta },
    });
  }
  const { dataUrl: _d, ...rest } = data;
  return jsonResult({ ok: true, via: res.via, ...rest });
}

/** The preview_* tools for a session; empty for any non-workspace session. */
export function createWorkspacePreviewTools(
  opts: { agentSessionKey?: string } = {},
): AnyAgentTool[] {
  if (!workspaceDirectoryIdFromSession(opts.agentSessionKey)) return [];
  return DEFS.map((def) => ({
    label: def.name,
    name: def.name,
    description: def.description,
    parameters: Type.Object(def.properties),
    execute: async (_toolCallId: string, args: unknown) => {
      const params = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
      for (const key of def.required ?? []) {
        if (typeof params[key] !== "string" || !(params[key] as string).trim()) {
          return jsonResult({ ok: false, error: `${key} is required` });
        }
      }
      const res = await callWorkspacePreview(opts.agentSessionKey, def.op, params);
      return toResult(def.op, res);
    },
  })) as AnyAgentTool[];
}

export const WORKSPACE_PREVIEW_TOOL_NAMES = DEFS.map((d) => d.name);
