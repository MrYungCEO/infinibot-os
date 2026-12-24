/**
 * Per-turn Codex launch plan for the ChatGPT (Codex CLI) brain: which model
 * to run (valid for the signed-in account) and the `-c` config overrides for
 * this turn (image routing). Used by both chat paths:
 *   - agent route (CLI routing / onboarding brain) → agents/cli-runner.ts
 *   - chat CLI mode + group chat members           → gateway/cli-chat/runner.ts
 *
 * Done through launch flags only; Codex's own files and system skills are
 * never edited.
 */

import {
  codexConfigHasMcpServer,
  codexNativeImageAvailable,
  readCodexAccount,
  readCodexConfigModel,
  readCodexModels,
  resolveCodexModel,
  type CodexAccount,
  type CodexFiles,
  type CodexModel,
} from "./codex-account.js";
import {
  cliImageGuidance,
  grokNativeImageAvailable,
  grokSignedIn,
  isImageRequest,
  mentionsFlyPic,
  tomlString,
  type CliImageBrain,
} from "./image-intent.js";

export type CodexTurnPlan = {
  /** --model value (null = Codex's own default, already known to be valid). */
  model: string | null;
  /** Shown to the user when the model was swapped. */
  modelNote?: string;
  /** `-c key=value` pairs (flattened: ["-c", "k=v", …]). */
  configArgs: string[];
  image: { request: boolean; nativeAvailable: boolean; reason?: string };
  account: CodexAccount;
  models: CodexModel[];
};

export function planCodexTurn(params: {
  prompt: string;
  requestedModel?: string | null;
  /** InfiniBot injects its own `mcp_servers.infinibot.*` this turn (agent route). */
  infinibotInjected?: boolean;
  files?: CodexFiles;
  /** Test seam: is the Grok brain able to make images (alternative to offer)? */
  grokCanMakeImages?: () => boolean;
}): CodexTurnPlan {
  const account = readCodexAccount(params.files);
  const models = readCodexModels(params.files);
  const resolved = resolveCodexModel({
    requested: params.requestedModel,
    account,
    models,
    configModel: readCodexConfigModel(params.files),
  });
  const configArgs: string[] = [];
  const request = isImageRequest(params.prompt);
  const native = codexNativeImageAvailable(account);
  if (request) {
    const wantsFlyPic = mentionsFlyPic(params.prompt);
    const grokOk =
      params.grokCanMakeImages ?? (() => grokSignedIn() && grokNativeImageAvailable().available);
    const alternatives: CliImageBrain[] = !native.available && grokOk() ? ["grok"] : [];
    configArgs.push(
      "-c",
      `developer_instructions=${tomlString(
        cliImageGuidance({
          brain: "codex",
          available: native.available,
          reason: native.reason,
          wantsFlyPic,
          alternatives,
        }),
      )}`,
    );
    if (!wantsFlyPic) {
      // The user's own FlyPic MCP server (auto-approved generate_image) and
      // InfiniBot's flypic_generate_image pulled image turns away from the
      // built-in tool and into a paid / out-of-credit service.
      if (codexConfigHasMcpServer("flypic", params.files)) {
        configArgs.push("-c", "mcp_servers.flypic.enabled=false");
      }
      if (params.infinibotInjected || codexConfigHasMcpServer("infinibot", params.files)) {
        configArgs.push("-c", 'mcp_servers.infinibot.disabled_tools=["flypic_generate_image"]');
      }
    }
  }
  return {
    model: resolved.model,
    ...(resolved.note ? { modelNote: resolved.note } : {}),
    configArgs,
    image: {
      request,
      nativeAvailable: native.available,
      ...(native.reason ? { reason: native.reason } : {}),
    },
    account,
    models,
  };
}

/** Same idea for Grok Build: guidance only (its image tool is a normal built-in). */
export function grokImageGuidance(
  prompt: string,
  opts?: { codexCanMakeImages?: () => boolean },
): string | null {
  if (!isImageRequest(prompt)) return null;
  const native = grokNativeImageAvailable();
  const codexOk =
    opts?.codexCanMakeImages ?? (() => codexNativeImageAvailable(readCodexAccount()).available);
  return cliImageGuidance({
    brain: "grok",
    available: native.available,
    reason: native.reason,
    wantsFlyPic: mentionsFlyPic(prompt),
    alternatives: !native.available && codexOk() ? ["codex"] : [],
  });
}
