/**
 * Essentials-nav chrome rendered by app-render around the page content:
 *
 *   renderPageStrip()     tabs inside an essential (Tasks → Projects & board /
 *                         Schedule) or a Settings section (AI & models → AI
 *                         connections / API keys). Routes are unchanged: each
 *                         tab is the existing page, so deep links still land.
 *   renderMobileTabBar()  phone bottom bar: Chat, Voice, Tasks, Agents, More.
 *
 * Both read the one nav definition in src/shared/nav-model.ts.
 */

import { html, nothing, type TemplateResult } from "lit";

import {
  MOBILE_TAB_BAR,
  essentialById,
  navHomeForTab,
} from "../../../../src/shared/nav-model.js";
import { icons } from "../icons";
import { pageStripFor } from "../nav-catalog";
import type { Tab } from "../navigation";
import { SIMPLE_NAV_OPEN_EVENT } from "./simple-mode";

type IconKey = keyof typeof icons;

export function renderPageStrip(tab: Tab, go: (tab: Tab) => void): TemplateResult | typeof nothing {
  const strip = pageStripFor(tab);
  if (!strip) return nothing;
  return html`<nav class="ib-page-strip" aria-label=${strip.title} data-testid="page-strip" data-strip=${strip.key}>
    <span class="ib-page-strip__title">${strip.title}</span>
    <span class="ib-page-strip__tabs" role="tablist">
      ${strip.items.map(
        (it) => html`<button
          class="ib-page-strip__tab ${it.tab === tab ? "is-on" : ""}"
          type="button"
          role="tab"
          aria-selected=${it.tab === tab ? "true" : "false"}
          data-strip-tab=${it.tab}
          @click=${() => it.tab !== tab && go(it.tab)}
        >
          ${it.label}
        </button>`,
      )}
    </span>
  </nav>`;
}

export function renderMobileTabBar(tab: Tab, go: (tab: Tab) => void): TemplateResult {
  const home = navHomeForTab(tab);
  return html`<nav class="ib-tabbar" aria-label="Essentials" data-testid="mobile-tabbar">
    ${MOBILE_TAB_BAR.map((id) => {
      if (id === "more") {
        const on = home?.kind !== "essential" || !MOBILE_TAB_BAR.includes(home.id);
        return html`<button
          class="ib-tabbar__item ${on ? "is-on" : ""}"
          type="button"
          data-tabbar="more"
          aria-label="More"
          @click=${() => window.dispatchEvent(new CustomEvent(SIMPLE_NAV_OPEN_EVENT))}
        >
          ${icons.menu}<span>More</span>
        </button>`;
      }
      const e = essentialById(id)!;
      const on = home?.kind === "essential" && home.id === id;
      return html`<button
        class="ib-tabbar__item ${on ? "is-on" : ""}"
        type="button"
        data-tabbar=${id}
        aria-current=${on ? "page" : "false"}
        @click=${() => go(e.tab as Tab)}
      >
        ${icons[e.icon as IconKey] ?? icons.circle}<span>${e.label}</span>
      </button>`;
    })}
  </nav>`;
}
