/**
 * Test fixture: an invented community ("Acme") with a four-offer funnel, including one
 * gated offer. It has the same shape the routing guarantees were first written for
 * (an open main offer, a learning offer + its tools, an age/region/eligibility-gated
 * premium track with a free fallback) — so every guarantee stays covered with neutral data.
 */

import type { IntakeQuestion, OfferDef, RoutingSettings, Settings } from "../src/contract.js";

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

export const SAMPLE_OFFERS: OfferDef[] = [
  offer({ id: "app", label: "Acme App", step: "Start free with Acme App: {where}", secondary: "academy-tools", keywords: ["acme app"], checklist: ["Install the app", "Create the first project"] }),
  offer({ id: "academy", label: "Acme Academy", step: "Learn free at Acme Academy: {where}", secondary: "app", keywords: ["academy", "course"] }),
  offer({ id: "academy-tools", label: "Academy Tools", step: "Get tools at Acme Academy: {where}", secondary: "app" }),
  offer({
    id: "premium",
    label: "Premium Desk",
    step: "Premium Desk: read the risk disclosure in {where}, then a team member confirms your eligibility",
    gates: ["age", "region", "capital"],
    fallback: "academy",
    secondary: "academy",
    keywords: ["premium desk", "signals"],
    checklist: ["Read the risk disclosure", "Confirm 18+ and region", "Confirm eligibility"],
  }),
];

export const SAMPLE_ROUTING: RoutingSettings = { defaultPrimary: "app", defaultSecondary: "academy" };

export const SAMPLE_QUESTIONS: IntakeQuestion[] = [
  {
    id: "goal",
    label: "Your #1 goal in the next 90 days?",
    type: "single",
    weight: 30,
    options: [
      { value: "ai", label: "Automate my work", points: 90, offer: "app", role: "interest-app" },
      { value: "learn", label: "Learn skills / build products", points: 75, offer: "academy", role: "interest-academy" },
      { value: "plugins", label: "Get tools for the app", points: 80, offer: "academy-tools", role: "interest-academy" },
      { value: "trading", label: "Learn to trade", points: 70, offer: "premium", role: "interest-premium" },
      { value: "network", label: "Network with other members", points: 15, offer: "none" },
    ],
  },
  {
    id: "now",
    label: "What do you do now?",
    type: "single",
    weight: 15,
    options: [
      { value: "business", label: "Business owner (with revenue)", points: 90 },
      { value: "agency", label: "Agency / team", points: 100 },
      { value: "creator", label: "Creator / solo builder", points: 60 },
      { value: "job", label: "I have a job", points: 40 },
      { value: "student", label: "Student / just starting", points: 20 },
    ],
  },
  {
    id: "budget",
    label: "Monthly budget for tools and education?",
    type: "single",
    weight: 30,
    options: [
      { value: "0", label: "$0", points: 0 },
      { value: "lt20", label: "Under $20", points: 25 },
      { value: "20-50", label: "$20 – $50", points: 50 },
      { value: "50-200", label: "$50 – $200", points: 80 },
      { value: "200+", label: "$200+", points: 100 },
    ],
  },
  {
    id: "trading",
    label: "Trading: where are you?",
    type: "single",
    weight: 15,
    gate: "capital",
    options: [
      { value: "never", label: "Never traded / not interested", points: 20, pass: false },
      { value: "learning-no-capital", label: "Learning, no spare money to risk", points: 20, pass: false },
      { value: "learning-capital", label: "Learning, and I have $100+ I can afford to lose", points: 70, pass: true },
      { value: "active", label: "Active trader", points: 85, pass: true },
    ],
  },
  {
    id: "age",
    label: "Are you 18 or older?",
    type: "single",
    weight: 10,
    gate: "age",
    options: [
      { value: "yes", label: "Yes, I'm 18+", points: 100, pass: true },
      { value: "no", label: "No, I'm under 18", points: 0, pass: false },
    ],
  },
];

/** The sample funnel as a settings patch (questions + offers + routing). */
export function sampleFunnel(): Pick<Settings, "questions" | "offers" | "routing"> {
  return { questions: structuredClone(SAMPLE_QUESTIONS), offers: structuredClone(SAMPLE_OFFERS), routing: { ...SAMPLE_ROUTING } };
}
