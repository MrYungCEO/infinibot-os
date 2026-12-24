/**
 * Speech chunker: turns the reply's streamed text deltas into the pieces a
 * voice call should synthesize.
 *
 * The voice turn streams word by word. Synthesizing every word on its own
 * (what the call used to do) gives choppy speech: each clip has its own
 * prosody, its own leading/trailing silence and its own decode/start gap, and
 * 5-10 tiny requests queue up behind the single GPU voice model.
 *
 *   - the FIRST piece is short (an opening clause: "Sure, let me check.") so
 *     the first audio is fast;
 *   - later pieces are whole sentences (short ones merged), so each clip
 *     sounds natural and the next one is synthesized while this one plays;
 *   - a run-on sentence is cut at a clause, or at a word once it is very long;
 *   - `flush()` releases whatever is pending (end of reply, or the model went
 *     quiet mid-sentence, e.g. before a tool call).
 *
 * Pure and synchronous, so the unit tests and the call benchmark drive the
 * exact logic the browser runs.
 */

export type ChunkerOptions = {
  /** First piece: release at a clause break (, ; : —) once at least this long. */
  firstSoftMin?: number;
  /** First piece: release at a sentence end once at least this long (shorter merges with the next). */
  firstHardMin?: number;
  /** First piece: cut at a word boundary past this length. */
  firstMax?: number;
  /**
   * Second piece: mid-sized. It is synthesized while the (short) first piece
   * plays, so it must not be much longer than that one, or it arrives late (an
   * underrun). Pieces grow from there: short → medium → whole sentences.
   */
  secondHardMin?: number;
  secondSoftMin?: number;
  secondMax?: number;
  /** Later pieces: release at a sentence end once at least this long. */
  hardMin?: number;
  /** Later pieces: release at a clause break once at least this long. */
  softMin?: number;
  /** Later pieces: cut at a word boundary past this length. */
  max?: number;
};

export const DEFAULT_CHUNKER: Required<ChunkerOptions> = {
  firstSoftMin: 28,
  firstHardMin: 6,
  firstMax: 90,
  secondHardMin: 20,
  secondSoftMin: 36,
  secondMax: 110,
  hardMin: 40,
  softMin: 110,
  max: 220,
};

/** Sentence end: . ! ? … (optionally closing quotes/brackets) followed by whitespace — never "3.14". */
const HARD_RE = /[.!?…]+["')\]]*(?=\s)/g;
/** Same, also at the very end of a text that is known to be complete. */
const HARD_FINAL_RE = /[.!?…]+["')\]]*(?=\s|$)/g;
/** Clause break followed by whitespace — never "1,000". */
const SOFT_RE = /[,;:—–]+(?=\s)/g;

export class SpeechChunker {
  private buf = "";
  private emitted = 0;
  private readonly o: Required<ChunkerOptions>;

  constructor(opts: ChunkerOptions = {}) {
    this.o = { ...DEFAULT_CHUNKER, ...opts };
  }

  /** Pieces emitted so far this reply. */
  get count(): number {
    return this.emitted;
  }

  /** Text received but not yet released. */
  get pending(): string {
    return this.buf;
  }

  /**
   * Feed one streamed delta; returns the pieces ready to synthesize now (often
   * none). `complete` = the text is whole (not streamed), so a sentence end at
   * the very end counts.
   */
  push(delta: string, complete = false): string[] {
    if (!delta) return [];
    this.buf += delta;
    const out: string[] = [];
    for (;;) {
      const cut = this.findCut(complete);
      if (cut <= 0) break;
      const piece = this.buf.slice(0, cut).trim();
      this.buf = this.buf.slice(cut).replace(/^\s+/, "");
      if (piece) {
        out.push(piece);
        this.emitted++;
      }
    }
    return out;
  }

  /** Release everything pending (end of reply / the stream went quiet). */
  flush(): string[] {
    const piece = this.buf.trim();
    this.buf = "";
    if (!piece) return [];
    this.emitted++;
    return [piece];
  }

  /** Reset for a new reply. */
  reset(): void {
    this.buf = "";
    this.emitted = 0;
  }

  /** Index just past the end of the next releasable piece, or -1. */
  private findCut(complete = false): number {
    const first = this.emitted === 0;
    const second = this.emitted === 1;
    const hardMin = first ? this.o.firstHardMin : second ? this.o.secondHardMin : this.o.hardMin;
    const softMin = first ? this.o.firstSoftMin : second ? this.o.secondSoftMin : this.o.softMin;
    const max = first ? this.o.firstMax : second ? this.o.secondMax : this.o.max;
    const eager = first || second;
    const b = this.buf;

    // A sentence end at or past the minimum length (the earliest one wins).
    const hard = complete ? HARD_FINAL_RE : HARD_RE;
    hard.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = hard.exec(b))) {
      const end = m.index + m[0].length;
      if (end >= hardMin) return end;
    }
    // A clause break once the piece is long enough to sound whole on its own.
    // Take the LAST qualifying break below `max` so a clause isn't split twice.
    SOFT_RE.lastIndex = 0;
    let soft = -1;
    while ((m = SOFT_RE.exec(b))) {
      const end = m.index + m[0].length;
      if (end > max) break;
      if (end >= softMin) soft = end;
    }
    if (soft > 0 && (eager || b.length >= softMin + 20)) return soft;
    // A run-on: cut at the last word boundary before `max`.
    if (b.length > max) {
      const space = b.lastIndexOf(" ", max);
      return space > hardMin ? space : max;
    }
    return -1;
  }
}

/** Convenience for whole texts: every piece the chunker would emit, in order. */
export function chunkAll(text: string, opts?: ChunkerOptions): string[] {
  const c = new SpeechChunker(opts);
  return [...c.push(text, true), ...c.flush()];
}
