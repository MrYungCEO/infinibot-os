/**
 * Image requests on key-less CLI brains (ChatGPT via Codex, Grok via Grok
 * Build): detect them, and build the per-turn instructions that send them to
 * the CLI's OWN image tool (on the user's plan, no API key) — FlyPic is only
 * a fallback the user asks for — or, when the CLI has no image tool on this
 * account, make it say so plainly instead of pretending.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const IMAGE_NOUN =
  /\b(?:image|images|picture|pictures|pic|pics|photo|photos|logo|logos|icon|icons|illustration|illustrations|drawing|painting|poster|wallpaper|banner|thumbnail|avatar|sticker|artwork|render|sketch|mockup|meme)\b/i;
const MAKE_VERB =
  /\b(?:generate|make|create|draw|design|paint|render|produce|imagine|illustrate|sketch|give me|show me|edit|redo|regenerate|another)\b/i;

/** "make a gold infinity logo on black", "draw me a cat", "generate an image of …". */
export function isImageRequest(prompt: string): boolean {
  const t = (prompt ?? "").slice(0, 4000);
  if (!t.trim()) return false;
  if (
    /\b(?:imagine|draw|paint|illustrate|sketch)\b/i.test(t) &&
    !/\bimagine (?:if|that)\b/i.test(t)
  )
    return true;
  return IMAGE_NOUN.test(t) && MAKE_VERB.test(t);
}

/** The user named FlyPic, so FlyPic is what they want. */
export function mentionsFlyPic(prompt: string): boolean {
  return /\bfly\s?pic\b/i.test(prompt ?? "");
}

export type CliImageBrain = "codex" | "grok";

const BRAIN_LABEL: Record<CliImageBrain, string> = {
  codex: "ChatGPT (Codex)",
  grok: "Grok (Grok Build)",
};

/**
 * Instructions for one image-request turn.
 *
 *   available   → use the built-in image tool; InfiniBot attaches the file
 *   unavailable → say so in one sentence, offer the other brain / FlyPic,
 *                 never claim an image was made
 */
export function cliImageGuidance(params: {
  brain: CliImageBrain;
  available: boolean;
  /** Why the built-in tool is missing (plain English). */
  reason?: string;
  /** The user asked for FlyPic by name. */
  wantsFlyPic: boolean;
  /** Other key-less brains that CAN make images right now. */
  alternatives?: CliImageBrain[];
}): string {
  if (params.wantsFlyPic) {
    return [
      "The user asked for FlyPic: generate the image with the FlyPic tool (InfiniBot's flypic_generate_image).",
      "If FlyPic fails (for example no credit), say so plainly and quote its error; never claim an image was made.",
    ].join(" ");
  }
  if (params.available) {
    return [
      "Image request: generate it with your OWN built-in image generation tool (image_gen). It runs on the user's subscription and needs no API key.",
      "Do not use FlyPic, flypic_generate_image or any other MCP image tool for this unless the built-in tool fails or the user asks for FlyPic.",
      "InfiniBot attaches every image you generate to your reply automatically: don't paste file paths, don't re-open the file, just say briefly what you made.",
      "If the built-in tool fails, say so plainly with its error and offer FlyPic instead of pretending.",
    ].join(" ");
  }
  const alts = (params.alternatives ?? []).filter((b) => b !== params.brain);
  const offers = [
    ...alts.map(
      (b) =>
        `switching this chat to the ${BRAIN_LABEL[b]} brain, which can generate images on the user's plan`,
    ),
    "FlyPic (InfiniBot's image tool, uses the user's FlyPic account)",
  ];
  return [
    `Image request, but you have NO built-in image generation tool here${params.reason ? ` (${params.reason})` : ""}.`,
    "Do not pretend: never claim you made, attached or saved an image, and don't describe an imaginary one.",
    `Tell the user in one or two plain sentences that this brain can't make images right now${params.reason ? " and why" : ""}, then offer: ${offers.join("; or ")}.`,
    "Do not call FlyPic or any image tool unless the user asks for it.",
  ].join(" ");
}

/** TOML basic string for `-c key="…"` overrides. */
export function tomlString(value: string): string {
  return `"${value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")}"`;
}

// ── Grok Build capability ───────────────────────────────────────────────────

/**
 * Grok Build's server-pushed settings (~/.grok/settings_cache.json):
 * `image_gen_enabled` / `imagine_tools_disabled`. Verified 2026-11-05: Grok
 * Build 1.0.70 on a SuperGrok login has image_gen / image_edit / video_gen
 * built-ins and image_gen_enabled=true. Unknown (no cache) = available.
 */
export function grokNativeImageAvailable(opts?: {
  grokHome?: string;
  readFile?: (file: string) => string;
}): { available: boolean; reason?: string } {
  const home = opts?.grokHome ?? process.env.GROK_HOME ?? path.join(os.homedir(), ".grok");
  const read = opts?.readFile ?? ((f: string) => fs.readFileSync(f, "utf-8"));
  let settings: Record<string, unknown> | null = null;
  try {
    const outer = JSON.parse(read(path.join(home, "settings_cache.json"))) as {
      payload?: unknown;
      settings?: unknown;
    };
    const payload =
      typeof outer.payload === "string"
        ? (JSON.parse(outer.payload) as Record<string, unknown>)
        : outer;
    const s = (payload as { settings?: unknown }).settings;
    settings = s && typeof s === "object" ? (s as Record<string, unknown>) : null;
  } catch {
    settings = null;
  }
  if (!settings) return { available: true };
  if (settings.imagine_tools_disabled === true || settings.image_gen_enabled === false) {
    return {
      available: false,
      reason: "image generation is turned off for this Grok account",
    };
  }
  return { available: true };
}

/** Is Grok Build signed in? (auth.json present and non-empty.) */
export function grokSignedIn(opts?: { grokHome?: string }): boolean {
  const home = opts?.grokHome ?? process.env.GROK_HOME ?? path.join(os.homedir(), ".grok");
  try {
    return fs.statSync(path.join(home, "auth.json")).size > 2;
  } catch {
    return false;
  }
}
