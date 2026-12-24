/**
 * Lenient silence trimmer + silence-boundary chunk planner for speech-to-text.
 *
 * Whisper loops ("the same sentence 45 times") and hallucinates ("Thank you for
 * watching!") on long stretches of silence / room noise. This cuts the leading
 * and trailing silence and shortens long pauses BEFORE the audio reaches any
 * Whisper engine. It is deliberately lenient and can NEVER empty a clip: when it
 * is unsure (no contrast between speech and floor, or it would keep almost
 * nothing) it hands back the original samples untouched. That keeps the old
 * "VAD filter removed the whole clip → empty transcription" bug fixed.
 *
 * Pure (no DOM / Node APIs): shared by the gateway, the native engine and the
 * browser Whisper worker.
 */

export type TrimStats = {
  inSec: number;
  outSec: number;
  /** Seconds of frames above the speech threshold (0 = nothing sounded like speech). */
  speechSec: number;
  floorDb: number;
  peakDb: number;
  thresholdDb: number;
  cutLeadSec: number;
  cutTailSec: number;
  /** Internal pauses that were shortened. */
  collapsedGaps: number;
  /** Why the original was kept as-is, when it was. */
  kept?: "short" | "near-silent" | "no-contrast" | "too-little-speech" | "no-gain";
};

export type TrimResult = {
  samples: Float32Array;
  changed: boolean;
  /** True when the clip is (close to) silence — lets the text guard drop "Thank you." etc. */
  nearSilent: boolean;
  stats: TrimStats;
};

export type TrimOptions = {
  frameMs?: number;
  /** Audio kept around every speech region. */
  padMs?: number;
  /** Pauses longer than this get shortened … */
  maxGapMs?: number;
  /** … down to this. */
  keepGapMs?: number;
  /** Below this the clip is too short to bother. */
  minClipMs?: number;
};

const DEFAULTS: Required<TrimOptions> = {
  frameMs: 20,
  padMs: 350,
  maxGapMs: 1500,
  keepGapMs: 600,
  minClipMs: 1200,
};

/** Per-frame RMS level in dBFS. */
export function frameLevelsDb(samples: Float32Array, rate: number, frameMs = 20): Float32Array {
  const len = Math.max(1, Math.round((rate * frameMs) / 1000));
  const n = Math.ceil(samples.length / len);
  const out = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let sum = 0;
    const s = f * len;
    const e = Math.min(samples.length, s + len);
    for (let i = s; i < e; i++) sum += samples[i]! * samples[i]!;
    const rms = Math.sqrt(sum / Math.max(1, e - s));
    out[f] = 20 * Math.log10(rms + 1e-9);
  }
  return out;
}

function percentile(values: Float32Array, p: number): number {
  const sorted = Array.from(values).sort((a, b) => a - b);
  if (!sorted.length) return -180;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))]!;
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** Trim leading/trailing silence and shorten long pauses. Never returns an empty clip. */
export function trimSilence(
  samples: Float32Array,
  rate: number,
  options: TrimOptions = {},
): TrimResult {
  const o = { ...DEFAULTS, ...options };
  const inSec = samples.length / rate;
  const base: TrimStats = {
    inSec: round(inSec),
    outSec: round(inSec),
    speechSec: round(inSec),
    floorDb: 0,
    peakDb: 0,
    thresholdDb: 0,
    cutLeadSec: 0,
    cutTailSec: 0,
    collapsedGaps: 0,
  };
  const keep = (
    kept: TrimStats["kept"],
    nearSilent = false,
    extra: Partial<TrimStats> = {},
  ): TrimResult => ({
    samples,
    changed: false,
    nearSilent,
    stats: { ...base, ...extra, kept },
  });
  if (samples.length === 0) return keep("short", true, { speechSec: 0 });

  const db = frameLevelsDb(samples, rate, o.frameMs);
  const floorDb = percentile(db, 0.1);
  // Loudest sustained level: max over frames of the min of 3 neighbours (one click can't set it),
  // so a short phrase in a long noisy recording still counts as the peak.
  let peakDb = -180;
  for (let i = 0; i < db.length; i++) {
    const v = Math.min(db[i]!, db[i - 1] ?? db[i]!, db[i + 1] ?? db[i]!);
    if (v > peakDb) peakDb = v;
  }
  const levels = { floorDb: round(floorDb, 1), peakDb: round(peakDb, 1) };
  // Digital silence or a whisper-quiet room: nothing here is speech.
  if (peakDb < -58) return keep("near-silent", true, { ...levels, speechSec: 0 });
  if (inSec * 1000 < o.minClipMs) return keep("short", false, levels);
  // Speech all the way through (or noise all the way through): no reliable floor — leave it.
  if (peakDb - floorDb < 10) return keep("no-contrast", false, levels);

  const thresholdDb = Math.min(floorDb + Math.max(8, 0.3 * (peakDb - floorDb)), peakDb - 8);
  const frameSec = o.frameMs / 1000;
  const voiced = Array.from(db, (v) => v > thresholdDb);
  // A single loud frame is a click, not speech: need ≥ 3 voiced frames within 5.
  const speech = voiced.map((v, i) => {
    if (!v) return false;
    let c = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(voiced.length - 1, i + 2); j++)
      if (voiced[j]) c++;
    return c >= 3;
  });
  const speechFrames = speech.filter(Boolean).length;
  const speechSec = speechFrames * frameSec;
  const stats = { ...levels, thresholdDb: round(thresholdDb, 1), speechSec: round(speechSec) };
  if (speechSec < 0.2) return keep("too-little-speech", true, stats);

  // Speech regions, padded on both sides, merged when they touch.
  const pad = Math.round(o.padMs / o.frameMs);
  const regions: Array<[number, number]> = [];
  for (let i = 0; i < speech.length; i++) {
    if (!speech[i]) continue;
    let j = i;
    while (j + 1 < speech.length && speech[j + 1]) j++;
    const s = Math.max(0, i - pad);
    const e = Math.min(speech.length, j + 1 + pad);
    const last = regions[regions.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else regions.push([s, e]);
    i = j;
  }

  const frameLen = Math.max(1, Math.round((rate * o.frameMs) / 1000));
  const maxGap = Math.round(o.maxGapMs / o.frameMs);
  const halfKeep = Math.max(1, Math.round(o.keepGapMs / o.frameMs / 2));
  // Build the kept frame spans: speech regions + a short slice of every long pause.
  const spans: Array<[number, number]> = [];
  let collapsedGaps = 0;
  for (let r = 0; r < regions.length; r++) {
    const [s, e] = regions[r]!;
    spans.push([s, e]);
    const next = regions[r + 1];
    if (!next) break;
    const gap = next[0] - e;
    if (gap > maxGap) {
      collapsedGaps++;
      spans.push([e, e + halfKeep], [next[0] - halfKeep, next[0]]);
    } else {
      spans.push([e, next[0]]);
    }
  }
  const keptFrames = spans.reduce((a, [s, e]) => a + (e - s), 0);
  const outLen = Math.min(samples.length, keptFrames * frameLen);
  if (outLen < rate * 0.3) return keep("too-little-speech", true, stats);
  if (samples.length - outLen < rate * 0.5) return keep("no-gain", false, stats);

  const out = new Float32Array(outLen);
  let w = 0;
  const fade = Math.min(Math.round(rate * 0.008), 200);
  for (const [fs, fe] of spans) {
    const s = fs * frameLen;
    const e = Math.min(samples.length, fe * frameLen);
    if (e <= s) continue;
    const startW = w;
    for (let i = s; i < e && w < outLen; i++) out[w++] = samples[i]!;
    // Short fades at every seam so the joins don't click.
    for (let k = 0; k < fade && startW + k < w; k++) out[startW + k]! *= k / fade;
    for (let k = 0; k < fade && w - 1 - k >= startW; k++) out[w - 1 - k]! *= k / fade;
  }
  const final = w === outLen ? out : out.subarray(0, w);
  return {
    samples: final,
    changed: true,
    nearSilent: false,
    stats: {
      ...base,
      ...stats,
      outSec: round(final.length / rate),
      cutLeadSec: round(regions[0]![0] * frameSec),
      cutTailSec: round(Math.max(0, inSec - regions[regions.length - 1]![1] * frameSec)),
      collapsedGaps,
    },
  };
}

/**
 * Split a long clip into ≤ maxSec windows, each cut at the quietest point of its
 * last few seconds, so every window is one clean Whisper decode (no 30 s
 * stride-merging, no context carried from one window into the next).
 */
export function planChunks(
  samples: Float32Array,
  rate: number,
  opts: { maxSec?: number; searchSec?: number; frameMs?: number } = {},
): Array<[number, number]> {
  const maxSec = opts.maxSec ?? 28;
  const searchSec = opts.searchSec ?? 10;
  const frameMs = opts.frameMs ?? 20;
  const total = samples.length;
  const maxLen = Math.floor(maxSec * rate);
  if (total <= maxLen) return [[0, total]];
  const db = frameLevelsDb(samples, rate, frameMs);
  const frameLen = Math.max(1, Math.round((rate * frameMs) / 1000));
  const win = Math.max(1, Math.round(200 / frameMs)); // 200 ms smoothing
  const out: Array<[number, number]> = [];
  let cur = 0;
  while (total - cur > maxLen) {
    const lo = Math.floor((cur + Math.max(rate, maxLen - searchSec * rate)) / frameLen);
    const hi = Math.floor((cur + maxLen) / frameLen) - win;
    let best = hi;
    let bestDb = Infinity;
    for (let f = lo; f <= hi; f++) {
      let s = 0;
      for (let k = 0; k < win; k++) s += db[f + k] ?? 0;
      if (s < bestDb) {
        bestDb = s;
        best = f;
      }
    }
    const cut = Math.min(
      cur + maxLen,
      Math.max(cur + rate, (best + Math.floor(win / 2)) * frameLen),
    );
    out.push([cur, cut]);
    cur = cut;
  }
  out.push([cur, total]);
  return out;
}
