/**
 * Text-to-speech providers for the TTS setup wizard (Setup › Voice, the Voice
 * page, the onboarding voice step). Pure data + small helpers; no network.
 *
 * Free tiers, model names and per-model cost were VERIFIED from each vendor's
 * official pages on 2026-11-07 (sources below, shown in the wizard). When a
 * vendor changes them, update this file and `verifiedAt` — never guess.
 */

export type TtsSetupProviderId =
  | "elevenlabs"
  | "openai"
  | "deepgram"
  | "cartesia"
  | "native"
  | "browser";

export interface TtsModelInfo {
  id: string;
  label: string;
  speed: "fastest" | "fast" | "standard";
  quality: "good" | "high" | "best";
  /** Plain cost hint shown next to the model. */
  cost: string;
  /** ElevenLabs credits per character (the free plan is 10,000 credits / month). */
  creditsPerChar?: number;
  maxChars?: number;
  languages?: string;
  note?: string;
  recommended?: boolean;
  deprecated?: string;
}

export interface TtsVoiceInfo {
  id: string;
  name: string;
  note?: string;
  previewUrl?: string;
}

export interface TtsProviderInfo {
  id: TtsSetupProviderId;
  label: string;
  tagline: string;
  /** Needs an API key (stored in the encrypted key store, never in voice.json). */
  needsKey: boolean;
  /** Where to get a key (deep link). */
  keyUrl?: string;
  signupUrl?: string;
  pricingUrl?: string;
  /** Free tier, when there is one. */
  free?: {
    badge: string;
    summary: string;
    details: string[];
    commercialUse: boolean;
    attribution?: string;
  };
  models: TtsModelInfo[];
  defaultModel?: string;
  defaultVoice?: string;
  /** Static voices (the live list is fetched with the key when the API has one). */
  voices: TtsVoiceInfo[];
  featured?: boolean;
  /** Where this works: browser-side, desktop only, everywhere. */
  availability: "everywhere" | "desktop" | "browser";
  sources: string[];
  verifiedAt: string;
  warning?: string;
}

const VERIFIED = "2026-11-07";

export const TTS_PROVIDERS: TtsProviderInfo[] = [
  {
    id: "elevenlabs",
    label: "ElevenLabs",
    tagline: "The most natural voices — thousands to choose from, 70+ languages",
    needsKey: true,
    keyUrl: "https://elevenlabs.io/app/settings/api-keys",
    signupUrl: "https://elevenlabs.io/app/sign-up",
    pricingUrl: "https://elevenlabs.io/pricing/api",
    featured: true,
    free: {
      badge: "Free tier",
      summary:
        "10,000 credits every month, free — about 10,000 characters (≈10 min of speech), or ~20,000 with Flash v2.5.",
      details: [
        "Free plan: 10k credits per month, no card needed.",
        "Text to speech costs 1 credit per character on v3 / Multilingual v2; Flash is discounted to 0.5 credit per character over the API.",
        "Unused free credits don't roll over (rollover is for paid plans only).",
        "Free plan has NO commercial license — you can't use the audio commercially.",
        'If you publish free-plan audio you must credit ElevenLabs ("elevenlabs.io" or "11.ai" in the title).',
        "Starter ($6/mo) adds a commercial license and 30k credits.",
      ],
      commercialUse: false,
      attribution: 'Credit "elevenlabs.io" when you publish free-plan audio',
    },
    models: [
      {
        id: "eleven_flash_v2_5",
        label: "Flash v2.5",
        speed: "fastest",
        quality: "good",
        cost: "$0.04 / 1K chars · 0.5 credit/char",
        creditsPerChar: 0.5,
        maxChars: 40000,
        languages: "32 languages",
        note: "~75 ms — best for live replies; doubles the free tier",
        recommended: true,
      },
      {
        id: "eleven_multilingual_v2",
        label: "Multilingual v2",
        speed: "standard",
        quality: "high",
        cost: "$0.08 / 1K chars · 1 credit/char",
        creditsPerChar: 1,
        maxChars: 10000,
        languages: "29 languages",
        note: "Lifelike, stable on long text",
      },
      {
        id: "eleven_v3",
        label: "Eleven v3",
        speed: "standard",
        quality: "best",
        cost: "$0.08 / 1K chars · 1 credit/char",
        creditsPerChar: 1,
        maxChars: 5000,
        languages: "70+ languages",
        note: "Most expressive on the speech API; audio tags",
      },
      {
        id: "eleven_flash_v2",
        label: "Flash v2 (English)",
        speed: "fastest",
        quality: "good",
        cost: "$0.04 / 1K chars · 0.5 credit/char",
        creditsPerChar: 0.5,
        languages: "English",
      },
    ],
    defaultModel: "eleven_flash_v2_5",
    defaultVoice: "onwK4e9ZLuTAKqWW03F9",
    voices: [
      { id: "onwK4e9ZLuTAKqWW03F9", name: "Daniel", note: "British · deep" },
      { id: "JBFqnCBsd6RMkjVDRZzb", name: "George", note: "British · warm" },
      { id: "21m00Tcm4TlvDq8ikWAM", name: "Rachel", note: "American · calm" },
      { id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah", note: "American · soft" },
    ],
    availability: "everywhere",
    sources: [
      "https://elevenlabs.io/pricing",
      "https://elevenlabs.io/pricing/api",
      "https://elevenlabs.io/docs/models",
      "https://help.elevenlabs.io/hc/en-us/articles/13313564601361-Can-I-publish-the-content-I-generate-on-the-platform",
    ],
    verifiedAt: VERIFIED,
    warning:
      "Eleven v4 and v4 Turbo are only on ElevenLabs' Text-to-Dialogue API, not the speech endpoint InfiniBot uses. Turbo v2.5 is deprecated in favour of Flash v2.5.",
  },
  {
    id: "openai",
    label: "OpenAI",
    tagline: "11 built-in voices, steerable tone",
    needsKey: true,
    keyUrl: "https://platform.openai.com/api-keys",
    signupUrl: "https://platform.openai.com/signup",
    pricingUrl: "https://openai.com/api/pricing",
    models: [
      {
        id: "gpt-4o-mini-tts",
        label: "GPT-4o mini TTS",
        speed: "fast",
        quality: "high",
        cost: "Pay as you go",
        recommended: true,
        deprecated: "Shuts down Jan 6, 2027",
      },
      {
        id: "tts-1",
        label: "TTS-1",
        speed: "fastest",
        quality: "good",
        cost: "Pay as you go",
        deprecated: "Shuts down Jan 6, 2027",
      },
      {
        id: "tts-1-hd",
        label: "TTS-1 HD",
        speed: "standard",
        quality: "high",
        cost: "Pay as you go",
        deprecated: "Shuts down Jan 6, 2027",
      },
    ],
    defaultModel: "gpt-4o-mini-tts",
    defaultVoice: "coral",
    voices: [
      "alloy",
      "ash",
      "ballad",
      "coral",
      "echo",
      "fable",
      "nova",
      "onyx",
      "sage",
      "shimmer",
      "verse",
    ].map((v) => ({
      id: v,
      name: v[0]!.toUpperCase() + v.slice(1),
    })),
    availability: "everywhere",
    sources: ["https://developers.openai.com/api/docs/guides/text-to-speech"],
    verifiedAt: VERIFIED,
    warning:
      "OpenAI is retiring these speech models on January 6, 2027 (its replacement is Realtime-only).",
  },
  {
    id: "deepgram",
    label: "Deepgram Aura-2",
    tagline: "Fast, clear voices built for agents",
    needsKey: true,
    keyUrl: "https://console.deepgram.com/signup",
    signupUrl: "https://console.deepgram.com/signup",
    pricingUrl: "https://deepgram.com/pricing",
    free: {
      badge: "Free credit",
      summary: "New accounts get free credit to try speech-to-text and voices.",
      details: ["One key covers Deepgram speech-to-text (Nova) and voices (Aura-2)."],
      commercialUse: true,
    },
    models: [
      {
        id: "aura-2",
        label: "Aura-2",
        speed: "fastest",
        quality: "high",
        cost: "Pay as you go",
        recommended: true,
        languages: "English, Spanish, Dutch, French, German, Italian, Japanese",
      },
    ],
    defaultModel: "aura-2",
    defaultVoice: "aura-2-thalia-en",
    voices: [
      { id: "aura-2-thalia-en", name: "Thalia", note: "American · clear" },
      { id: "aura-2-andromeda-en", name: "Andromeda", note: "American · casual" },
      { id: "aura-2-apollo-en", name: "Apollo", note: "American · confident" },
      { id: "aura-2-arcas-en", name: "Arcas", note: "American · smooth" },
      { id: "aura-2-helena-en", name: "Helena", note: "American · warm" },
      { id: "aura-2-orion-en", name: "Orion", note: "American · calm" },
    ],
    availability: "everywhere",
    sources: ["https://developers.deepgram.com/docs/tts-models"],
    verifiedAt: VERIFIED,
  },
  {
    id: "cartesia",
    label: "Cartesia Sonic",
    tagline: "Ultra-low-latency voices, 44 languages",
    needsKey: true,
    keyUrl: "https://play.cartesia.ai/keys",
    signupUrl: "https://play.cartesia.ai/sign-up",
    pricingUrl: "https://cartesia.ai/pricing",
    models: [
      {
        id: "sonic-3.6",
        label: "Sonic 3.6",
        speed: "fastest",
        quality: "high",
        cost: "Pay as you go",
        recommended: true,
        languages: "44 languages",
      },
    ],
    defaultModel: "sonic-3.6",
    defaultVoice: "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4",
    voices: [
      { id: "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4", name: "Skylar", note: "American" },
      { id: "47c38ca4-5f35-497b-b1a3-415245fb35e1", name: "Daniel", note: "American" },
      { id: "9626c31c-bec5-4cca-baa8-f8ba9e84c8bc", name: "Jacqueline", note: "American" },
      { id: "62ae83ad-4f6a-430b-af41-a9bede9286ca", name: "Gemma", note: "British" },
      { id: "ef191366-f52f-447a-a398-ed8c0f2943a1", name: "Archie", note: "British" },
    ],
    availability: "everywhere",
    sources: ["https://docs.cartesia.ai/build-with-cartesia/tts-models/latest"],
    verifiedAt: VERIFIED,
  },
  {
    id: "native",
    label: "Kokoro (this computer)",
    tagline: "Free voices that run on your own computer",
    needsKey: false,
    free: {
      badge: "Free",
      summary: "Runs on your computer — no account, no limits.",
      details: [],
      commercialUse: true,
    },
    models: [
      {
        id: "kokoro",
        label: "Kokoro 82M",
        speed: "fast",
        quality: "good",
        cost: "Free · on your computer",
        recommended: true,
      },
    ],
    defaultModel: "kokoro",
    defaultVoice: "af_heart",
    voices: [
      { id: "af_heart", name: "Heart", note: "American · warm" },
      { id: "af_bella", name: "Bella", note: "American" },
      { id: "am_michael", name: "Michael", note: "American" },
      { id: "bf_emma", name: "Emma", note: "British" },
      { id: "bm_george", name: "George", note: "British" },
    ],
    availability: "desktop",
    sources: [],
    verifiedAt: VERIFIED,
  },
  {
    id: "browser",
    label: "Browser voice",
    tagline: "Your device's built-in voices — instant, nothing to set up",
    needsKey: false,
    free: {
      badge: "Free",
      summary: "Uses the voices built into your phone or computer.",
      details: ["Quality depends on the device."],
      commercialUse: true,
    },
    models: [],
    voices: [],
    availability: "browser",
    sources: [],
    verifiedAt: VERIFIED,
  },
];

export function ttsProviderInfo(id: string): TtsProviderInfo | undefined {
  return TTS_PROVIDERS.find((p) => p.id === id);
}

/** Providers this install can offer: Kokoro only where local voice runs (desktop). */
export function ttsProvidersFor(opts: { localSupported: boolean }): TtsProviderInfo[] {
  return TTS_PROVIDERS.filter((p) => p.availability !== "desktop" || opts.localSupported);
}

/** How many characters a credit balance buys on a model ("≈ 18,400 characters left"). */
export function charsForCredits(credits: number, model: TtsModelInfo | undefined): number {
  const per = model?.creditsPerChar ?? 1;
  return Math.max(0, Math.floor(credits / per));
}

export type TtsErrorKind = "bad-key" | "quota" | "rate-limit" | "voice" | "network" | "other";

export interface TtsErrorInfo {
  kind: TtsErrorKind;
  message: string;
  upgradeUrl?: string;
}

/**
 * Turn a provider error (status + body) into a clear message. Never echoes the
 * body verbatim (a provider may reflect the key back).
 */
export function classifyTtsError(provider: string, status: number, body: string): TtsErrorInfo {
  const info = ttsProviderInfo(provider);
  const name = info?.label ?? provider;
  const b = body.toLowerCase();
  if (
    status === 401 ||
    status === 403 ||
    /invalid[_ ]api[_ ]key|unauthori[sz]ed|invalid_api_key/.test(b)
  ) {
    if (/quota|credits|limit/.test(b) && provider === "elevenlabs")
      return {
        kind: "quota",
        message: `${name}: you've used this month's credits.`,
        upgradeUrl: info?.pricingUrl,
      };
    return {
      kind: "bad-key",
      message: `${name} didn't accept that key. Copy the whole key again from your ${name} account.`,
    };
  }
  if (
    /quota_exceeded|insufficient_quota|exceeds your quota|credits? (?:remaining|left)|character_limit|quota/.test(
      b,
    )
  )
    return {
      kind: "quota",
      message: `${name}: your quota is used up for now.`,
      upgradeUrl: info?.pricingUrl,
    };
  if (status === 429)
    return {
      kind: "rate-limit",
      message: `${name} is rate-limiting requests — try again in a few seconds.`,
    };
  if (status === 404 || /voice_not_found|voice not found/.test(b))
    return { kind: "voice", message: `${name} couldn't find that voice — pick another one.` };
  if (status === 0 || status >= 500)
    return {
      kind: "network",
      message: `${name} isn't answering right now (${status || "network"}). Try again shortly.`,
    };
  return { kind: "other", message: `${name} returned an error (${status}).` };
}
