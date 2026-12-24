/**
 * Setup templates: a neutral starting point per kind of community. Everything a template
 * sets is ordinary, editable settings (Customize page) — no template carries any brand,
 * server, channel id, link or price. Pure: the control UI imports it too.
 */

import type {
  AutoResponse,
  Feature,
  IntakeQuestion,
  ModPreset,
  ModerationSettings,
  OfferDef,
  PersonaSettings,
  RulesSettings,
  Settings,
  StructureSettings,
  TemplateId,
  TemplateSummary,
} from "./contract.js";

export const PRESETS: Record<ModPreset, Omit<ModerationSettings, "extraBannedClaims" | "extraScamDomains" | "financialClaims" | "exemptRoleIds">> = {
  relaxed: { preset: "relaxed", minAccountAgeDays: 1, raidJoinsPerMinute: 20, blockInvites: false },
  standard: { preset: "standard", minAccountAgeDays: 7, raidJoinsPerMinute: 10, blockInvites: true },
  strict: { preset: "strict", minAccountAgeDays: 30, raidJoinsPerMinute: 6, blockInvites: true },
};

export type TemplateDef = {
  id: TemplateId;
  label: string;
  description: string;
  features: Feature[];
  preset: ModPreset;
  financialClaims: boolean;
  offers: OfferDef[];
  defaultPrimary: string;
  defaultSecondary: string | null;
  questions: IntakeQuestion[];
  welcomeDm: string;
  greetingIntro: string;
  rules: RulesSettings;
  autoResponses: AutoResponse[];
  persona: PersonaSettings;
  disclaimer: string;
  structure: StructureSettings;
  buyingKeywords: string[];
  gatedKeywords: string[];
};

const offer = (o: Partial<OfferDef> & Pick<OfferDef, "id" | "label" | "step">): OfferDef => ({
  channelId: null,
  link: null,
  roleKey: null,
  gates: [],
  fallback: null,
  secondary: null,
  keywords: [],
  checklist: [],
  ...o,
});

const auto = (id: string, triggers: string[], reply: string): AutoResponse => ({
  id,
  triggers,
  match: "word",
  reply,
  channelIds: [],
  cooldownMinutes: 30,
  enabled: true,
});

const persona = (tone: string, instructions: string): PersonaSettings => ({ name: "Community assistant", tone, instructions, language: "en" });

const BASE_RULES = [
  "Be respectful. No harassment, hate speech or personal attacks.",
  "No spam, scams or unsolicited DMs.",
  "Keep each channel on topic.",
  "No NSFW content.",
  "Follow Discord's Terms of Service and Community Guidelines.",
];

const NEUTRAL_DISCLAIMER = "Disclaimer: Messages here are for general information only and are not professional advice.";

const now: IntakeQuestion = {
  id: "experience",
  label: "How familiar are you with this topic?",
  type: "single",
  weight: 30,
  options: [
    { value: "new", label: "Brand new", points: 40 },
    { value: "some", label: "Some experience", points: 70 },
    { value: "expert", label: "Experienced", points: 90 },
  ],
};

const found: IntakeQuestion = {
  id: "source",
  label: "How did you find us?",
  type: "single",
  weight: 20,
  options: [
    { value: "friend", label: "A friend", points: 80 },
    { value: "social", label: "Social media", points: 60 },
    { value: "search", label: "Search", points: 60 },
    { value: "other", label: "Somewhere else", points: 40 },
  ],
};

export const TEMPLATES: Record<TemplateId, TemplateDef> = {
  generic: {
    id: "generic",
    label: "General community",
    description: "A friendly server for any topic: welcome, rules, moderation and a help desk.",
    features: ["greeting", "moderation", "tickets"],
    preset: "standard",
    financialClaims: false,
    offers: [
      offer({ id: "get-started", label: "Get started", step: "Read the rules and say hi in {where}", checklist: ["Welcome them", "Point them to the rules", "Ask what brought them here"] }),
      offer({ id: "help", label: "Get help", step: "Ask the team anything in {where}", keywords: ["help", "support"] }),
    ],
    defaultPrimary: "get-started",
    defaultSecondary: "help",
    questions: [
      {
        id: "goal",
        label: "What brings you here?",
        type: "single",
        weight: 50,
        options: [
          { value: "community", label: "Meet people", points: 60, offer: "get-started" },
          { value: "learn", label: "Learn something", points: 70, offer: "get-started" },
          { value: "help", label: "I need help with something", points: 50, offer: "help" },
        ],
      },
      { ...found, weight: 50 },
    ],
    welcomeDm: "Welcome to {server}, {name}! Have a look at the rules and introduce yourself.\n\n{offers}\n\nNeed help? Reply here or open a ticket.",
    greetingIntro: "read the rules and grab your roles",
    rules: { title: "Server rules", items: BASE_RULES, showInStartHere: true },
    autoResponses: [auto("rules", ["where are the rules", "what are the rules"], "The rules are pinned in the start channel. Thanks for checking!")],
    persona: persona("friendly and concise", "Help members find their way around the server. If you are unsure, hand over to staff."),
    disclaimer: NEUTRAL_DISCLAIMER,
    structure: { channels: {}, roles: {} },
    buyingKeywords: [],
    gatedKeywords: [],
  },
  support: {
    id: "support",
    label: "Customer support",
    description: "A support server for a product or service: tickets, FAQs, auto-answers and a knowledge base.",
    features: ["greeting", "moderation", "tickets", "autoreplies", "guide"],
    preset: "standard",
    financialClaims: false,
    offers: [
      offer({ id: "docs", label: "Docs and FAQ", step: "Most answers are in {where}", keywords: ["docs", "documentation", "faq"] }),
      offer({ id: "ticket", label: "Talk to support", step: "Open a ticket in {where} and the team will reply", keywords: ["refund", "billing", "bug", "broken"] }),
    ],
    defaultPrimary: "docs",
    defaultSecondary: "ticket",
    questions: [
      {
        id: "need",
        label: "What do you need help with?",
        type: "single",
        weight: 60,
        options: [
          { value: "setup", label: "Getting set up", points: 60, offer: "docs" },
          { value: "problem", label: "Something is not working", points: 80, offer: "ticket" },
          { value: "billing", label: "Billing or my account", points: 90, offer: "ticket" },
          { value: "browse", label: "Just looking around", points: 20, offer: "docs" },
        ],
      },
      { ...now, label: "How long have you used the product?", weight: 40, options: [
        { value: "new", label: "I'm new", points: 50 },
        { value: "months", label: "A few months", points: 70 },
        { value: "years", label: "A long time", points: 90 },
      ] },
    ],
    welcomeDm: "Welcome to {server}, {name}! This is the place to get help.\n\n{offers}",
    greetingIntro: "check the FAQ first, then open a ticket if you are stuck",
    rules: { title: "How we help", items: ["Search the FAQ before asking.", "One ticket per issue, please.", "Never share passwords or payment details in public channels.", ...BASE_RULES.slice(0, 2)], showInStartHere: true },
    autoResponses: [
      auto("ticket", ["open a ticket", "talk to support", "contact support"], "Press **Get help** in the support channel to open a private ticket with the team."),
      auto("password", ["reset my password", "forgot my password"], "Use the password reset link on the sign-in page. If that fails, open a ticket and we will help."),
    ],
    persona: persona("calm, patient and precise", "Answer from the knowledge base only. Never guess about billing or accounts: open a ticket instead."),
    disclaimer: NEUTRAL_DISCLAIMER,
    structure: { channels: { support: { name: "get-help", private: false, topic: "Press Get help to open a private ticket." } }, roles: {} },
    buyingKeywords: ["upgrade", "pricing", "plan"],
    gatedKeywords: [],
  },
  creator: {
    id: "creator",
    label: "Creator / fan community",
    description: "A creator's server: welcome fans, announce new content, and point supporters to memberships.",
    features: ["greeting", "moderation", "campaigns", "autoreplies"],
    preset: "standard",
    financialClaims: false,
    offers: [
      offer({ id: "content", label: "Latest content", step: "Catch up on the latest posts in {where}", keywords: ["new video", "stream", "upload"] }),
      offer({ id: "membership", label: "Membership", step: "Support the creator and unlock extras: {where}", keywords: ["membership", "subscribe", "support you", "patreon"] }),
      offer({ id: "chat", label: "Community chat", step: "Hang out with other fans in {where}" }),
    ],
    defaultPrimary: "content",
    defaultSecondary: "chat",
    questions: [
      {
        id: "interest",
        label: "What are you here for?",
        type: "single",
        weight: 60,
        options: [
          { value: "content", label: "New content and updates", points: 50, offer: "content" },
          { value: "support", label: "Supporting the creator", points: 90, offer: "membership" },
          { value: "chat", label: "Chatting with other fans", points: 40, offer: "chat" },
        ],
      },
      { ...found, weight: 40 },
    ],
    welcomeDm: "Hey {name}, welcome to {server}! Glad you're here.\n\n{offers}",
    greetingIntro: "read the rules and pick your notification roles",
    rules: { title: "Community rules", items: [...BASE_RULES, "No self-promotion outside the promo channel."], showInStartHere: true },
    autoResponses: [auto("schedule", ["when is the next stream", "upload schedule", "stream schedule"], "New content is announced in the announcements channel first. Turn on notifications so you never miss it.")],
    persona: persona("warm, upbeat and casual", "Talk like a friendly community moderator. Never make promises on the creator's behalf."),
    disclaimer: NEUTRAL_DISCLAIMER,
    structure: { channels: {}, roles: {} },
    buyingKeywords: ["membership", "merch", "subscribe"],
    gatedKeywords: [],
  },
  trading: {
    id: "trading",
    label: "Trading / investing",
    description: "A markets community: strict moderation of financial claims, a risk disclaimer and an age-gated premium track.",
    features: ["greeting", "onboarding", "moderation", "disclaimer", "tickets"],
    preset: "strict",
    financialClaims: true,
    offers: [
      offer({ id: "education", label: "Free education", step: "Start with the free lessons in {where}", keywords: ["learn to trade", "beginner", "course"] }),
      offer({
        id: "premium",
        label: "Premium room",
        step: "Read the risk disclosure in {where}; a team member confirms your eligibility before access",
        gates: ["age", "capital"],
        fallback: "education",
        secondary: "education",
        keywords: ["premium", "signals", "vip"],
        checklist: ["Share the risk disclosure", "Confirm age", "Confirm eligibility", "Grant access"],
      }),
      offer({ id: "community", label: "Market chat", step: "Discuss the markets in {where}" }),
    ],
    defaultPrimary: "education",
    defaultSecondary: "community",
    questions: [
      {
        id: "goal",
        label: "What do you want from this community?",
        type: "single",
        weight: 40,
        options: [
          { value: "learn", label: "Learn the basics", points: 60, offer: "education" },
          { value: "premium", label: "Premium analysis", points: 90, offer: "premium" },
          { value: "chat", label: "Talk markets with others", points: 30, offer: "community" },
        ],
      },
      {
        id: "eligibility",
        label: "Do you have funds set aside that you can afford to lose?",
        type: "single",
        weight: 30,
        gate: "capital",
        options: [
          { value: "yes", label: "Yes, I have money I can afford to lose", points: 80, pass: true },
          { value: "no", label: "Not yet", points: 20, pass: false },
        ],
      },
      {
        id: "age",
        label: "Are you 18 or older?",
        type: "single",
        weight: 30,
        gate: "age",
        options: [
          { value: "yes", label: "Yes, I'm 18+", points: 100, pass: true },
          { value: "no", label: "No, I'm under 18", points: 0, pass: false },
        ],
      },
    ],
    welcomeDm: "Welcome to {server}, {name}! Please read the rules and the risk disclaimer first.\n\n{offers}",
    greetingIntro: "read the rules and the risk disclaimer",
    rules: { title: "Server rules", items: [...BASE_RULES, "No financial advice, no promises of profit.", "No paid signal selling or DM solicitation."], showInStartHere: true },
    autoResponses: [auto("advice", ["should i buy", "should i sell"], "Nobody here can give personal financial advice. Do your own research and only risk what you can afford to lose.")],
    persona: persona("careful, neutral and educational", "Never give financial advice, never promise returns, always mention risk."),
    disclaimer:
      "Risk disclaimer: Trading involves substantial risk of loss and is not suitable for everyone. Nothing in this channel is financial advice. Past results do not guarantee future results. Only trade with money you can afford to lose. 18+ only.",
    structure: { channels: {}, roles: {} },
    buyingKeywords: ["premium", "subscribe"],
    gatedKeywords: ["signals", "premium room", "vip", "funded", "broker"],
  },
  gaming: {
    id: "gaming",
    label: "Gaming",
    description: "A gaming server: welcome players, team-up and events, anti-raid moderation and LFG auto-answers.",
    features: ["greeting", "moderation", "campaigns", "autoreplies"],
    preset: "standard",
    financialClaims: false,
    offers: [
      offer({ id: "lfg", label: "Find a team", step: "Post in {where} to find people to play with", keywords: ["lfg", "looking for group", "team up"] }),
      offer({ id: "events", label: "Events", step: "Tournaments and game nights are announced in {where}", keywords: ["tournament", "event", "game night"] }),
      offer({ id: "chat", label: "General chat", step: "Say hi in {where}" }),
    ],
    defaultPrimary: "chat",
    defaultSecondary: "lfg",
    questions: [
      {
        id: "play",
        label: "What are you looking for?",
        type: "single",
        weight: 60,
        options: [
          { value: "team", label: "People to play with", points: 70, offer: "lfg" },
          { value: "events", label: "Tournaments and events", points: 80, offer: "events" },
          { value: "chat", label: "Just hanging out", points: 40, offer: "chat" },
        ],
      },
      { ...now, label: "How do you play?", weight: 40, options: [
        { value: "casual", label: "Casual", points: 50 },
        { value: "competitive", label: "Competitive", points: 90 },
      ] },
    ],
    welcomeDm: "GG {name}, welcome to {server}!\n\n{offers}",
    greetingIntro: "read the rules and pick your game roles",
    rules: { title: "Server rules", items: [...BASE_RULES, "No cheating, exploits or account selling."], showInStartHere: true },
    autoResponses: [auto("lfg", ["anyone want to play", "looking for group", "lfg"], "Post in the LFG channel with your game, platform and rank to find a team.")],
    persona: persona("casual and energetic", "Keep it short. Never share or ask for account details."),
    disclaimer: NEUTRAL_DISCLAIMER,
    structure: { channels: { lives: { name: "events", private: false, topic: "Tournaments and game nights." } }, roles: {} },
    buyingKeywords: [],
    gatedKeywords: [],
  },
};

export function templateSummaries(): TemplateSummary[] {
  return Object.values(TEMPLATES).map((t) => ({ id: t.id, label: t.label, description: t.description, features: [...t.features], offers: t.offers.map((o) => o.label) }));
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * The settings patch a template applies. Connection state (account, server, channel and role
 * ids, features' live / test state) is never touched: only the customizable copy and structure,
 * plus which features are on for a brand-new community.
 */
export function templatePatch(id: TemplateId, current?: Pick<Settings, "features" | "moderation" | "compliance" | "guide" | "mode"> | null): Partial<Settings> {
  const t = TEMPLATES[id] ?? TEMPLATES.generic;
  const patch: Partial<Settings> = {
    template: t.id,
    offers: clone(t.offers),
    routing: { defaultPrimary: t.defaultPrimary, defaultSecondary: t.defaultSecondary },
    questions: clone(t.questions),
    welcomeDm: t.welcomeDm,
    greetingIntro: t.greetingIntro,
    greetingLinks: [],
    rules: clone(t.rules),
    autoResponses: clone(t.autoResponses),
    persona: clone(t.persona),
    structure: clone(t.structure),
  };
  if (current) {
    patch.moderation = { ...current.moderation, ...PRESETS[t.preset], financialClaims: t.financialClaims };
    patch.compliance = { ...current.compliance, disclaimer: t.disclaimer };
    if (current.guide) patch.guide = { ...current.guide, buyingKeywords: [...t.buyingKeywords], gatedKeywords: [...t.gatedKeywords] };
    // Only a community still in setup gets the template's feature choice (a running one keeps its own).
    if (current.features && current.mode === "setup") {
      const f = clone(current.features);
      for (const k of Object.keys(f) as Feature[]) f[k] = { ...f[k], on: t.features.includes(k), live: t.features.includes(k) ? f[k].live : false };
      patch.features = f;
    }
  }
  return patch;
}
