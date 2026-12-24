/**
 * Private-only (18+) voice personas: who may hear them.
 *
 * Some presets are opt-in, adult, owner-only styles. They must never speak
 * on a public or customer-facing surface: Discord / Telegram / IG / any
 * channel bot, group chats, broadcasts, sub-agents, cron jobs, Content
 * Studio, lesson / video VO, emails. They apply ONLY to
 *
 *   - voice turns where the provider authenticated the caller as the owner
 *     on a one-to-one call (not a Discord voice room, a conference, a stream);
 *   - text chat in the owner's own control UI / app chat (webchat channel),
 *     never a group, a sub-agent or a cron / hook session.
 *
 * Fail closed: no audience info = not private = the persona is dropped and
 * the agent speaks in its plain voice style.
 *
 * The flag is derived (preset id, or adult content in the text), never
 * stored, so saved configs stay valid for the strict schema and a user edit
 * cannot strip it.
 */

import { getVoicePersonaPreset } from "./persona-presets.js";
import type { ResolvedVoicePersona, VoicePersona } from "./persona-types.js";

/** UI label for private-only personas. */
export const PRIVATE_PERSONA_LABEL = "18+ / private";

/** Adult vocabulary that makes any persona (even a custom one) private-only. */
const ADULT_TEXT = /\bnigg|\bfuck|\bshit|\bbitch|\bmotherf/i;

/** True when this persona may only speak in the owner's private sessions. */
export function isPrivateOnlyPersona(p: Partial<VoicePersona> | null | undefined): boolean {
  if (!p) return false;
  const preset = p.presetId ? getVoicePersonaPreset(p.presetId) : undefined;
  if (preset?.privateOnly) return true;
  if (p.id && getVoicePersonaPreset(p.id)?.privateOnly) return true;
  const text = [
    p.card,
    p.greeting,
    p.signOff,
    ...(p.rules ?? []),
    ...(p.catchphrases ?? []),
    ...(p.vocabulary ?? []),
  ]
    .filter(Boolean)
    .join(" ");
  return ADULT_TEXT.test(text);
}

export type PersonaAudience =
  | {
      surface: "voice";
      /** The voice provider authenticated the caller as the owner. */
      callerIsOwner: boolean;
      /** Voice provider id ("local", "persona-test", "twilio", "discord"…). */
      provider?: string;
    }
  | {
      surface: "chat";
      /** Normalized message channel ("webchat" = the owner's control UI / app). */
      channel?: string;
      groupId?: string | null;
      spawnedBy?: string | null;
      sessionKey?: string | null;
    };

/** Voice providers that are rooms / broadcasts (others may be listening). */
const SHARED_VOICE_PROVIDER =
  /discord|group|conference|broadcast|public|stream|space|room|meet|live|customer|lead|funnel/i;

/** Session keys of automated / shared runs (never the owner's private chat). */
const AUTOMATED_SESSION =
  /(?:^|:)(?:cron|hook|subagent|spawn|group|channel|broadcast|webhook)(?::|$)/i;

/** True when the audience is the owner alone, in a private session. */
export function isOwnerPrivateAudience(a: PersonaAudience | null | undefined): boolean {
  if (!a) return false;
  if (a.surface === "voice") {
    return a.callerIsOwner === true && !SHARED_VOICE_PROVIDER.test(a.provider ?? "");
  }
  if (a.channel !== "webchat") return false;
  if (a.groupId || a.spawnedBy) return false;
  if (a.sessionKey && AUTOMATED_SESSION.test(a.sessionKey)) return false;
  return true;
}

/**
 * The persona this audience may hear: a private-only persona outside the
 * owner's private session becomes null (plain voice style, no persona).
 */
export function gatePersonaForAudience(
  r: ResolvedVoicePersona | null | undefined,
  audience: PersonaAudience | null | undefined,
): ResolvedVoicePersona | null {
  if (!r) return null;
  if (!isPrivateOnlyPersona(r.persona)) return r;
  return isOwnerPrivateAudience(audience) ? r : null;
}
