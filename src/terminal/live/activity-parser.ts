/**
 * Turns a coder CLI's machine output (stream-json) into readable live activity:
 * messages, tool calls with their result, file edits, errors. Pure and
 * incremental: feed it log chunks, read back the items that changed.
 *
 *   Claude Code  {type: assistant|user|system|result|tool_progress}
 *   Codex        {type: item.started|item.completed|turn.*}
 *   OpenCode     {type: text|tool_use|step_*|error, part}
 *   Grok Build   {type: text|thought|tool_call|tool_call_update|plan|end}
 *   Gemini CLI   {type: message|tool_use|tool_result|result}
 *
 * Plain text is kept as output. JSON we do not know is dropped, so a tile
 * never turns into a wall of JSON.
 */

import { maskSecrets } from "./mask.js";

export type ActivityKind = "message" | "tool" | "thinking" | "note" | "output" | "error" | "result";
export type ToolGroup = "run" | "read" | "edit" | "search" | "web" | "agent" | "plan" | "tool";

export interface ActivityItem {
  /** Stable position in the stream; an update re-sends the same `n`. */
  n: number;
  kind: ActivityKind;
  at?: number;
  text?: string;
  /** Tool calls only. */
  tool?: string;
  group?: ToolGroup;
  status?: "running" | "done" | "error";
  /** First lines of the tool's result. */
  output?: string;
  added?: number;
  removed?: number;
  /** Seconds the tool has been running (heartbeats). */
  elapsed?: number;
}

const MAX_ITEMS = 240;
const TEXT_MAX = 6000;
const INPUT_MAX = 400;
const OUTPUT_MAX = 900;
const OUTPUT_LINES = 8;
/** A line this long is a pasted image / blob: skipped instead of buffered. */
const MAX_LINE = 4 * 1024 * 1024;

type Obj = Record<string, unknown>;
const RESULT_BLOCK = /<<<RESULT\s*([\s\S]*?)\s*(?:RESULT>>>|$)/;
const obj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Mask first, then cut: a cut token would no longer look like a secret. */
function clean(text: string, max: number): string {
  const t = maskSecrets(text.length > max * 3 ? text.slice(0, max * 3) : text).trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function cleanOutput(text: string): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim()
    .split("\n");
  const head = lines
    .slice(0, OUTPUT_LINES)
    .map((l) => (l.length > 240 ? `${l.slice(0, 239)}…` : l));
  const more = lines.length - head.length;
  return clean(head.join("\n"), OUTPUT_MAX) + (more > 0 ? `\n… ${more} more lines` : "");
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(textOf).filter(Boolean).join("\n");
  const o = obj(content);
  if (o.type === "image") return "[image]";
  return str(o.text) || str(o.output) || ("content" in o ? textOf(o.content) : "");
}

const lineCount = (s: string): number => (s ? s.split("\n").length : 0);

/** `mcp__infinibot__memory_search` → `memory search`; CLI-specific names → one vocabulary. */
export function describeTool(rawName: string): { tool: string; group: ToolGroup } {
  const name = rawName.replace(/^mcp__.+?__/, "");
  const k = name.toLowerCase();
  const mcp = name !== rawName;
  if (!mcp) {
    if (/^(bash|shell|run_shell_command|run_terminal_command|command_execution|exec.*)$/.test(k))
      return { tool: "Run", group: "run" };
    if (
      /^(edit|multiedit|search_replace|replace|patch|apply_patch|file_change|notebookedit)$/.test(k)
    )
      return { tool: "Edit", group: "edit" };
    if (/^(write|write_file|create_file)$/.test(k)) return { tool: "Write", group: "edit" };
    if (/^(read|read_file|read_many_files|notebookread)$/.test(k))
      return { tool: "Read", group: "read" };
    if (
      /^(grep|glob|list|ls|list_dir|list_directory|search_file_content|toolsearch|search_tool)$/.test(
        k,
      )
    )
      return {
        tool: k === "toolsearch" || k === "search_tool" ? "Find tool" : "Search",
        group: "search",
      };
    if (/^(webfetch|web_fetch|websearch|web_search|google_web_search)$/.test(k))
      return { tool: "Web", group: "web" };
    if (/^(task|agent|spawn_subagent)$/.test(k)) return { tool: "Agent", group: "agent" };
    if (/^(todowrite|todo_write|plan|taskcreate|taskupdate|update_plan)$/.test(k))
      return { tool: "Plan", group: "plan" };
  }
  const pretty = name.replace(/[_-]+/g, " ").trim() || "tool";
  return { tool: pretty.charAt(0).toUpperCase() + pretty.slice(1), group: "tool" };
}

function shortPath(p: string): string {
  const parts = p.split("/").filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-3).join("/")}` : p;
}

/** One readable line for a tool's input. Never raw JSON. */
export function describeInput(input: unknown): string {
  if (typeof input === "string") return clean(input, INPUT_MAX);
  const o = obj(input);
  for (const key of ["file_path", "filePath", "path", "notebook_path", "target_file"]) {
    const v = str(o[key]);
    if (v) {
      const pattern = str(o.pattern) || str(o.query);
      return clean(pattern ? `${pattern} in ${shortPath(v)}` : shortPath(v), INPUT_MAX);
    }
  }
  for (const key of ["command", "cmd"]) {
    const v = o[key];
    const cmd = Array.isArray(v) ? v.map(String).join(" ") : str(v);
    if (cmd)
      return clean(
        cmd.replace(/^(?:\/\S+\/)?(?:ba|z)?sh -l?c (['"])([\s\S]*)\1$/, "$2"),
        INPUT_MAX,
      );
  }
  for (const key of [
    "pattern",
    "query",
    "url",
    "description",
    "message",
    "summary",
    "prompt",
    "title",
  ]) {
    const v = str(o[key]);
    if (v) return clean(v.replace(/\s+/g, " "), INPUT_MAX);
  }
  const todos = o.todos ?? o.entries ?? o.plan;
  if (Array.isArray(todos)) return planLine(todos);
  const plain = Object.entries(o).filter(
    ([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean",
  );
  if (plain.length === 1) return clean(String(plain[0][1]), INPUT_MAX);
  return clean(
    plain
      .slice(0, 4)
      .map(([k, v]) => `${k} ${String(v)}`)
      .join(" · "),
    INPUT_MAX,
  );
}

function planLine(entries: unknown[]): string {
  const done = entries.filter((e) => obj(e).status === "completed").length;
  const now = entries.map(obj).find((e) => e.status === "in_progress");
  const label = now ? str(now.content) || str(now.step) || str(now.text) : "";
  return clean(`${done}/${entries.length} done${label ? ` · ${label}` : ""}`, INPUT_MAX);
}

function editCounts(input: unknown): { added?: number; removed?: number } {
  const o = obj(input);
  const edits = Array.isArray(o.edits) ? o.edits.map(obj) : [o];
  let added = 0;
  let removed = 0;
  for (const e of edits) {
    const oldS = str(e.old_string) || str(e.oldString);
    const newS = str(e.new_string) || str(e.newString) || str(e.content);
    added += lineCount(newS);
    removed += lineCount(oldS);
  }
  return added || removed ? { added, removed } : {};
}

export class ActivityParser {
  model: string | null = null;
  cwd: string | null = null;
  /** Bumped on every change; pass it back to `since()` for a delta. */
  cursor = 0;

  private items: Array<{ item: ActivityItem; rev: number }> = [];
  private byTool = new Map<string, number>();
  private nextN = 1;
  private partial = "";
  private skipping = false;
  /** Raw (unmasked) text of the item that is still streaming in deltas. */
  private streaming: { n: number; raw: string } | null = null;

  /** `midFile`: the first line is a fragment because reading started inside the file. */
  constructor(midFile = false) {
    this.skipping = midFile;
  }

  push(chunk: string, now: number = Date.now()): void {
    let from = 0;
    for (;;) {
      const nl = chunk.indexOf("\n", from);
      if (nl === -1) break;
      const line = this.partial + chunk.slice(from, nl);
      this.partial = "";
      from = nl + 1;
      if (this.skipping) {
        this.skipping = false;
        continue;
      }
      this.line(line, now);
    }
    if (this.skipping) return;
    this.partial += chunk.slice(from);
    if (this.partial.length > MAX_LINE) {
      this.partial = "";
      this.skipping = true;
    }
  }

  /** A marker between attempts, shown as a divider. */
  note(text: string, now?: number): void {
    this.add({ kind: "note", text, at: now });
  }

  /** Text the CLI printed on stderr. */
  noteStderr(text: string): void {
    const t = cleanOutput(text);
    if (t) this.add({ kind: "output", text: t });
  }

  since(cursor = 0): ActivityItem[] {
    return this.items.filter((e) => e.rev > cursor).map((e) => e.item);
  }

  private add(item: Omit<ActivityItem, "n">): ActivityItem {
    this.streaming = null;
    const full: ActivityItem = { n: this.nextN++, ...item };
    this.items.push({ item: full, rev: ++this.cursor });
    while (this.items.length > MAX_ITEMS) this.items.shift();
    return full;
  }

  private update(n: number, patch: Partial<ActivityItem>): void {
    const entry = this.items.find((e) => e.item.n === n);
    if (!entry) return;
    entry.item = { ...entry.item, ...patch };
    entry.rev = ++this.cursor;
  }

  private last(): ActivityItem | undefined {
    return this.items[this.items.length - 1]?.item;
  }

  private delta(kind: "message" | "thinking", text: string, at: number): void {
    if (!text) return;
    const last = this.last();
    if (this.streaming && last && last.n === this.streaming.n && last.kind === kind) {
      this.streaming.raw = (this.streaming.raw + text).slice(0, TEXT_MAX * 2);
      this.update(last.n, { text: clean(this.streaming.raw, TEXT_MAX), at });
      return;
    }
    if (!text.trim() && kind === "message") return;
    const item = this.add({ kind, text: clean(text, TEXT_MAX), at });
    this.streaming = { n: item.n, raw: text };
  }

  private message(raw: string, at: number): void {
    // The machine-readable RESULT block every coder run ends with.
    const block = RESULT_BLOCK.exec(raw);
    const t = clean(block ? raw.replace(RESULT_BLOCK, "") : raw, TEXT_MAX);
    if (t) this.add({ kind: "message", text: t, at });
    if (!block) return;
    let summary = "";
    try {
      summary = str(obj(JSON.parse(block[1])).summary);
    } catch {
      /* cut or malformed: the text above is enough */
    }
    if (summary && !t.includes(summary))
      this.add({ kind: "message", text: clean(summary, 1200), at });
  }

  private thinking(at: number, text = ""): void {
    const t = clean(text, 1200);
    const last = this.last();
    if (last?.kind === "thinking") {
      if (t && t !== last.text) this.update(last.n, { text: t, at });
      return;
    }
    this.add({ kind: "thinking", at, ...(t ? { text: t } : {}) });
  }

  private tool(id: string, name: string, input: unknown, at: number): void {
    const known = id ? this.byTool.get(id) : undefined;
    const d = describeTool(name || "tool");
    const text = describeInput(input);
    const counts = d.group === "edit" ? editCounts(input) : {};
    if (known !== undefined) {
      this.update(known, { ...(name ? d : {}), ...(text ? { text } : {}), ...counts });
      return;
    }
    const item = this.add({ kind: "tool", ...d, text, status: "running", at, ...counts });
    if (id) {
      this.byTool.set(id, item.n);
      if (this.byTool.size > MAX_ITEMS * 2) {
        const oldest = this.byTool.keys().next().value;
        if (oldest !== undefined) this.byTool.delete(oldest);
      }
    }
  }

  private toolDone(id: string, output: string, error: boolean): void {
    const n = this.byTool.get(id);
    if (n === undefined) return;
    const item = this.items.find((e) => e.item.n === n)?.item;
    const out = cleanOutput(output);
    // A file's content is noise in a live view; a failed read is not.
    const keep = out && (error || item?.group !== "read");
    this.update(n, { status: error ? "error" : "done", ...(keep ? { output: out } : {}) });
  }

  private error(text: string, at: number): void {
    const t = clean(text, 1200);
    const last = this.last();
    if (t && !(last?.kind === "error" && last.text === t)) this.add({ kind: "error", text: t, at });
  }

  private result(text: string, isError: boolean, at: number): void {
    if (isError) {
      this.error(text || "The CLI ended with an error.", at);
      return;
    }
    // The final message was already shown as a message.
    this.add({ kind: "result", text: "Finished its turn", at });
  }

  private line(raw: string, now: number): void {
    const t = raw.trim();
    if (!t) return;
    if (t[0] !== "{") {
      this.plain(raw);
      return;
    }
    let ev: Obj;
    try {
      ev = obj(JSON.parse(t));
    } catch {
      return; // cut or interleaved JSON
    }
    const stamp =
      typeof ev.timestamp === "string" ? Date.parse(ev.timestamp) : Number(ev.timestamp);
    this.event(ev, Number.isFinite(stamp) && stamp > 0 ? stamp : now);
  }

  private plain(raw: string): void {
    const text = clean(raw.replace(/\s+$/, ""), 600);
    if (!text) return;
    const last = this.last();
    if (last?.kind === "output" && (last.text ?? "").length < 3000) {
      this.update(last.n, { text: `${last.text}\n${text}` });
    } else this.add({ kind: "output", text });
  }

  private event(ev: Obj, at: number): void {
    const type = str(ev.type);
    const message = obj(ev.message);

    switch (type) {
      case "system": {
        if (ev.subtype === "init") {
          this.model = str(ev.model) || this.model;
          this.cwd = str(ev.cwd) || this.cwd;
        } else if (ev.subtype === "thinking_tokens") this.thinking(at);
        else if (ev.subtype === "compact_boundary") this.note("Context compacted", at);
        return;
      }
      case "assistant": {
        if (str(message.model) && message.model !== "<synthetic>") this.model = str(message.model);
        const content = Array.isArray(message.content) ? message.content.map(obj) : [];
        for (const b of content) {
          if (b.type === "text") this.message(str(b.text), at);
          else if (b.type === "thinking") this.thinking(at, str(b.thinking));
          else if (b.type === "tool_use") this.tool(str(b.id), str(b.name), b.input, at);
        }
        return;
      }
      case "user": {
        const content = Array.isArray(message.content) ? message.content.map(obj) : [];
        for (const b of content) {
          if (b.type === "tool_result")
            this.toolDone(str(b.tool_use_id), textOf(b.content), b.is_error === true);
        }
        return;
      }
      case "tool_progress": {
        const id = str(ev.parent_tool_use_id) || str(ev.tool_use_id);
        const n = this.byTool.get(id);
        if (n !== undefined && typeof ev.elapsed_time_seconds === "number")
          this.update(n, { elapsed: Math.round(ev.elapsed_time_seconds) });
        return;
      }
      case "result":
        this.result(
          str(ev.result) || str(ev.error),
          ev.is_error === true || ev.status === "error",
          at,
        );
        return;

      // Codex
      case "item.started":
      case "item.updated":
      case "item.completed":
        this.codexItem(obj(ev.item), type === "item.completed", at);
        return;
      case "turn.completed":
        this.result("", false, at);
        return;
      case "turn.failed":
        this.error(str(obj(ev.error).message) || "The turn failed.", at);
        return;

      // OpenCode / Grok / Gemini share some type names
      case "text": {
        if ("part" in ev) this.message(str(obj(ev.part).text), at);
        else this.delta("message", str(ev.data), at);
        return;
      }
      case "reasoning":
        this.thinking(at, str(obj(ev.part).text));
        return;
      case "thought":
        this.delta("thinking", str(ev.data), at);
        return;
      case "tool_use": {
        if ("part" in ev) {
          const part = obj(ev.part);
          const st = obj(part.state);
          const id = str(part.callID) || str(part.id);
          this.tool(id, str(part.tool), st.input, at);
          if (st.status === "completed") this.toolDone(id, textOf(st.output), false);
          else if (st.status === "error") this.toolDone(id, str(st.error), true);
        } else this.tool(str(ev.tool_id), str(ev.tool_name), ev.parameters, at);
        return;
      }
      case "tool_result":
        this.toolDone(str(ev.tool_id), textOf(ev.output), ev.status === "error");
        return;
      case "tool_call":
        this.tool(str(ev.toolCallId), str(ev.toolName) || str(ev.title), ev.rawInput, at);
        return;
      case "tool_call_update": {
        const id = str(ev.toolCallId);
        if (ev.rawInput) this.tool(id, "", ev.rawInput, at);
        const status = str(ev.status);
        if (status === "completed" || status === "failed")
          this.toolDone(id, textOf(ev.rawOutput) || textOf(ev.content), status === "failed");
        return;
      }
      case "plan": {
        if (Array.isArray(ev.entries))
          this.add({
            kind: "tool",
            tool: "Plan",
            group: "plan",
            status: "done",
            text: planLine(ev.entries),
            at,
          });
        return;
      }
      case "message":
        if (ev.role === "assistant") {
          if (ev.delta === true) this.delta("message", str(ev.content), at);
          else this.message(str(ev.content), at);
        }
        return;
      case "init":
        this.model = str(ev.model) || this.model;
        return;
      case "end":
        this.result("", false, at);
        return;
      case "error":
        this.error(
          str(ev.message) ||
            str(obj(obj(ev.error).data).message) ||
            str(obj(ev.error).message) ||
            "Error",
          at,
        );
        return;
      default:
        return;
    }
  }

  private codexItem(item: Obj, done: boolean, at: number): void {
    const id = str(item.id);
    switch (item.type) {
      case "agent_message":
        if (done) this.message(str(item.text), at);
        return;
      case "reasoning":
        this.thinking(at, str(item.text));
        return;
      case "error":
        this.error(str(item.message), at);
        return;
      case "command_execution":
        this.tool(id, "shell", { command: item.command }, at);
        if (done)
          this.toolDone(
            id,
            str(item.aggregated_output),
            item.status === "failed" || Number(item.exit_code ?? 0) !== 0,
          );
        return;
      case "file_change": {
        const changes = Array.isArray(item.changes) ? item.changes.map(obj) : [];
        const first = changes[0] ? shortPath(str(changes[0].path)) : "";
        this.tool(
          id,
          "edit",
          changes.length > 1 ? `${first} and ${changes.length - 1} more` : first,
          at,
        );
        if (done) this.toolDone(id, "", item.status === "failed");
        return;
      }
      case "mcp_tool_call":
        this.tool(
          id,
          `mcp__${str(item.server) || "server"}__${str(item.tool)}`,
          item.arguments,
          at,
        );
        if (done)
          this.toolDone(
            id,
            textOf(item.result) || str(obj(item.error).message),
            item.status === "failed",
          );
        return;
      case "web_search":
        this.tool(id, "web_search", { query: item.query }, at);
        if (done) this.toolDone(id, "", false);
        return;
      case "todo_list": {
        const entries = (Array.isArray(item.items) ? item.items : []).map((e) => ({
          ...obj(e),
          status: obj(e).completed === true ? "completed" : "pending",
        }));
        this.tool(id, "plan", { todos: entries }, at);
        if (done) this.toolDone(id, "", false);
        return;
      }
      default:
        return;
    }
  }
}
