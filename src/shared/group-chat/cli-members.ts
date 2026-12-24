/**
 * Coding-CLI members of an agent group chat (gateway + control UI).
 *
 * Besides gateway agents, a group can seat the coding CLIs the chat composer
 * already drives (Claude Code, Codex, OpenCode, Gemini CLI, Grok Build). Their
 * member ids carry a `cli-` prefix so they never collide with agent ids; a CLI
 * member's turn runs through the same runner as `chat.cli.send`
 * (gateway/cli-chat/runner.ts), in the group's working directory, resuming
 * that member's own CLI session (stored in GroupChatMeta.cliSessions).
 */

export type CliMemberBackend = "claude-code" | "codex" | "opencode" | "gemini" | "grok";

export type CliMemberSpec = {
  id: string;
  backend: CliMemberBackend;
  name: string;
  /** Maker shown under the name. */
  vendor: string;
  /** Key for <ib-provider-logo> (lib/provider-logos.ts). */
  logo: string;
};

export const CLI_MEMBER_PREFIX = "cli-";

export const CLI_MEMBERS: readonly CliMemberSpec[] = [
  {
    id: "cli-claude",
    backend: "claude-code",
    name: "Claude Code",
    vendor: "Anthropic",
    logo: "claude",
  },
  { id: "cli-codex", backend: "codex", name: "Codex", vendor: "OpenAI", logo: "openai" },
  {
    id: "cli-opencode",
    backend: "opencode",
    name: "OpenCode",
    vendor: "OpenCode",
    logo: "opencode",
  },
  { id: "cli-gemini", backend: "gemini", name: "Gemini CLI", vendor: "Google", logo: "gemini" },
  { id: "cli-grok", backend: "grok", name: "Grok Build", vendor: "xAI", logo: "grok" },
];

export function isCliMemberId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith(CLI_MEMBER_PREFIX);
}

export function cliMemberSpec(id: string | null | undefined): CliMemberSpec | null {
  if (!isCliMemberId(id)) return null;
  return CLI_MEMBERS.find((m) => m.id === id) ?? null;
}

/** Member id for a backend ("codex" → "cli-codex"). */
export function cliMemberIdFor(backend: string): string | null {
  return CLI_MEMBERS.find((m) => m.backend === backend)?.id ?? null;
}

/** One-tap starting rosters for the "New group chat" picker. */
export type GroupPreset = { id: string; label: string; members: string[] };

export function groupPresets(defaultAgentId?: string | null): GroupPreset[] {
  const presets: GroupPreset[] = [
    { id: "claude-codex", label: "Claude + Codex", members: ["cli-claude", "cli-codex"] },
    {
      id: "claude-codex-gemini",
      label: "Claude + Codex + Gemini",
      members: ["cli-claude", "cli-codex", "cli-gemini"],
    },
  ];
  if (defaultAgentId) {
    presets.push({
      id: "infinibot-claude-codex",
      label: "InfiniBot + Claude + Codex",
      members: [defaultAgentId, "cli-claude", "cli-codex"],
    });
  }
  presets.push({ id: "all-clis", label: "All CLIs", members: CLI_MEMBERS.map((m) => m.id) });
  return presets;
}
