import fs from "node:fs";
import path from "node:path";
import { resolveStateDir } from "../config/paths.js";
import { getDirectoryStore } from "../directories/store.js";
import { guardPath } from "../workspace/fs-guard.js";
import { isLocalPeer } from "./server-methods/federation-files.js";
import { setSessionToolCwd } from "../agents/session-tool-cwd.js";

const WORKSPACE_SESSION_RE = /^agent:[^:]+:workspace-(.+)$/i;

/** Workspace (app builder) agent sessions are keyed `agent:coder:workspace-<directoryId>`.
 *  Bind the session's tool cwd to that project directory so exec/read/write run
 *  in the selected project, not the agent's own workspace. Returns the bound dir. */
export function bindWorkspaceSessionCwd(
  sessionKey: string | null | undefined,
  lookup?: (id: string) => { path: string; peerId?: string } | undefined,
  /** A satellite has no directory row for a master-owned workspace: the master
   *  sends the folder with chat.send and it is bound here (path-guarded). */
  explicitCwd?: string,
): string | undefined {
  const m = WORKSPACE_SESSION_RE.exec((sessionKey ?? "").trim());
  if (!m) return undefined;
  try {
    const entry = lookup ? lookup(m[1]!) : getDirectoryStore(resolveStateDir()).get(m[1]!);
    let target: string | undefined;
    if (entry) {
      if (entry.peerId && !isLocalPeer(entry.peerId)) return undefined;
      target = entry.path;
    } else if (explicitCwd) {
      target = guardPath(explicitCwd);
    }
    if (!target) return undefined;
    const dir = path.resolve(target);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return undefined;
    setSessionToolCwd(sessionKey!, dir);
    return dir;
  } catch {
    return undefined;
  }
}
