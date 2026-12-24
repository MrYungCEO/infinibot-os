/**
 * Streaming speech-to-text: partial transcripts → a STABLE prefix.
 *
 * While the caller is still talking, the client re-transcribes the audio so
 * far every few hundred milliseconds. Each pass is a hypothesis; its last
 * words are often wrong (cut mid-word, re-decoded once more audio arrives).
 * The stable prefix is what two consecutive hypotheses agree on
 * ("LocalAgreement-2", as in whisper_streaming), minus the last word of the
 * newest one. Only the stable prefix is injected into the model ahead of the
 * final transcript, so speculative work is rarely invalidated.
 *
 * A later hypothesis can still contradict a word that was already stable
 * (Whisper changes its mind with more context): that is a CORRECTION — every
 * piece of speculative work derived from the old prefix must be cancelled
 * (voice-speculation.ts) and the stable prefix shrinks to what still agrees.
 *
 * Pure: shared by the gateway and the browser call (ui/ imports it).
 */

/** Spoken fillers that never change what was asked ("um, open the board" = "open the board"). */
const FILLERS = new Set(["um", "uh", "uhm", "erm", "er", "hmm", "mm", "ah"]);

/** Comparable form of one word: lower case, letters and digits only. */
export function normalizeWord(word: string): string {
  return word
    .toLowerCase()
    .replace(/[^\p{L}\p{N}']+/gu, "")
    .replace(/^'+|'+$/g, "");
}

/** The words of a text that carry content (original spelling), punctuation-only tokens dropped. */
export function utteranceWords(text: string): string[] {
  return text.split(/\s+/).filter((w) => w && normalizeWord(w));
}

function normWords(text: string, dropFillers = false): string[] {
  const out = utteranceWords(text).map(normalizeWord);
  return dropFillers ? out.filter((w) => !FILLERS.has(w)) : out;
}

function commonPrefixLen(a: readonly string[], b: readonly string[]): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

/** `prefix` is the start of `text`, word by word (case / punctuation / fillers ignored). Empty prefix → true. */
export function isWordPrefix(prefix: string, text: string): boolean {
  const p = normWords(prefix, true);
  const t = normWords(text, true);
  return p.length <= t.length && commonPrefixLen(p, t) === p.length;
}

/** Same words in the same order (case / punctuation / fillers ignored). */
export function sameUtterance(a: string, b: string): boolean {
  const x = normWords(a, true);
  const y = normWords(b, true);
  return x.length === y.length && commonPrefixLen(x, y) === x.length;
}

/** Number of content words in a text. */
export function wordCount(text: string): number {
  return normWords(text, true).length;
}

export type PartialUpdate = {
  /** 1, 2, 3… per utterance. */
  seq: number;
  /** The newest hypothesis, as transcribed. */
  text: string;
  /** Words two hypotheses agreed on: safe to act on. */
  stable: string;
  /** The rest of the newest hypothesis: shown dimmed, never acted on. */
  unstable: string;
  /** The stable prefix gained words with this hypothesis. */
  grew: boolean;
  /** This hypothesis contradicted already-stable words: work derived from them must stop. */
  corrected: boolean;
};

/**
 * LocalAgreement-2 over successive hypotheses of ONE utterance.
 * `reset()` between utterances.
 */
export class PartialStabilizer {
  private prev: string[] = [];
  private committed: string[] = [];
  private seq = 0;

  push(hypothesis: string): PartialUpdate {
    const words = utteranceWords(hypothesis);
    const norm = words.map(normalizeWord);
    const committedNorm = this.committed.map(normalizeWord);
    // Does the new hypothesis still start with what was stable?
    const keep = commonPrefixLen(committedNorm, norm);
    const corrected = keep < this.committed.length;
    if (corrected) this.committed = words.slice(0, keep);
    // Agreement of the last two hypotheses; the newest word stays tentative
    // (it may be a word cut in half by the end of the audio so far).
    const agreed = Math.min(
      commonPrefixLen(this.prev.map(normalizeWord), norm),
      Math.max(0, words.length - 1),
    );
    let grew = false;
    if (agreed > this.committed.length) {
      this.committed = words.slice(0, agreed);
      grew = true;
    }
    this.prev = words;
    this.seq++;
    return {
      seq: this.seq,
      text: words.join(" "),
      stable: this.committed.join(" "),
      unstable: words.slice(this.committed.length).join(" "),
      grew,
      corrected,
    };
  }

  /** What is stable right now. */
  get stable(): string {
    return this.committed.join(" ");
  }

  /** The newest full hypothesis. */
  get latest(): string {
    return this.prev.join(" ");
  }

  reset(): void {
    this.prev = [];
    this.committed = [];
    this.seq = 0;
  }
}
