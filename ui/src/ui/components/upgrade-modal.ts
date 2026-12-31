// Open-source build: points upgrades to the unified Suite pricing page.
import { SUITE_PRICING_URL, openUpgrade } from "../cloud/upgrade";
import type { Plan } from "../lib/license";

export interface UpgradeModalOptions {
  trigger?: HTMLElement | null;
}

export function openUpgradeModal(
  plan: Plan,
  highlightFeature?: string | null,
  _opts?: UpgradeModalOptions,
): void {
  const target = String(plan) === "agency" ? "agency" : "pro";
  void openUpgrade(target, { source: highlightFeature ?? SUITE_PRICING_URL });
}
