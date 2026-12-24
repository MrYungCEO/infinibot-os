/**
 * Who a group member is, visually: coding CLIs get their maker's logo
 * (Anthropic / OpenAI / OpenCode / Google / xAI, through <ib-provider-logo>),
 * the default gateway agent gets the InfiniBot mark, other agents keep their
 * avatar or a coloured monogram. No emoji anywhere.
 */
import { css, html, type TemplateResult } from "lit";
import "../../components/provider-logo.js";
import { renderBrandAvatar } from "../../chat/brand-avatar";
import type { GatewayAgentRow } from "../../types";
import { cliMemberSpec, isCliMemberId } from "../../../../../src/shared/group-chat/cli-members.js";
import { agentHue, initials } from "./logic";

export { CLI_MEMBERS, cliMemberSpec, groupPresets, isCliMemberId } from "../../../../../src/shared/group-chat/cli-members.js";

/** Agent ids that show the InfiniBot mark (the gateway's own default agent). */
export function isGatewayDefaultAgent(id: string | undefined, defaultAgentId?: string | null): boolean {
  if (!id) return false;
  return id === (defaultAgentId || "main");
}

export function memberName(id: string, agents: GatewayAgentRow[], fallback?: string): string {
  const cli = cliMemberSpec(id);
  if (cli) return cli.name;
  const row = agents.find((a) => a.id === id);
  return row?.identity?.name || row?.name || fallback || id;
}

/** Secondary line under a member's name ("Anthropic · coding CLI", "InfiniBot agent"). */
export function memberSubtitle(id: string, defaultAgentId?: string | null): string {
  const cli = cliMemberSpec(id);
  if (cli) return `${cli.vendor} · coding CLI`;
  return isGatewayDefaultAgent(id, defaultAgentId) ? "InfiniBot · gateway agent" : `@${id}`;
}

/**
 * Round member avatar. `cls` carries each surface's size class; logos sit on
 * a neutral disc so black/white marks stay legible in light and dark themes.
 */
export function renderMemberAvatar(params: {
  id: string | undefined;
  name: string;
  cls: string;
  agents: GatewayAgentRow[];
  defaultAgentId?: string | null;
  /** Logo size in px (the disc is sized by `cls`). */
  logoSize?: number;
}): TemplateResult {
  const { id, name, cls, agents } = params;
  const cli = cliMemberSpec(id);
  if (cli) {
    return html`<span class="${cls} mi-logo" data-member-logo=${cli.logo} title=${cli.name} aria-hidden="true"
      ><ib-provider-logo provider=${cli.logo} label=${cli.vendor} size=${params.logoSize ?? 18}></ib-provider-logo
    ></span>`;
  }
  // The gateway's own agent IS Infini: it always wears the Infini face (the
  // mobile voice page character), ahead of any uploaded avatar image. A
  // white-labelled brand logo still carries through (renderBrandAvatar).
  // `main` is Infini's canonical id even when agents.list marks no default
  // (the gateway then reports its first agent as the default).
  if (isGatewayDefaultAgent(id, params.defaultAgentId) || id === "main") {
    return html`<span class="${cls} mi-logo mi-logo--brand" data-member-logo="infinibot" aria-hidden="true">${renderBrandAvatar("mi-brand", "")}</span>`;
  }
  const url = id ? agents.find((a) => a.id === id)?.identity?.avatarUrl : null;
  if (url) return html`<img class=${cls} src=${url} alt="" draggable="false" />`;
  return html`<span class=${cls} style="--h:${agentHue(id ?? name)}" aria-hidden="true">${initials(name)}</span>`;
}

/** Shared CSS for logo discs (include in each host's static styles). */
export const memberIdentityCss = css`
  .mi-logo { background: var(--mi-disc, color-mix(in srgb, var(--text, #e8e8e8) 9%, var(--bg-elevated, var(--card, #16181d)))) !important; color: var(--text-strong, var(--text, #fff)); box-sizing: border-box; border: 1px solid color-mix(in srgb, var(--text, #e8e8e8) 14%, transparent); display: inline-grid; place-items: center; overflow: hidden; }
  .mi-logo ib-provider-logo { --sob-fg: var(--text-strong, var(--text, #fff)); width: 60%; height: 60%; max-width: 20px; max-height: 20px; }
  .mi-logo--brand { padding: 0; }
  .mi-logo--brand:has(infini-face) { background: none !important; border-color: transparent; overflow: visible; }
  .mi-logo .mi-brand { width: 100%; height: 100%; object-fit: contain; display: block; }
  .mi-logo .chat-logo-avatar--mark { object-view-box: inset(18% 21% 23% 20.5%); }
`;

export { isCliMemberId as isCliMember };
