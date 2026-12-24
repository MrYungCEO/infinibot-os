/**
 * Proximity-voice conversation engine (no DOM, no three.js — deps injected).
 *
 *   speech start  → lock focus on whoever is in focus NOW, barge in (stop the
 *                   playing reply, drop replies still waiting to be spoken)
 *   utterance end → queue for the locked agent (one note in flight per agent)
 *   pump          → transcribe → deliver (contact session / operator message)
 *                   → agent "thinking" → wait for the reply → speak it
 *                   spatially from the agent (or show text if TTS fails)
 */
import type { RoutableAgent, VoiceRoute } from "./routing";

export type AgentVoiceState = "idle" | "listening" | "transcribing" | "sending" | "thinking" | "speaking" | "error";

export interface Utterance {
  id: number;
  agentId: string;
  wav: Blob | null;
  /** Already-transcribed text (browser STT fallback). */
  text?: string;
  at: number;
}

export interface VoiceLogEntry {
  at: number;
  kind: "you" | "agent" | "info" | "error";
  agentId?: string;
  text: string;
}

/** A delivered note still waiting for its reply — persisted so a remount (gateway reconnect) can pick it up. */
export interface PendingReply {
  id: string;
  agentId: string;
  name: string;
  route: VoiceRoute;
  sent: string;
  exclude?: string[];
  at: number;
}

export interface ControllerDeps {
  /** Persist / forget pending replies (sessionStorage in the app). */
  persist?: { save(p: PendingReply): void; drop(id: string): void };
  agent(id: string): RoutableAgent | undefined;
  route(a: RoutableAgent): VoiceRoute;
  transcribe(wav: Blob): Promise<string>;
  deliver(route: VoiceRoute, text: string): Promise<{ ok: boolean; error?: string; sent?: string; exclude?: string[] }>;
  /** `exclude`: earlier identical notes in the session (their replies are not this note's answer). */
  waitReply(route: VoiceRoute, sent: string, signal: AbortSignal, exclude?: string[]): Promise<string>;
  /** Synthesize + play from the agent; resolves when playback ends / is stopped. Throws on TTS failure. */
  speak(agentId: string, text: string, signal: AbortSignal): Promise<"ended" | "stopped">;
  /** Stop whatever reply is playing now (barge-in). */
  stopSpeaking(): void;
  now?: () => number;
}

export class VoiceController {
  readonly states = new Map<string, AgentVoiceState>();
  readonly log: VoiceLogEntry[] = [];
  /** Last spoken / shown reply per agent (subtitles). */
  readonly subtitles = new Map<string, string>();
  private queues = new Map<string, Utterance[]>();
  private busy = new Set<string>();
  private seq = 0;
  /** Bumped on every barge-in: replies from older generations are not spoken. */
  private generation = 0;
  private speakAbort: AbortController | null = null;
  private waits = new Set<AbortController>();
  locked: string | null = null;
  listeners = new Set<() => void>();

  constructor(private readonly d: ControllerDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private changed(): void {
    for (const l of this.listeners) l();
  }

  private set(id: string, s: AgentVoiceState): void {
    this.states.set(id, s);
    this.changed();
  }

  private note(kind: VoiceLogEntry["kind"], text: string, agentId?: string): void {
    this.log.push({ at: this.now(), kind, text, agentId });
    if (this.log.length > 60) this.log.splice(0, this.log.length - 60);
    this.changed();
  }

  /** Speech began while `focusId` was in focus: lock it and barge in. */
  speechStart(focusId: string | null): string | null {
    this.bargeIn();
    this.locked = focusId;
    if (focusId && !this.busy.has(focusId)) this.set(focusId, "listening");
    this.changed();
    return focusId;
  }

  /** Stop the playing reply and skip replies not yet spoken. */
  bargeIn(): void {
    this.generation++;
    if (this.speakAbort) {
      this.speakAbort.abort();
      this.speakAbort = null;
    }
    this.d.stopSpeaking();
  }

  /** The VAD dropped the utterance (too short): release the lock. */
  speechDiscard(): void {
    const id = this.locked;
    this.locked = null;
    if (id && this.states.get(id) === "listening" && !this.busy.has(id)) this.set(id, "idle");
    this.changed();
  }

  /** An utterance ended: queue it for the locked agent. Returns false when nobody was in focus. */
  utterance(wav: Blob | null, text?: string): boolean {
    const agentId = this.locked;
    this.locked = null;
    if (!agentId) {
      this.note("info", "No agent in range — move closer to someone and speak again.");
      return false;
    }
    const u: Utterance = { id: ++this.seq, agentId, wav, text, at: this.now() };
    const q = this.queues.get(agentId) ?? [];
    q.push(u);
    this.queues.set(agentId, q);
    void this.pump(agentId);
    this.changed(); // the HUD shows "+N" queued right away
    return true;
  }

  queued(agentId: string): number {
    return this.queues.get(agentId)?.length ?? 0;
  }

  inFlight(agentId: string): boolean {
    return this.busy.has(agentId);
  }

  private async pump(agentId: string): Promise<void> {
    if (this.busy.has(agentId)) return;
    const q = this.queues.get(agentId);
    const u = q?.shift();
    if (!u) return;
    this.busy.add(agentId);
    try {
      await this.run(u);
    } finally {
      this.busy.delete(agentId);
      if (this.queued(agentId)) void this.pump(agentId);
      else if (this.states.get(agentId) !== "error" && this.locked !== agentId) this.set(agentId, "idle");
    }
  }

  private async run(u: Utterance): Promise<void> {
    const a = this.d.agent(u.agentId);
    if (!a) {
      this.note("error", "That agent left the office before the note was sent.", u.agentId);
      return;
    }
    let text = u.text?.trim() ?? "";
    if (!text && u.wav) {
      this.set(u.agentId, "transcribing");
      try {
        text = (await this.d.transcribe(u.wav)).trim();
      } catch (err) {
        this.set(u.agentId, "error");
        this.note("error", `Speech-to-text failed: ${err instanceof Error ? err.message : String(err)}`, u.agentId);
        return;
      }
    }
    if (!text) {
      this.set(u.agentId, "idle");
      this.note("info", "Didn't catch that — try again.", u.agentId);
      return;
    }
    this.note("you", text, u.agentId);
    const route = this.d.route(a);
    this.set(u.agentId, "sending");
    const res = await this.d.deliver(route, text);
    if (!res.ok || !res.sent) {
      this.set(u.agentId, "error");
      this.note("error", `Not delivered to ${a.name}: ${res.error ?? "unknown error"}`, u.agentId);
      return;
    }
    this.set(u.agentId, "thinking");
    if (route.kind === "run") {
      this.note("info", `Operator message delivered to ${a.name}'s run.`, u.agentId);
      this.set(u.agentId, "idle");
      return;
    }
    const pending: PendingReply = { id: `${u.id}-${u.at}`, agentId: u.agentId, name: a.name, route, sent: res.sent, exclude: res.exclude, at: this.now() };
    await this.answer(pending);
  }

  /** Resume waiting for a reply after the office was remounted (gateway reconnect / reload). */
  async resume(p: PendingReply): Promise<void> {
    if (this.busy.has(p.agentId)) return;
    this.busy.add(p.agentId);
    try {
      this.note("info", `Reconnected — still waiting for ${p.name}'s reply.`, p.agentId);
      await this.answer(p);
    } finally {
      this.busy.delete(p.agentId);
      if (this.queued(p.agentId)) void this.pump(p.agentId);
      else if (this.states.get(p.agentId) !== "error" && this.locked !== p.agentId) this.set(p.agentId, "idle");
    }
  }

  /** Wait for the reply to a delivered note, then speak it (or show it as text). */
  private async answer(p: PendingReply): Promise<void> {
    this.set(p.agentId, "thinking");
    this.d.persist?.save(p);
    const ac = new AbortController();
    this.waits.add(ac);
    let reply = "";
    try {
      reply = await this.d.waitReply(p.route, p.sent, ac.signal, p.exclude);
    } finally {
      this.waits.delete(ac);
    }
    // Torn down mid-wait (office unmounted): keep it persisted so the remount resumes it.
    if (ac.signal.aborted) return;
    this.d.persist?.drop(p.id);
    if (!reply) {
      this.set(p.agentId, "idle");
      this.note("info", `${p.name} hasn't replied yet — the note is in their chat.`, p.agentId);
      return;
    }
    this.subtitles.set(p.agentId, reply);
    this.note("agent", reply, p.agentId);
    const gen = this.generation;
    // A newer utterance started while we waited: show the reply, don't talk over the user.
    if (this.locked) {
      this.set(p.agentId, "idle");
      return;
    }
    const sp = new AbortController();
    this.speakAbort = sp;
    this.set(p.agentId, "speaking");
    try {
      const why = await this.d.speak(p.agentId, reply, sp.signal);
      if (why === "stopped" && gen !== this.generation) this.note("info", "Interrupted.", p.agentId);
    } catch (err) {
      this.note("error", `Couldn't speak the reply (${err instanceof Error ? err.message : String(err)}) — shown as text.`, p.agentId);
    } finally {
      if (this.speakAbort === sp) this.speakAbort = null;
      this.set(p.agentId, "idle");
    }
  }

  /** Voice turned off: stop speaking, forget queues (notes already sent stay sent). */
  shutdown(): void {
    this.bargeIn();
    for (const w of this.waits) w.abort();
    this.waits.clear();
    this.queues.clear();
    this.locked = null;
    for (const k of [...this.states.keys()]) this.states.set(k, "idle");
    this.changed();
  }
}
