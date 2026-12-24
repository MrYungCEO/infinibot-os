/**
 * The only tmux commands the live view runs: list-sessions and capture-pane.
 * Both are read-only and need no client attached to the session.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { resolveTmuxSocketName } from "../tmux-socket.js";
import type { TmuxSessionRow } from "./sessions.js";

const execFileAsync = promisify(execFile);
const FORMAT = [
  "#{session_name}",
  "#{session_attached}",
  "#{session_created}",
  "#{session_activity}",
  "#{pane_current_command}",
  "#{pane_current_path}",
].join("\t");

/** The socket `tmux` uses when nobody asks for another one. */
export const OTHER_SOCKETS = ["default"];

function socketName(socket: string): string {
  return socket === "own" ? resolveTmuxSocketName() : socket;
}

function socketExists(name: string): boolean {
  const base = process.env.TMUX_TMPDIR || "/tmp";
  const uid = process.getuid?.() ?? os.userInfo().uid;
  return existsSync(path.join(base, `tmux-${uid}`, name));
}

export function parseSessionRows(stdout: string, socket: string): TmuxSessionRow[] {
  const out: TmuxSessionRow[] = [];
  for (const line of stdout.split("\n")) {
    const [name, attached, created, activity, command, ...cwd] = line.split("\t");
    if (!name?.trim()) continue;
    out.push({
      socket,
      name,
      attached: Number(attached) || 0,
      createdAt: (Number(created) || 0) * 1000,
      activityAt: (Number(activity) || 0) * 1000,
      command: command ?? "",
      cwd: cwd.join("\t"),
    });
  }
  return out;
}

/** `null` = tmux could not answer (timeout): the caller keeps its last list. */
export async function listSessions(socket: string): Promise<TmuxSessionRow[] | null> {
  if (process.platform === "win32") return [];
  const name = socketName(socket);
  if (!socketExists(name)) return [];
  try {
    const { stdout } = await execFileAsync("tmux", ["-L", name, "list-sessions", "-F", FORMAT], {
      encoding: "utf8",
      timeout: 4000,
    });
    return parseSessionRows(stdout, socket);
  } catch (err) {
    const e = err as { killed?: boolean; stderr?: string; code?: unknown };
    // "no server running" / "no sessions" is a real, empty answer.
    if (!e.killed && (e.code === 1 || e.code === "ENOENT")) return [];
    return null;
  }
}

export async function captureScreen(
  target: { socket: string; name: string },
  lines = 200,
): Promise<string> {
  const { stdout } = await execFileAsync(
    "tmux",
    // "=name:" matches that session only; a bare name would match by prefix.
    [
      "-L",
      socketName(target.socket),
      "capture-pane",
      "-p",
      "-e",
      "-J",
      "-S",
      `-${lines}`,
      "-t",
      `=${target.name}:`,
    ],
    { encoding: "utf8", timeout: 4000, maxBuffer: 8 * 1024 * 1024 },
  );
  return stdout;
}
