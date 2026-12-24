/** Session-file fixtures for the CLI session index tests (trimmed real formats). */

const j = (o: unknown) => JSON.stringify(o);

// Trimmed from real Claude Code 2.1.x session files.
export const CLAUDE_FIXTURE = [
  j({
    type: "queue-operation",
    operation: "enqueue",
    timestamp: "2026-11-02T11:03:16.512Z",
    sessionId: "S",
    content: "x",
  }),
  j({
    parentUuid: null,
    isSidechain: false,
    attachment: { type: "hook_success" },
    type: "attachment",
    uuid: "a0",
    timestamp: "2026-11-02T11:03:15.587Z",
  }),
  j({
    parentUuid: "a0",
    isSidechain: false,
    type: "user",
    message: {
      role: "user",
      content: "<system-reminder>ignore me</system-reminder>Fix the login bug in auth.ts",
    },
    uuid: "u1",
    timestamp: "2026-11-02T11:03:16.000Z",
    cwd: "/work/app",
    sessionId: "S",
    gitBranch: "main",
    entrypoint: "cli",
  }),
  j({ type: "api-request", sessionId: "S", params: { model: "claude-opus-5-5" } }),
  j({
    parentUuid: "u1",
    isSidechain: false,
    message: {
      model: "claude-opus-5-5",
      id: "msg1",
      type: "message",
      role: "assistant",
      content: [{ type: "thinking", thinking: "" }],
    },
    type: "assistant",
    uuid: "a1",
    timestamp: "2026-11-02T11:03:18.000Z",
  }),
  j({
    parentUuid: "a1",
    isSidechain: false,
    message: {
      model: "claude-opus-5-5",
      id: "msg1",
      role: "assistant",
      content: [{ type: "text", text: "Looking at auth.ts." }],
    },
    type: "assistant",
    uuid: "a2",
    timestamp: "2026-11-02T11:03:19.000Z",
  }),
  j({
    parentUuid: "a2",
    isSidechain: false,
    message: {
      model: "claude-opus-5-5",
      id: "msg1",
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "toolu_1",
          name: "Bash",
          input: { command: "grep -n login auth.ts" },
        },
      ],
    },
    type: "assistant",
    uuid: "a3",
    timestamp: "2026-11-02T11:03:20.000Z",
  }),
  j({
    parentUuid: "a3",
    isSidechain: false,
    type: "user",
    message: {
      role: "user",
      content: [
        {
          tool_use_id: "toolu_1",
          type: "tool_result",
          content: "12: function login() {",
          is_error: false,
        },
      ],
    },
    uuid: "u2",
    timestamp: "2026-11-02T11:03:21.000Z",
  }),
  j({
    isSidechain: true,
    type: "user",
    message: { role: "user", content: "subagent prompt" },
    uuid: "s1",
  }),
  j({
    parentUuid: "u2",
    isSidechain: false,
    message: {
      model: "claude-opus-5-5",
      id: "msg2",
      role: "assistant",
      content: [{ type: "text", text: "Fixed: the token check was inverted." }],
    },
    type: "assistant",
    uuid: "a4",
    timestamp: "2026-11-02T11:03:30.000Z",
  }),
  j({ type: "ai-title", aiTitle: "Fix login bug", sessionId: "S" }),
  j({
    type: "user",
    isMeta: true,
    message: { role: "user", content: "<local-command-caveat>Caveat</local-command-caveat>" },
    uuid: "m1",
  }),
  j({
    type: "user",
    isSidechain: false,
    message: {
      role: "user",
      content:
        "<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>",
    },
    uuid: "u3",
    timestamp: "2026-11-02T11:04:00.000Z",
  }),
  j({
    type: "user",
    isSidechain: false,
    message: { role: "user", content: "<local-command-stdout>Compacted</local-command-stdout>" },
    uuid: "u4",
  }),
  j({ type: "last-prompt", lastPrompt: "/compact", sessionId: "S" }),
];

// Trimmed from real Codex 0.160 rollouts.
export const CODEX_FIXTURE = [
  j({
    timestamp: "2026-10-26T06:08:43.933Z",
    type: "session_meta",
    payload: {
      id: "019e-codex",
      session_id: "019e-codex",
      timestamp: "2026-10-26T06:08:43.646Z",
      cwd: "/work/api",
      originator: "codex_cli_rs",
      cli_version: "0.160.0",
      source: "cli",
      base_instructions: { text: "You are Codex" },
    },
  }),
  j({
    timestamp: "2026-10-26T06:08:47.504Z",
    type: "response_item",
    payload: {
      type: "message",
      role: "developer",
      content: [
        { type: "input_text", text: "<permissions instructions>…</permissions instructions>" },
      ],
    },
  }),
  j({
    timestamp: "2026-10-26T06:08:47.505Z",
    type: "response_item",
    payload: {
      type: "message",
      role: "user",
      content: [
        {
          type: "input_text",
          text: "<environment_context>\n  <cwd>/work/api</cwd>\n</environment_context>",
        },
      ],
    },
  }),
  j({
    timestamp: "2026-10-26T06:08:47.507Z",
    type: "turn_context",
    payload: { cwd: "/work/api", model: "gpt-5.6-sol" },
  }),
  j({
    timestamp: "2026-10-26T06:08:47.600Z",
    type: "response_item",
    payload: {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: "Add a /health route" }],
    },
  }),
  j({
    timestamp: "2026-10-26T06:08:52.308Z",
    type: "response_item",
    payload: { type: "reasoning", summary: [], encrypted_content: "gAAA" },
  }),
  j({
    timestamp: "2026-10-26T06:08:53.557Z",
    type: "response_item",
    payload: {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "Adding the route." }],
    },
  }),
  j({
    timestamp: "2026-10-26T06:08:54.450Z",
    type: "response_item",
    payload: {
      type: "function_call",
      name: "exec_command",
      arguments: j({ cmd: "rg health src" }),
      call_id: "call_1",
    },
  }),
  j({
    timestamp: "2026-10-26T06:08:54.544Z",
    type: "response_item",
    payload: {
      type: "function_call_output",
      call_id: "call_1",
      output: j({ output: "src/app.ts:3", metadata: { exit_code: 0 } }),
    },
  }),
  j({
    timestamp: "2026-10-26T06:08:55.000Z",
    type: "response_item",
    payload: {
      type: "custom_tool_call",
      name: "apply_patch",
      input: "*** Begin Patch",
      call_id: "call_2",
    },
  }),
  j({
    timestamp: "2026-10-26T06:08:55.100Z",
    type: "response_item",
    payload: {
      type: "custom_tool_call_output",
      call_id: "call_2",
      output: [{ type: "input_text", text: "Done!" }],
    },
  }),
  j({
    timestamp: "2026-10-26T06:09:00.000Z",
    type: "event_msg",
    payload: { type: "task_complete", last_agent_message: "Added." },
  }),
  j({
    timestamp: "2026-10-26T06:10:00.000Z",
    type: "response_item",
    payload: {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: "now with gpt-x" }],
    },
  }),
  j({
    timestamp: "2026-10-26T06:10:02.000Z",
    type: "event_msg",
    payload: {
      type: "task_complete",
      last_agent_message: null,
      error: {
        message: j({
          type: "error",
          status: 400,
          error: { message: "The 'gpt-x' model is not supported." },
        }),
      },
    },
  }),
];
