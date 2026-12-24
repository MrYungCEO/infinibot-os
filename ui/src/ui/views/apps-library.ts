/**
 * <ib-apps-library>  — the "Apps" essential (/modules): the user's pinned
 *                      modules, every other module with a mockup preview card
 *                      and "Add to sidebar", and "All features" (every page,
 *                      grouped; never hidden, never behind a mode banner).
 * <ib-settings-home> — the Settings gear (/settings): 4 sections instead of
 *                      12 entries (Account & plan, AI & models, Connections,
 *                      Data & backup). Logs and Debug live in Owner & Pro tools.
 *
 * Nav definition: src/shared/nav-model.ts. Pins: controllers/nav-modules.ts.
 */

import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";

import {
  NAV_MODULES,
  SETTINGS_SECTIONS,
  moduleById,
  type ModuleId,
  type NavModule,
} from "../../../../src/shared/nav-model.js";
import {
  onNavModulesChange,
  pinnedModuleIds,
  setModulePinned,
} from "../controllers/nav-modules";
import { icons } from "../icons";
import {
  allFeatureGroups,
  featureLabel,
  isLandingTab,
  moduleEntryTab,
  moduleNeedsPlugin,
  type FeatureGroup,
} from "../nav-catalog";
import type { Tab } from "../navigation";
import { isTabAvailable } from "../plugin-host";
import { openTab } from "./simple-mode";

type IconKey = keyof typeof icons;
const ico = (name: string): TemplateResult => icons[name as IconKey] ?? icons.layoutGrid;

const shared = css`
  :host {
    --ap-gold: var(--g-primary, #d4af37);
    --ap-fg: var(--g-fg, #f5f5f4);
    --ap-dim: color-mix(in srgb, var(--ap-fg) 60%, transparent);
    --ap-faint: color-mix(in srgb, var(--ap-fg) 40%, transparent);
    --ap-line: color-mix(in srgb, var(--ap-fg) 9%, transparent);
    --ap-card: color-mix(in srgb, #101014 82%, transparent);
    display: block;
    color: var(--ap-fg);
    font-family: inherit;
    max-width: 1180px;
    margin: 0 auto;
    padding: 8px 28px 64px;
    box-sizing: border-box;
  }
  button {
    font: inherit;
    color: inherit;
  }
  svg {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }
  h1 {
    font-size: 28px;
    font-weight: 650;
    letter-spacing: -0.02em;
    margin: 10px 0 4px;
  }
  .sub {
    color: var(--ap-dim);
    margin: 0 0 22px;
    font-size: 14.5px;
  }
  h2 {
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--ap-faint);
    margin: 30px 0 12px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(270px, 1fr));
    gap: 14px;
  }
  .card {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 16px;
    border-radius: 16px;
    border: 1px solid var(--ap-line);
    background:
      linear-gradient(160deg, color-mix(in srgb, var(--ap-gold) 7%, transparent), transparent 55%),
      var(--ap-card);
    box-shadow: inset 0 1px 0 color-mix(in srgb, #fff 5%, transparent);
    transition: border-color 0.2s, transform 0.2s;
  }
  .card:hover {
    border-color: color-mix(in srgb, var(--ap-gold) 34%, transparent);
  }
  .card-h {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .badge {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    color: var(--ap-gold);
    background: color-mix(in srgb, var(--ap-gold) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--ap-gold) 26%, transparent);
  }
  .badge svg {
    width: 17px;
    height: 17px;
  }
  .name {
    font-weight: 620;
    font-size: 15px;
  }
  .blurb {
    color: var(--ap-dim);
    font-size: 13px;
    line-height: 1.45;
    margin: 0;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 12px;
    border-radius: 999px;
    border: 1px solid var(--ap-line);
    background: none;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .btn:hover {
    border-color: color-mix(in srgb, var(--ap-gold) 40%, transparent);
  }
  .btn--gold {
    border: 0;
    color: #141007;
    background: linear-gradient(180deg, #f1d27a, var(--ap-gold));
  }
  .btn--on {
    color: var(--ap-gold);
    border-color: color-mix(in srgb, var(--ap-gold) 45%, transparent);
    background: color-mix(in srgb, var(--ap-gold) 10%, transparent);
  }
  .links {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .link {
    padding: 4px 9px;
    border-radius: 8px;
    border: 1px solid var(--ap-line);
    background: color-mix(in srgb, var(--ap-fg) 3%, transparent);
    font-size: 12.5px;
    color: color-mix(in srgb, var(--ap-fg) 84%, transparent);
    cursor: pointer;
  }
  .link:hover {
    color: var(--ap-fg);
    border-color: color-mix(in srgb, var(--ap-gold) 36%, transparent);
  }
  @media (max-width: 600px) {
    :host {
      padding: 4px 14px 40px;
    }
    h1 {
      font-size: 23px;
    }
    .grid {
      grid-template-columns: 1fr;
    }
    .btn {
      min-height: 38px;
    }
  }
`;

function renderPreview(m: NavModule): TemplateResult {
  return html`<div class="mock" aria-hidden="true">
    <div class="mock-bar"><i></i><i></i><i></i></div>
    ${m.preview.map(
      (line, n) => html`<div class="mock-row"><span class="mock-dot ${n === 0 ? "is-gold" : ""}"></span>${line}</div>`,
    )}
  </div>`;
}

@customElement("ib-apps-library")
export class IbAppsLibrary extends LitElement {
  @state() private pinned: ModuleId[] = pinnedModuleIds();
  @state() private query = "";
  private off: (() => void) | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this.pinned = pinnedModuleIds();
    this.off = onNavModulesChange(() => (this.pinned = pinnedModuleIds()));
  }

  disconnectedCallback(): void {
    this.off?.();
    this.off = null;
    super.disconnectedCallback();
  }

  private moduleCard(m: NavModule): TemplateResult {
    const on = this.pinned.includes(m.id);
    const needsPlugin = moduleNeedsPlugin(m.id);
    const first = moduleEntryTab(m.id);
    return html`<article class="card" data-module-card=${m.id}>
      <div class="card-h">
        <span class="badge">${ico(m.icon)}</span>
        <span class="name">${m.label}</span>
      </div>
      ${renderPreview(m)}
      <p class="blurb">${m.blurb}</p>
      <div class="acts">
        <button class="btn" type="button" data-testid=${`module-open-${m.id}`} @click=${() => openTab(first)}>
          ${needsPlugin ? html`Turn on in Plugins` : html`Open`} ${icons.arrowRight}
        </button>
        <button
          class="btn ${on ? "btn--on" : "btn--gold"}"
          type="button"
          role="switch"
          aria-checked=${on ? "true" : "false"}
          data-testid=${`module-pin-${m.id}`}
          @click=${() => void setModulePinned(m.id, !on)}
        >
          ${on ? html`${icons.check} In sidebar` : html`${icons.plus} Add to sidebar`}
        </button>
      </div>
    </article>`;
  }

  private groupBlock(g: FeatureGroup, q: string): TemplateResult | typeof nothing {
    const tabs = q
      ? g.tabs.filter((t) => featureLabel(t).toLowerCase().includes(q) || g.label.toLowerCase().includes(q) || t.includes(q))
      : g.tabs;
    if (!tabs.length) return nothing;
    return html`<section class="fg" data-feature-group=${g.key}>
      <div class="fg-h">${ico(g.icon)}<span>${g.label}</span></div>
      <div class="links">
        ${tabs.map(
          (t) => html`<button class="link" type="button" data-feature-tab=${t} @click=${() => openTab(t)}>${featureLabel(t)}</button>`,
        )}
      </div>
    </section>`;
  }

  render() {
    const q = this.query.trim().toLowerCase();
    const yours = NAV_MODULES.filter((m) => this.pinned.includes(m.id));
    const more = NAV_MODULES.filter((m) => !this.pinned.includes(m.id));
    const groups = allFeatureGroups();
    return html`
      <header>
        <h1>Apps</h1>
        <p class="sub">Add the apps you use to your sidebar. Everything else is always one search away.</p>
        <label class="search">
          ${icons.search}
          <input
            type="search"
            placeholder="Search all features"
            aria-label="Search all features"
            data-testid="apps-search"
            .value=${this.query}
            @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
          />
        </label>
      </header>
      ${q
        ? nothing
        : html`
            ${yours.length
              ? html`<h2>In your sidebar</h2>
                  <div class="grid" data-testid="apps-yours">${yours.map((m) => this.moduleCard(m))}</div>`
              : nothing}
            <h2>${yours.length ? "Add more" : "Pick your apps"}</h2>
            <div class="grid" data-testid="apps-more">${more.map((m) => this.moduleCard(m))}</div>
          `}
      <h2 id="all-features">All features</h2>
      <div class="all" data-testid="apps-all-features">${groups.map((g) => this.groupBlock(g, q))}</div>
      <div class="everything">
        <div>
          <b>Simple view</b>
          <span>On: only the essentials in your sidebar. Off: every page, plugin and tool.</span>
        </div>
        <ib-mode-switch></ib-mode-switch>
      </div>
    `;
  }

  static styles = [
    shared,
    css`
      header {
        position: relative;
      }
      .search {
        display: flex;
        align-items: center;
        gap: 10px;
        max-width: 520px;
        padding: 0 14px;
        border-radius: 12px;
        border: 1px solid color-mix(in srgb, var(--ap-gold) 18%, transparent);
        background: rgba(10, 10, 13, 0.6);
      }
      .search:focus-within {
        border-color: color-mix(in srgb, var(--ap-gold) 50%, transparent);
      }
      .search svg {
        color: var(--ap-faint);
      }
      .search input {
        flex: 1;
        border: 0;
        outline: 0;
        background: none;
        color: var(--ap-fg);
        font: inherit;
        font-size: 14.5px;
        padding: 11px 0;
      }
      .acts {
        display: flex;
        gap: 8px;
        margin-top: auto;
        flex-wrap: wrap;
      }
      .mock {
        border-radius: 11px;
        border: 1px solid var(--ap-line);
        background: linear-gradient(180deg, rgba(255, 255, 255, 0.035), rgba(255, 255, 255, 0.01));
        padding: 8px 10px 9px;
        font-size: 11.5px;
        color: var(--ap-dim);
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .mock-bar {
        display: flex;
        gap: 4px;
        margin-bottom: 2px;
      }
      .mock-bar i {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: color-mix(in srgb, var(--ap-fg) 16%, transparent);
      }
      .mock-row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 7px;
        border-radius: 7px;
        background: color-mix(in srgb, var(--ap-fg) 3.5%, transparent);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .mock-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        flex-shrink: 0;
        background: color-mix(in srgb, var(--ap-fg) 30%, transparent);
      }
      .mock-dot.is-gold {
        background: var(--ap-gold);
        box-shadow: 0 0 8px color-mix(in srgb, var(--ap-gold) 60%, transparent);
      }
      .all {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
        gap: 12px;
      }
      .fg {
        padding: 12px 14px;
        border-radius: 14px;
        border: 1px solid var(--ap-line);
        background: color-mix(in srgb, #0d0d10 70%, transparent);
      }
      .fg-h {
        display: flex;
        align-items: center;
        gap: 8px;
        font-weight: 600;
        font-size: 13.5px;
        margin-bottom: 9px;
      }
      .fg-h svg {
        color: var(--ap-gold);
      }
      .everything {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        margin-top: 30px;
        padding: 14px 16px;
        border-radius: 14px;
        border: 1px dashed color-mix(in srgb, var(--ap-gold) 26%, transparent);
      }
      .everything span {
        display: block;
        color: var(--ap-dim);
        font-size: 12.5px;
        margin-top: 2px;
      }
      .everything ib-mode-switch {
        width: 260px;
        flex-shrink: 0;
      }
      @media (max-width: 600px) {
        .all {
          grid-template-columns: 1fr;
        }
        .everything {
          flex-direction: column;
          align-items: stretch;
        }
        .everything ib-mode-switch {
          width: auto;
        }
      }
    `,
  ];
}

const OWNER_SETTINGS: readonly Tab[] = ["logs", "debug", "config"];

@customElement("ib-settings-home")
export class IbSettingsHome extends LitElement {
  render() {
    const owner = moduleById("owner");
    return html`
      <h1>Settings</h1>
      <p class="sub">Four places instead of twelve. Every setting is still here.</p>
      <div class="grid sections" data-testid="settings-sections">
        ${SETTINGS_SECTIONS.map((s) => {
          const tabs = s.tabs.filter((t) => isLandingTab(t) && isTabAvailable(t)) as Tab[];
          return html`<article class="card" data-settings-section=${s.id}>
            <button class="card-h hit" type="button" @click=${() => tabs[0] && openTab(tabs[0])}>
              <span class="badge">${ico(s.icon)}</span>
              <span class="name">${s.label}</span>
              <span class="go">${icons.chevronRight}</span>
            </button>
            <p class="blurb">${s.blurb}</p>
            <div class="links">
              ${tabs.map(
                (t) => html`<button class="link" type="button" data-settings-tab=${t} @click=${() => openTab(t)}>${s.tabLabels[t] ?? featureLabel(t)}</button>`,
              )}
            </div>
          </article>`;
        })}
      </div>
      <div class="foot">
        <span>${owner ? html`${ico(owner.icon)} Logs, debug and raw config moved to <b>${owner.label}</b>:` : nothing}</span>
        <span class="links">
          ${OWNER_SETTINGS.filter((t) => isLandingTab(t)).map(
            (t) => html`<button class="link" type="button" data-settings-tab=${t} @click=${() => openTab(t)}>${featureLabel(t)}</button>`,
          )}
        </span>
      </div>
      <div class="foot">
        <span><b>Simple view</b> — turn off to see every page, plugin and tool in the sidebar.</span>
        <ib-mode-switch></ib-mode-switch>
      </div>
    `;
  }

  static styles = [
    shared,
    css`
      .sections {
        grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
      }
      .hit {
        border: 0;
        background: none;
        padding: 0;
        cursor: pointer;
        text-align: left;
      }
      .go {
        margin-left: auto;
        color: var(--ap-faint);
      }
      .foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
        flex-wrap: wrap;
        margin-top: 18px;
        padding: 12px 16px;
        border-radius: 14px;
        border: 1px solid var(--ap-line);
        color: var(--ap-dim);
        font-size: 13px;
      }
      .foot svg {
        vertical-align: -3px;
        color: var(--ap-gold);
      }
      .foot b {
        color: var(--ap-fg);
      }
      .foot ib-mode-switch {
        width: 260px;
      }
      @media (max-width: 600px) {
        .sections {
          grid-template-columns: 1fr;
        }
        .foot ib-mode-switch {
          width: 100%;
        }
      }
    `,
  ];
}

