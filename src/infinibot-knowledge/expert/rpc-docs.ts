/**
 * Curated one-line descriptions for core RPC groups whose handler file has no
 * leading doc comment. Keyed by group key (handler file stem, or
 * `ns.<first segment>` for methods registered outside server-methods/).
 * Plugin RPC groups are described from their manifest (plugin name +
 * namespace) unless a namespace entry exists here. The knowledge test fails
 * when a NEW group has no description (expert/coverage-baseline.json).
 */
export const RPC_NAMESPACE_DOCS: Record<string, string> = {
  agent: "One agent run: identity, wait for a run to finish, abort a run.",
  agents: "The agent list and agent management (Agents page: create, edit, update agents).",
  "browser-extension":
    "The InfiniBot Chrome extension (browser relay): status, pairing codes, kill switch, per-site permissions, revoke a profile.",
  browser: "Proxy a request to the browser control service (agent browser tool).",
  channels: "Messaging channel status (Telegram, Discord, WhatsApp, …) and channel logout.",
  chat: "The chat surface: history, send, abort a reply, inject messages, transcripts.",
  config:
    "Read and change the gateway configuration: get, JSON schema, set/patch/apply (writes from agents need owner approval; some paths restart the gateway).",
  cron: "Scheduled jobs (Schedule page): list, status, add, update, remove, run now.",
  devices:
    "Paired devices (phones, desktop apps): pairing requests, approve/reject, token rotate/revoke.",
  "exec-approval": "Approve or deny a pending shell-command (exec) approval request.",
  "exec-approvals": "Exec approval policy (allowlists) for the gateway and for connected nodes.",
  "file-transfer": "File transfers between devices/nodes: list, send, pause, resume, cancel.",
  files:
    "The Files page: list, read, write, create folders, delete and rename files in the workspace.",
  fs: "Local filesystem browsing (folder picker) and owner shell exec for the control UI.",
  "launch-panel": "Launch Panel runs (multi-agent launches from the Launch Panel page).",
  logs: "Tail the gateway log (Settings › Logs).",
  "mcp-lifecycle":
    "InfiniBot's own MCP server: status, start/stop/restart, connect info, register it with Claude Code.",
  models: "Model catalogue and the model allowlist used by model pickers.",
  nodes: "Connected nodes (other machines/phones running a node host): pairing, verify, rename.",
  "notion-sync": "Notion sync: setup, push/pull, status, workflow sync.",
  "prompt-templates": "Saved prompt templates: list, get, create, update, delete, search.",
  saas: "InfiniBot Cloud (hosted) account and onboarding: who am I, connectors, WhatsApp onboarding, fleet activity.",
  sessions:
    "Chat sessions: list, preview, resolve, patch, reset, external (MCP/CLI) session announcements.",
  skills: "Skills (Settings › Skills): status, install, update, author and import skills.",
  talk: "Talk mode (continuous voice conversation) on/off.",
  tts: "Text-to-speech: status, enable/disable, providers, convert text to audio.",
  update: "Run the InfiniBot self-update (npm/self-host installs).",
  usage: "Usage and cost totals (Settings › Keys & Usage).",
  voicewake: 'Wake word settings ("hey …" voice trigger).',
  wizard: "The first-run setup wizard (onboarding) steps.",
  "ns.saas":
    "Hosted-workspace network self-test (saas.network.test): checks outbound connectivity.",
  "ns.workspace":
    "Workspace status (workspace.status): what the workspace is and its current state.",
  "ns.health": "Gateway health check.",
  "ns.channels": "Channel status (alias group).",
  "ns.status": "Gateway status summary.",
  "ns.last-heartbeat": "When the agent heartbeat last ran.",
  "ns.set-heartbeats": "Turn the periodic agent heartbeat on/off.",
  "ns.wake": "Wake the agent (run a heartbeat turn now).",
  "ns.system-presence": "Which clients/devices are connected (presence).",
  "ns.system-event": "Post a system event into the agent session.",
  "ns.send": "Send a message out through a channel.",
  "ns.agent": "Start an agent turn.",
  "ns.funnels": "Funnel/landing endpoints exposed by the gateway.",
  "ns.ui": "Control-UI helpers (navigation/state bridges for agents).",
};
