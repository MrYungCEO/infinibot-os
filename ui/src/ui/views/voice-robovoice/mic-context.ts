/**
 * The call microphone's AudioContext, made inside the user's tap.
 *
 * WebKitGTK (the Linux desktop orb) and Safari start an AudioContext created
 * outside a gesture in "suspended" and may never start it, so the voice
 * detector gets no audio frames and the call sits on "Listening" forever.
 * `primeMicContext()` runs synchronously in the Voice tap (before any await);
 * the next mic open takes that context, and `ensureRunning()` resumes it
 * (and again whenever the engine suspends it).
 *
 * Tiny on purpose: the orb imports it statically so the tap stays synchronous.
 */

let primed: AudioContext | null = null;
/** Every open mic context, so a later tap can start one the engine left suspended. */
const live = new Set<AudioContext>();

function makeContext(): AudioContext | null {
  try {
    const Ctor = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext ??
      (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    return Ctor ? new Ctor() : null;
  } catch {
    return null;
  }
}

/** Call synchronously in the tap that starts a call. */
export function primeMicContext(): void {
  if (primed && primed.state !== "closed") {
    void primed.resume().catch(() => undefined);
    return;
  }
  primed = makeContext();
  void primed?.resume().catch(() => undefined);
}

/** The primed context (once), else a fresh one. */
export function takeMicContext(): AudioContext | null {
  const c = (primed && primed.state !== "closed" ? primed : null) ?? makeContext();
  primed = null;
  if (c) {
    live.add(c);
    c.addEventListener("statechange", () => {
      if (c.state === "closed") live.delete(c);
    });
  }
  return c;
}

/**
 * Call synchronously in any tap / key press: resumes mic contexts the engine
 * left suspended. Returns how many were not running.
 */
export function resumeMicContexts(): number {
  let stuck = 0;
  for (const c of live) {
    if (c.state === "closed") {
      live.delete(c);
      continue;
    }
    if (c.state !== "running") {
      stuck++;
      void c.resume().catch(() => undefined);
    }
  }
  return stuck;
}

/** Resume `ctx` (bounded wait); true when it is running. */
export async function ensureRunning(ctx: Pick<AudioContext, "state" | "resume">, timeoutMs = 2_500): Promise<boolean> {
  if (ctx.state === "running") return true;
  if (ctx.state === "closed") return false;
  await Promise.race([ctx.resume().catch(() => undefined), new Promise<void>((r) => setTimeout(r, timeoutMs))]);
  // Re-read: resume() changed it (TS narrowed the earlier check).
  return (ctx.state as string) === "running";
}

/** Reject with `message` if `p` has not settled within `ms`. */
export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<never>((_, reject) => {
      t = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}
