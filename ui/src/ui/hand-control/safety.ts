/**
 * Gesture safety guard: destructive, payment, trading, delete, approval and
 * secret actions are NEVER activated by a gesture (pinch, dwell, drag) — the
 * user has to use a real mouse click or the keyboard. The overlay says why.
 *
 * Two layers:
 *  1. Explicit markup: `data-hand-sensitive` (or `data-sensitive`) on the
 *     element or any ancestor (across shadow roots) — always blocked.
 *  2. Heuristics on the clickable's text / aria-label / title / name / value /
 *     href / data-action, plus context (password fields, alertdialogs,
 *     checkout/billing links).
 *
 * False positives (a harmless "Delete filter" chip) are the safe direction.
 */

export interface TargetDescriptor {
  tag: string;
  /** Visible label: text content (trimmed, ≤ 160 chars) — or aria-label/title when present. */
  label: string;
  role?: string | null;
  type?: string | null;
  href?: string | null;
  dataAction?: string | null;
  /** True if the element or an ancestor carries data-hand-sensitive / data-sensitive. */
  markedSensitive?: boolean;
  /** True if inside role=alertdialog. */
  inAlertDialog?: boolean;
}

export interface SafetyVerdict {
  blocked: boolean;
  reason: string | null;
  category: "destructive" | "payment" | "trading" | "approval" | "secret" | "marked" | null;
}

const RULES: Array<{ category: SafetyVerdict["category"]; re: RegExp; reason: string }> = [
  { category: "destructive", re: /\b(delete|remove|destroy|erase|wipe|purge|discard|uninstall|revoke|terminate|kill|reset|factory|drop|deactivate|disconnect|unpair|unlink|archive all|clear all|clear history|clear memory|empty trash|cancel (subscription|plan|membership))\b/i, reason: "Delete / remove actions" },
  { category: "payment", re: /\b(pay|payment|purchase|buy now|checkout|check out|subscribe|upgrade|downgrade|billing|charge|invoice|top ?up|add credits|place order|confirm order|withdraw|transfer|send money)\b/i, reason: "Payments and purchases" },
  { category: "trading", re: /(^|\b)(buy|sell|long|short)(\b|$)|\b(place (trade|order)|close (position|trade|all)|flatten|market order|limit order|stop order|one[- ]click|execute trade|open position|reverse position|cancel (all )?orders?|modify (order|position)|go live|live trading|autotrade)\b/i, reason: "Trading actions" },
  { category: "approval", re: /\b(approve|approval|deny|reject|authori[sz]e|allow access|grant|confirm|i agree|accept terms|sign and|publish|deploy|ship it|restart gateway|restart|shut ?down|send to all|broadcast)\b/i, reason: "Approvals and confirmations" },
  { category: "secret", re: /\b(api key|secret|password|passphrase|token|private key|seed phrase|mnemonic|credential|reveal|show key|copy key|2fa|otp|recovery code)\b/i, reason: "Secrets and credentials" },
];

const HREF_RE = /(checkout|billing|stripe\.com|whop\.com|paypal|\/pay\b|\/purchase|\/subscribe)/i;

export function judgeTarget(d: TargetDescriptor): SafetyVerdict {
  if (d.markedSensitive) return { blocked: true, reason: "Marked as sensitive", category: "marked" };
  if (d.tag === "input" && /^(password)$/i.test(d.type ?? "")) {
    return { blocked: true, reason: "Secrets and credentials", category: "secret" };
  }
  if (d.href && HREF_RE.test(d.href)) return { blocked: true, reason: "Payments and purchases", category: "payment" };
  const text = [d.label, d.dataAction ?? ""].join(" ").replace(/\s+/g, " ").trim();
  if (text) {
    for (const r of RULES) if (r.re.test(text)) return { blocked: true, reason: r.reason, category: r.category };
  }
  // Any button inside an alert dialog (the "Are you sure?" step) — except plain dismissals.
  if (d.inAlertDialog && !/^(cancel|close|no|not now|back|dismiss|keep)$/i.test(d.label.trim())) {
    return { blocked: true, reason: "Approvals and confirmations", category: "approval" };
  }
  return { blocked: false, reason: null, category: null };
}

// ── DOM side ────────────────────────────────────────────────────────────────

const CLICKABLE = "button, a[href], [role=button], [role=menuitem], [role=option], [role=tab], [role=switch], [role=checkbox], [role=link], input, select, textarea, summary, label, [onclick], [data-action]";

/** Parent across shadow boundaries. */
export function composedParent(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode() as ShadowRoot | Document;
  return (root as ShadowRoot).host ?? null;
}

/** Closest across shadow roots. */
export function composedClosest(el: Element | null, selector: string): Element | null {
  let cur: Element | null = el;
  while (cur) {
    if (cur.matches?.(selector)) return cur;
    cur = composedParent(cur);
  }
  return null;
}

export function describeTarget(el: Element): TargetDescriptor {
  const clickable = composedClosest(el, CLICKABLE);
  const actionable = clickable ?? el;
  const aria = actionable.getAttribute("aria-label") || actionable.getAttribute("title") || "";
  // Only read text of real controls, and only when it is button-sized: a big
  // container's text (a whole page that mentions "delete") must not block a
  // click on empty space. Non-controls contribute their own text nodes only.
  const fullText = clickable ? ((actionable as HTMLElement).innerText ?? actionable.textContent ?? "") : "";
  const ownText = Array.from(actionable.childNodes)
    .filter((n) => n.nodeType === 3)
    .map((n) => n.textContent ?? "")
    .join(" ");
  const raw = aria || (fullText.trim().length <= 80 ? fullText : "") || ownText;
  const value = (actionable as HTMLInputElement).value;
  const label = [raw, typeof value === "string" && /^(submit|button)$/i.test((actionable as HTMLInputElement).type ?? "") ? value : "", actionable.getAttribute("name") ?? ""]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
  return {
    tag: actionable.tagName.toLowerCase(),
    label,
    role: actionable.getAttribute("role"),
    type: actionable.getAttribute("type"),
    href: actionable.getAttribute("href"),
    dataAction: actionable.getAttribute("data-action"),
    markedSensitive: !!composedClosest(el, "[data-hand-sensitive]:not([data-hand-sensitive=false]), [data-sensitive]:not([data-sensitive=false])"),
    inAlertDialog: !!composedClosest(el, "[role=alertdialog]"),
  };
}

export function judgeElement(el: Element | null): SafetyVerdict & { label: string } {
  if (!el) return { blocked: false, reason: null, category: null, label: "" };
  const d = describeTarget(el);
  return { ...judgeTarget(d), label: d.label };
}
