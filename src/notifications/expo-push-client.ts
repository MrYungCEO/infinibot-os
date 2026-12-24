import { createSubsystemLogger } from "../logging/subsystem.js";

const log = createSubsystemLogger("expo-push");

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const BATCH_SIZE = 100;

export interface ExpoMessage {
  to: string;
  /** Omit title + body for a data-only (background) message. */
  title?: string;
  body?: string;
  data?: Record<string, unknown>;
  priority?: "default" | "high" | "normal";
  sound?: "default" | null;
  channelId?: string;
  badge?: number;
  /** Notification category registered by the app (action buttons). */
  categoryId?: string;
  /** Unix seconds after which Expo/APNs/FCM drop an undelivered message. */
  expiration?: number;
  /** iOS: wake the app in the background (data-only messages). */
  _contentAvailable?: boolean;
}

interface ExpoTicket {
  status: "ok" | "error";
  id?: string;
  message?: string;
  details?: { error?: string };
}

export interface ExpoSendOptions {
  /** Attempts per batch (first try included). Default 3. */
  attempts?: number;
  /** Backoff before retry n (ms) = baseDelayMs * 4^(n-1). Default 500. */
  baseDelayMs?: number;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface ExpoSendResult {
  invalidTokens: string[];
  /** Messages accepted by Expo (ticket status ok). */
  sent: number;
  /** Messages that still failed after every retry. */
  failed: number;
  /** Retry rounds that were needed (0 = all first-try). */
  retries: number;
}

/** Ticket errors worth retrying (transient on Expo / provider side). */
const RETRYABLE_TICKET_ERRORS = new Set(["MessageRateExceeded", "ExpoError", "ProviderError"]);

function retryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    (t as { unref?: () => void }).unref?.();
  });

/**
 * Send push messages via the Expo Push API.
 * Batches into chunks of up to 100 per request (Expo limit). Network errors,
 * HTTP 429/5xx and transient ticket errors are retried with exponential
 * backoff; only the messages that failed are re-sent.
 * Returns tokens Expo flagged as DeviceNotRegistered so the caller can mark them invalid.
 */
export async function sendExpoPushMessages(
  messages: ExpoMessage[],
  opts: ExpoSendOptions = {},
): Promise<ExpoSendResult> {
  const result: ExpoSendResult = { invalidTokens: [], sent: 0, failed: 0, retries: 0 };
  if (messages.length === 0) return result;
  const attempts = Math.max(1, opts.attempts ?? 3);
  const baseDelay = Math.max(0, opts.baseDelayMs ?? 500);
  const doFetch = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;

  for (let i = 0; i < messages.length; i += BATCH_SIZE) {
    let pending = messages.slice(i, i + BATCH_SIZE);
    for (let attempt = 1; attempt <= attempts && pending.length > 0; attempt++) {
      if (attempt > 1) {
        result.retries++;
        await sleep(baseDelay * 4 ** (attempt - 2));
      }
      const retry: ExpoMessage[] = [];
      try {
        const res = await doFetch(EXPO_PUSH_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "Accept-Encoding": "gzip, deflate",
          },
          body: JSON.stringify(pending),
        });
        if (!res.ok) {
          log.warn("expo push HTTP error", { status: res.status, batchStart: i, attempt });
          if (retryableStatus(res.status)) retry.push(...pending);
          else result.failed += pending.length;
          pending = retry;
          continue;
        }
        const json = (await res.json()) as { data?: ExpoTicket[] };
        const tickets: ExpoTicket[] = json?.data ?? [];
        pending.forEach((msg, idx) => {
          const ticket = tickets[idx];
          if (!ticket || ticket.status === "ok") {
            result.sent++;
            return;
          }
          const code = ticket.details?.error;
          log.warn("expo push ticket error", {
            message: ticket.message,
            error: code,
            tokenSuffix: msg.to.slice(-10),
            attempt,
          });
          if (code === "DeviceNotRegistered") result.invalidTokens.push(msg.to);
          else if (code && RETRYABLE_TICKET_ERRORS.has(code)) retry.push(msg);
          else result.failed++;
        });
      } catch (err) {
        log.warn("expo push send failed", { error: String(err), batchStart: i, attempt });
        retry.push(...pending);
      }
      pending = retry;
    }
    if (pending.length > 0) {
      result.failed += pending.length;
      log.warn("expo push gave up after retries", { count: pending.length, attempts });
    }
  }

  return result;
}
