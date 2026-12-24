/**
 * Discord community event fan-out.
 *
 * The Discord monitor (src/discord/monitor/*) publishes a small, typed set of
 * guild events here — member joins/leaves, guild messages and presses of
 * `cm:` buttons / `cmsel:` select menus — so a plugin (community-manager)
 * can run deterministic onboarding and moderation without opening a second
 * Discord connection.
 *
 * Plugins run in their own jiti module instances, so the listener set lives on
 * `globalThis` under a registered symbol: core's instance and every plugin
 * instance see the same subscribers.
 *
 * Nothing here ever carries a bot token.
 */

export type DiscordCommunityUser = {
  id: string;
  username: string;
  globalName?: string | null;
  avatar?: string | null;
  bot?: boolean;
};

export type DiscordCommunityEvent =
  | {
      kind: "member_add";
      accountId: string;
      guildId: string;
      user: DiscordCommunityUser;
      joinedAt: string | null;
    }
  | { kind: "member_remove"; accountId: string; guildId: string; userId: string }
  | {
      kind: "message";
      accountId: string;
      guildId: string;
      channelId: string;
      messageId: string;
      author: DiscordCommunityUser;
      content: string;
      /** Role ids of the author in this guild (from the gateway payload; absent when unknown). */
      memberRoleIds?: string[];
    }
  | {
      kind: "component";
      accountId: string;
      guildId: string | null;
      channelId: string | null;
      user: DiscordCommunityUser;
      /** Full custom id, e.g. `cm:a=verify` or `cmsel:q=intent`. */
      customId: string;
      /** Selected option values (select menus only). */
      values: string[];
      /** Role ids of the presser in this guild (absent in DMs / when unknown). */
      memberRoleIds?: string[];
    }
  | {
      /** A `cmm:` modal (form) was submitted. Text values keyed by input custom id. */
      kind: "modal_submit";
      accountId: string;
      guildId: string | null;
      channelId: string | null;
      user: DiscordCommunityUser;
      /** Full modal custom id, e.g. `cmm:a=sp`. */
      customId: string;
      fields: Record<string, string>;
      memberRoleIds?: string[];
    };

/** What a component subscriber wants sent back to the member (ephemeral by default). */
export type DiscordCommunityComponentReply = {
  content: string;
  ephemeral?: boolean;
  /** Raw Discord message components (action rows). */
  components?: unknown[];
  /**
   * Open a form instead of replying (button presses only). Raw Discord modal
   * JSON: `{ custom_id: "cmm:…", title, components }`. `content` is ignored.
   */
  modal?: { custom_id: string; title: string; components: unknown[] };
};

export type DiscordCommunityListener = (
  event: DiscordCommunityEvent,
) =>
  | void
  | DiscordCommunityComponentReply
  | null
  | Promise<void | DiscordCommunityComponentReply | null>;

/** Custom-id keys reserved for community components (Carbon key before ":"). */
export const COMMUNITY_BUTTON_KEY = "cm";
export const COMMUNITY_SELECT_KEY = "cmsel";
export const COMMUNITY_MODAL_KEY = "cmm";

const LISTENERS = Symbol.for("infinibot.discord.community.listeners");

function listeners(): Set<DiscordCommunityListener> {
  const g = globalThis as unknown as Record<symbol, Set<DiscordCommunityListener> | undefined>;
  let set = g[LISTENERS];
  if (!set) {
    set = new Set();
    g[LISTENERS] = set;
  }
  return set;
}

const INSTANT_MODALS = Symbol.for("infinibot.discord.community.instantModals");

type InstantModal = NonNullable<DiscordCommunityComponentReply["modal"]>;

function instantModals(): Map<string, InstantModal> {
  const g = globalThis as unknown as Record<symbol, Map<string, InstantModal> | undefined>;
  let map = g[INSTANT_MODALS];
  if (!map) {
    map = new Map();
    g[INSTANT_MODALS] = map;
  }
  return map;
}

/**
 * Register a form that opens the moment its button (exact custom id, e.g.
 * `cm:a=sp`) is pressed: static modal JSON, no subscriber, no lookup, no
 * config read. Discord gives a button 3 s to answer and a Modal response
 * cannot be deferred, so every check must happen on submit instead. The
 * component event is still published to subscribers afterwards (their reply
 * is ignored). Returns an unregister function.
 */
export function registerDiscordCommunityInstantModal(
  buttonCustomId: string,
  modal: InstantModal,
): () => void {
  const map = instantModals();
  map.set(buttonCustomId, modal);
  return () => {
    if (map.get(buttonCustomId) === modal) map.delete(buttonCustomId);
  };
}

/** The instant form registered for this button custom id, if any (sync). */
export function instantDiscordCommunityModal(buttonCustomId: string): InstantModal | null {
  return instantModals().get(buttonCustomId) ?? null;
}

export function onDiscordCommunityEvent(listener: DiscordCommunityListener): () => void {
  const set = listeners();
  set.add(listener);
  return () => set.delete(listener);
}

export function hasDiscordCommunityListeners(): boolean {
  return listeners().size > 0;
}

/**
 * Publish an event. Resolves to the first component reply a subscriber
 * returned (component events only); listener errors are reported through
 * `onError` and never thrown into the Discord monitor.
 *
 * `onReply` (component presses): all listeners start at once and `onReply`
 * fires with the first reply to arrive (or null once all are done without
 * one), so a slow subscriber never delays a fast one's answer (a form must
 * open inside Discord's 3 s window). The returned promise still waits for
 * every listener.
 */
export async function emitDiscordCommunityEvent(
  event: DiscordCommunityEvent,
  onError?: (err: unknown) => void,
  onReply?: (reply: DiscordCommunityComponentReply | null) => void,
): Promise<DiscordCommunityComponentReply | null> {
  const isReply = (out: unknown): out is DiscordCommunityComponentReply =>
    !!out && typeof out === "object" && typeof (out as { content?: unknown }).content === "string";
  if (!onReply) {
    let reply: DiscordCommunityComponentReply | null = null;
    for (const listener of [...listeners()]) {
      try {
        const out = await listener(event);
        if (!reply && isReply(out)) reply = out;
      } catch (err) {
        onError?.(err);
      }
    }
    return reply;
  }
  let reply: DiscordCommunityComponentReply | null = null;
  await Promise.all(
    [...listeners()].map(async (listener) => {
      try {
        const out = await listener(event);
        if (!reply && isReply(out)) {
          reply = out;
          onReply(out);
        }
      } catch (err) {
        onError?.(err);
      }
    }),
  );
  if (!reply) onReply(null);
  return reply;
}

/** Discord snowflake → creation time (ms). */
export function snowflakeToMs(id: string): number | null {
  try {
    return Number(BigInt(id) >> 22n) + 1420070400000;
  } catch {
    return null;
  }
}
