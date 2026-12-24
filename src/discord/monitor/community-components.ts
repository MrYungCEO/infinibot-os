/**
 * Catch-all Carbon components for community-manager buttons (`cm:…`) and
 * select menus (`cmsel:…`). A press is published on the community event bus
 * (src/discord/community-events.ts); the first subscriber reply is sent back
 * as the interaction response (ephemeral by default). With no subscriber the
 * member gets a short "not active" notice instead of Discord's failure toast.
 *
 * The response is posted with raw REST so subscribers can return plain
 * Discord component JSON (buttons / selects) without Carbon row classes, and
 * straight to Discord (directInteractionRest) so it never waits in Carbon's
 * serial request queue.
 */

import {
  Button,
  Modal,
  StringSelectMenu,
  type ButtonInteraction,
  type ComponentData,
  type ModalInteraction,
  type StringSelectMenuInteraction,
} from "@buape/carbon";
import { ButtonStyle, InteractionResponseType, MessageFlags, Routes } from "discord-api-types/v10";

import { createSubsystemLogger } from "../../logging/subsystem.js";
import {
  COMMUNITY_BUTTON_KEY,
  COMMUNITY_MODAL_KEY,
  COMMUNITY_SELECT_KEY,
  emitDiscordCommunityEvent,
  instantDiscordCommunityModal,
  snowflakeToMs,
  type DiscordCommunityComponentReply,
  type DiscordCommunityUser,
} from "../community-events.js";
import { takeInteractionReceivedAt } from "./interaction-fast-lane.js";

const log = createSubsystemLogger("discord/community");

type RawInteraction = {
  id?: string;
  token?: string;
  application_id?: string;
  guild_id?: string;
  channel_id?: string;
  member?: { user?: RawUser; roles?: string[] };
  user?: RawUser;
  data?: { custom_id?: string; values?: string[]; components?: RawModalRow[] };
};
type RawModalInput = { type?: number; custom_id?: string; value?: string };
/** Modal submit rows: legacy action rows (`components[]`) or Label (`component`). */
type RawModalRow = RawModalInput & { components?: RawModalInput[]; component?: RawModalInput };
type RawUser = {
  id?: string;
  username?: string;
  global_name?: string | null;
  avatar?: string | null;
  bot?: boolean;
};

function toUser(raw: RawUser | undefined): DiscordCommunityUser | null {
  if (!raw?.id) return null;
  return {
    id: raw.id,
    username: raw.username ?? raw.id,
    globalName: raw.global_name ?? null,
    avatar: raw.avatar ?? null,
    bot: raw.bot === true,
  };
}

const INACTIVE_REPLY: DiscordCommunityComponentReply = {
  content: "This community action isn't active right now. Please try again later.",
};

const SLOW_MODAL_REPLY = "That took too long to open. Please press the button again.";

/** The REST surface the dispatchers need (interaction callback + @original edit). */
export type InteractionRest = {
  post: (path: string, opts: { body: unknown }) => Promise<unknown>;
  patch: (path: string, opts: { body: unknown }) => Promise<unknown>;
};

/**
 * Interaction callbacks sent straight to Discord, NOT through Carbon's
 * RequestClient. Carbon queues every bot request in one serial queue (and
 * waits out other routes' rate limits in it), so under load an interaction
 * callback could sit behind message sends / member fetches for seconds and
 * miss Discord's 3 s window ("Unknown interaction" → "This interaction
 * failed"). Callback and interaction-webhook routes are authenticated by the
 * interaction token in the path, need no bot token and are not subject to the
 * global rate limit.
 */
export function directInteractionRest(
  fetchImpl: typeof fetch = fetch,
  baseUrl = "https://discord.com/api/v10",
): InteractionRest {
  const send = async (method: "POST" | "PATCH", path: string, body: unknown) => {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      let msg = `${res.status}`;
      try {
        const j = (await res.json()) as { message?: string; code?: number };
        if (j?.message) msg = `${j.message} (${j.code ?? res.status})`;
      } catch {
        // no body
      }
      throw new Error(msg);
    }
    return null;
  };
  return {
    post: (path, o) => send("POST", path, o.body),
    patch: (path, o) => send("PATCH", path, o.body),
  };
}

/** Ms since Discord created the interaction (snowflake time); null if unknown. */
function interactionAgeMs(id: string | undefined, now: number): number | null {
  if (!id) return null;
  try {
    return now - (Number(BigInt(id) >> 22n) + 1420070400000);
  } catch {
    return null;
  }
}

/**
 * `press→gateway` = Discord snowflake time to our gateway frame receipt,
 * `gateway→handler` = frame receipt to the handler starting (queueing /
 * event-loop stall), `callback` = the Discord REST round trip.
 */
function latencyLine(
  customId: string,
  what: string,
  id: string | undefined,
  receivedAt: number | null,
  t0: number,
  tEnd: number,
): string {
  const created = id ? snowflakeToMs(id) : null;
  const toGateway = created !== null && receivedAt !== null ? receivedAt - created : null;
  const toHandler = receivedAt !== null ? t0 - receivedAt : null;
  const age = created !== null ? t0 - created : null;
  return `community ${customId.split(":")[0]} ${what}: arrived ${age ?? "?"}ms after press (press→gateway ${toGateway ?? "?"}ms, gateway→handler ${toHandler ?? "?"}ms), callback ${tEnd - t0}ms`;
}

/** Default wait for a subscriber reply before a button/select answer is deferred. */
export const COMPONENT_DEFER_AFTER_MS = 1500;

/**
 * A `cm:` button / `cmsel:` select press.
 *
 * The subscriber reply is raced against `deferAfterMs`:
 *   - in time + `modal` → the form opens (Modal callback). A Modal response
 *     cannot be deferred, so modal subscribers must answer synchronously
 *     from static config (signal proof does).
 *   - in time + text    → ChannelMessageWithSource.
 *   - too slow          → a deferred ephemeral "thinking" response goes out
 *     first; the reply edits @original when it arrives (a late modal becomes
 *     "press the button again").
 * Subscriber work never delays the callback past `deferAfterMs`.
 */
export async function dispatchComponent(
  rest: InteractionRest,
  raw: RawInteraction,
  accountId: string,
  values: string[],
  opts: { deferAfterMs?: number; now?: () => number } = {},
): Promise<void> {
  const now = opts.now ?? Date.now;
  const t0 = now();
  const customId = raw.data?.custom_id ?? "";
  // Instant forms (signal proof): the Modal callback is the FIRST awaited
  // call — no subscriber, lookup, config or permission read runs before it.
  const instant = values.length === 0 ? instantDiscordCommunityModal(customId) : null;
  if (instant && isCommunityModal(instant) && raw.id && raw.token) {
    const receivedAt = takeInteractionReceivedAt(raw.id);
    try {
      await rest.post(Routes.interactionCallback(raw.id, raw.token), {
        body: { type: InteractionResponseType.Modal, data: instant },
      });
      log.info(`${latencyLine(customId, "instant modal opened", raw.id, receivedAt, t0, now())}`);
    } catch (err) {
      log.warn(
        `community instant modal open failed: ${String(err)} (${latencyLine(customId, "instant modal", raw.id, receivedAt, t0, now())})`,
      );
    }
    // Subscribers still see the press (activity / analytics); replies ignored.
    const presser = toUser(raw.member?.user ?? raw.user);
    if (presser) {
      void emitDiscordCommunityEvent(
        {
          kind: "component",
          accountId,
          guildId: raw.guild_id ?? null,
          channelId: raw.channel_id ?? null,
          user: presser,
          customId,
          values,
          ...(Array.isArray(raw.member?.roles)
            ? { memberRoleIds: raw.member.roles.map(String) }
            : {}),
        },
        (err) => log.warn(`community component listener failed: ${String(err)}`),
      ).catch(() => {});
    }
    return;
  }
  const user = toUser(raw.member?.user ?? raw.user);
  // `first` resolves as soon as the winning reply is known; `replyP` once
  // every subscriber is done (only awaited on the slow/deferred path).
  let announce!: (r: DiscordCommunityComponentReply | null) => void;
  const firstP = new Promise<DiscordCommunityComponentReply | null>((r) => (announce = r));
  const replyP: Promise<DiscordCommunityComponentReply | null> = user
    ? emitDiscordCommunityEvent(
        {
          kind: "component",
          accountId,
          guildId: raw.guild_id ?? null,
          channelId: raw.channel_id ?? null,
          user,
          customId,
          values,
          ...(Array.isArray(raw.member?.roles)
            ? { memberRoleIds: raw.member.roles.map(String) }
            : {}),
        },
        (err) => log.warn(`community component listener failed: ${String(err)}`),
        (r) => announce(r),
      ).catch(() => null)
    : Promise.resolve(null);
  void replyP.then((r) => announce(r));
  if (!raw.id || !raw.token) return;
  const callback = Routes.interactionCallback(raw.id, raw.token);
  const SLOW = Symbol("slow");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const first = await Promise.race([
    firstP,
    new Promise<typeof SLOW>((resolve) => {
      timer = setTimeout(() => resolve(SLOW), opts.deferAfterMs ?? COMPONENT_DEFER_AFTER_MS);
      timer.unref?.();
    }),
  ]);
  if (timer) clearTimeout(timer);
  const age = interactionAgeMs(raw.id, t0);
  const receivedAt = takeInteractionReceivedAt(raw.id);
  const split =
    receivedAt !== null && age !== null
      ? ` (press→gateway ${age - (t0 - receivedAt)}ms, gateway→handler ${t0 - receivedAt}ms)`
      : "";
  const timing = (what: string, tCb: number) =>
    `community ${customId.split(":")[0]} ${what}: arrived ${age ?? "?"}ms after press${split}, subscribers ${tCb - t0}ms, callback ${now() - tCb}ms`;

  if (first !== SLOW) {
    const out = first ?? INACTIVE_REPLY;
    const tCb = now();
    if (out.modal && isCommunityModal(out.modal)) {
      try {
        await rest.post(callback, {
          body: { type: InteractionResponseType.Modal, data: out.modal },
        });
        log.info(timing("modal opened", tCb));
      } catch (err) {
        log.warn(`community modal open failed: ${String(err)} (${timing("modal", tCb)})`);
      }
      return;
    }
    try {
      await rest.post(callback, {
        body: {
          type: InteractionResponseType.ChannelMessageWithSource,
          data: {
            content: out.content.slice(0, 2000),
            flags: out.ephemeral === false ? 0 : MessageFlags.Ephemeral,
            components: out.components ?? [],
            allowed_mentions: { parse: [] },
          },
        },
      });
    } catch (err) {
      log.warn(`community component reply failed: ${String(err)} (${timing("reply", tCb)})`);
    }
    return;
  }

  // Slow subscriber: acknowledge now, edit the "thinking" message afterwards.
  const tCb = now();
  try {
    await rest.post(callback, {
      body: {
        type: InteractionResponseType.DeferredChannelMessageWithSource,
        data: { flags: MessageFlags.Ephemeral },
      },
    });
    log.info(timing("deferred (slow subscriber)", tCb));
  } catch (err) {
    log.warn(`community component defer failed: ${String(err)} (${timing("defer", tCb)})`);
    return;
  }
  const out = (await firstP) ?? INACTIVE_REPLY;
  if (!raw.application_id) return;
  const late = out.modal && isCommunityModal(out.modal);
  try {
    await rest.patch(`/webhooks/${raw.application_id}/${raw.token}/messages/@original`, {
      body: {
        content: (late ? SLOW_MODAL_REPLY : out.content).slice(0, 2000),
        components: late ? [] : (out.components ?? []),
        allowed_mentions: { parse: [] },
      },
    });
  } catch (err) {
    log.warn(`community component reply failed: ${String(err)}`);
  }
}

/** Only `cmm:` forms are opened, so the submit comes back to this module. */
function isCommunityModal(m: {
  custom_id?: unknown;
  title?: unknown;
  components?: unknown;
}): boolean {
  return (
    typeof m.custom_id === "string" &&
    m.custom_id.startsWith(`${COMMUNITY_MODAL_KEY}:`) &&
    typeof m.title === "string" &&
    Array.isArray(m.components)
  );
}

/** Text values of a modal submit, keyed by input custom id (both row shapes). */
export function modalFields(rows: RawModalRow[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const take = (c: RawModalInput | undefined) => {
    if (c?.custom_id && typeof c.value === "string") out[c.custom_id] = c.value;
  };
  for (const row of rows ?? []) {
    take(row);
    take(row.component);
    for (const c of row.components ?? []) take(c);
  }
  return out;
}

/**
 * A `cmm:` form submit. The answer is deferred (ephemeral) first so slow
 * subscribers (a back-office lookup) never hit Discord's 3 s limit, then the
 * subscriber reply replaces the "thinking" message.
 */
export async function dispatchModalSubmit(
  rest: InteractionRest,
  raw: RawInteraction,
  accountId: string,
): Promise<void> {
  if (!raw.id || !raw.token) return;
  try {
    await rest.post(Routes.interactionCallback(raw.id, raw.token), {
      body: {
        type: InteractionResponseType.DeferredChannelMessageWithSource,
        data: { flags: MessageFlags.Ephemeral },
      },
    });
  } catch (err) {
    log.warn(`community modal defer failed: ${String(err)}`);
    return;
  }
  const user = toUser(raw.member?.user ?? raw.user);
  let reply: DiscordCommunityComponentReply | null = null;
  if (user) {
    reply = await emitDiscordCommunityEvent(
      {
        kind: "modal_submit",
        accountId,
        guildId: raw.guild_id ?? null,
        channelId: raw.channel_id ?? null,
        user,
        customId: raw.data?.custom_id ?? "",
        fields: modalFields(raw.data?.components),
        ...(Array.isArray(raw.member?.roles)
          ? { memberRoleIds: raw.member.roles.map(String) }
          : {}),
      },
      (err) => log.warn(`community modal listener failed: ${String(err)}`),
    );
  }
  const out = reply ?? INACTIVE_REPLY;
  if (!raw.application_id) return;
  try {
    await rest.patch(`/webhooks/${raw.application_id}/${raw.token}/messages/@original`, {
      body: {
        content: out.content.slice(0, 2000),
        components: out.components ?? [],
        allowed_mentions: { parse: [] },
      },
    });
  } catch (err) {
    log.warn(`community modal reply failed: ${String(err)}`);
  }
}

export class CommunityModal extends Modal {
  title = "Community";
  customId = `${COMMUNITY_MODAL_KEY}:seed=1`;
  components = [];

  constructor(private accountId: string) {
    super();
  }

  async run(interaction: ModalInteraction, _data: ComponentData): Promise<void> {
    await dispatchModalSubmit(
      directInteractionRest(),
      interaction.rawData as unknown as RawInteraction,
      this.accountId,
    );
  }
}

export class CommunityButton extends Button {
  label = "community";
  customId = `${COMMUNITY_BUTTON_KEY}:seed=1`;
  style = ButtonStyle.Primary;

  constructor(private accountId: string) {
    super();
  }

  async run(interaction: ButtonInteraction, _data: ComponentData): Promise<void> {
    await dispatchComponent(
      directInteractionRest(),
      interaction.rawData as unknown as RawInteraction,
      this.accountId,
      [],
    );
  }
}

export class CommunitySelect extends StringSelectMenu {
  customId = `${COMMUNITY_SELECT_KEY}:seed=1`;
  options = [{ label: "community", value: "community" }];

  constructor(private accountId: string) {
    super();
  }

  async run(interaction: StringSelectMenuInteraction, _data: ComponentData): Promise<void> {
    await dispatchComponent(
      directInteractionRest(),
      interaction.rawData as unknown as RawInteraction,
      this.accountId,
      [...(interaction.values ?? [])],
    );
  }
}

export function createCommunityComponents(accountId: string) {
  return [new CommunityButton(accountId), new CommunitySelect(accountId)];
}

export function createCommunityModals(accountId: string) {
  return [new CommunityModal(accountId)];
}
