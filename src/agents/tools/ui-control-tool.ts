/**
 * ui_control — single agent tool that drives the InfiniBot browser UI in
 * real time.
 *
 * Verbs:
 *   list_views   — enumerate all registered views, with descriptions and
 *                  the actions each view accepts. The agent should call
 *                  this once per session to learn the UI surface.
 *   get_state    — read the current observable state of one view.
 *   dispatch     — execute an action against a view. Action shapes are
 *                  view-specific; consult list_views first.
 *   list_tabs    — enumerate visible UI tabs across addressable clients.
 *   set_label    — set the user-visible label for a UI tab pill.
 *   focus_tab    — focus a specific UI tab/window.
 *   navigate / highlight / clear_highlight / guide / back / open_panel /
 *   open_modal / find_targets / list_targets
 *                — universal navigation + live highlighting over the UI
 *                  target registry (src/ui-targets, src/gateway/ui-guide.ts).
 *                  Delivered to the user's own active tab only.
 *
 * Local routing happens in-process; pass `node` to route the same action to
 * another federation node through ui_control.invoke.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { Type } from "@sinclair/typebox";

import { resolveStateDir } from "../../config/paths.js";

import { invokeUIControlAction } from "../../gateway/server-methods/ui-control.js";
import { GUIDE_ACTIONS } from "../../gateway/ui-guide.js";
import { isKgPageTarget, isKgViewName } from "../../knowledge-graph/kg-view.js";
import { stringEnum } from "../schema/typebox.js";
import { type AnyAgentTool, imageResult, jsonResult } from "./common.js";
import { OVERLAY_ACTIONS, handleOverlayAction, isOverlayAction } from "./ui-control-overlay.js";
import { coerceString } from "../../shared/text/coerce.js";

const UIControlSchema = Type.Object({
  action: stringEnum([
    "list_views",
    "list_clients",
    "list_tabs",
    "set_label",
    "focus_tab",
    "click_text",
    "open_by_name",
    "get_state",
    "dispatch",
    "list_nodes",
    "list_windows",
    "screenshot",
    "window_state",
    "mirror",
    "capabilities",
    "audit",
    ...GUIDE_ACTIONS,
    ...OVERLAY_ACTIONS,
  ]),
  target: Type.Optional(
    Type.String({
      description:
        "navigate/highlight/open_panel: a UI target id from the registry (e.g. 'plugin:solatrix/settings/agent-access', 'control:solatrix/agent-access/mode', 'page:plugins', 'control:topbar/chat', 'nav:sidebar/mesh', 'setup-check:models'), a tab id ('apikeys'), or a route ('/setup?view=coders').",
    }),
  ),
  query: Type.Optional(
    Type.String({
      description:
        "navigate/highlight/find_targets: the user's own words when you don't know the id ('where do I turn on solatrix trading'). Resolved with a confidence; ambiguous → candidates come back instead of a guess.",
    }),
  ),
  text: Type.Optional(
    Type.String({
      description:
        "highlight: the callout shown next to the element, in your voice ('Set this to Read-only').",
    }),
  ),
  style: Type.Optional(
    stringEnum(["pulse", "spotlight", "outline", "arrow"], {
      description:
        "highlight: pulse (default, glowing ring), spotlight (dims the rest), outline (quiet), arrow (bouncing pointer).",
    }),
  ),
  durationMs: Type.Optional(
    Type.Number({
      description:
        "highlight: auto-dismiss after this many ms (default 20000; 0 = until the user dismisses).",
    }),
  ),
  steps: Type.Optional(
    Type.Array(
      Type.Object(
        {
          target: Type.Optional(Type.String()),
          query: Type.Optional(Type.String()),
          route: Type.Optional(Type.String()),
          text: Type.Optional(Type.String()),
          title: Type.Optional(Type.String()),
          style: Type.Optional(stringEnum(["pulse", "spotlight", "outline", "arrow"])),
          advance: Type.Optional(
            stringEnum(["next", "click", "auto"], {
              description:
                "next (user presses Next, default) · click (advances when the user clicks the highlighted control) · auto (after durationMs).",
            }),
          ),
          durationMs: Type.Optional(Type.Number()),
        },
        { additionalProperties: false },
      ),
      { description: "guide: ordered walkthrough steps (max 12)." },
    ),
  ),
  scope: Type.Optional(
    stringEnum(["active", "all"], {
      description:
        "'active' (default) = only the tab the user is chatting from / using; 'all' = every open tab of this user (only when they ask). Applies to dispatch/get_state/list_views and navigation/guide actions.",
    }),
  ),
  node: Type.Optional(
    Type.String({
      description:
        "Federation node that owns the target window: a node id or its name (e.g. 'laptop', 'master'). Omit for this node. Every action (navigate, dispatch, get_state, screenshot, focus_tab…) is forwarded there and answers exactly as it would locally. 'all' with list_tabs = every node.",
    }),
  ),
  source: Type.Optional(
    Type.Object(
      {
        node: Type.Optional(
          Type.String({ description: "Node of the screen to show (omit = this node)." }),
        ),
        tab: Type.String({ description: "Window codename/label of the screen to show." }),
      },
      {
        description:
          "mirror: which screen to display. The window chosen by node+tab gets a live view of source.node/source.tab.",
      },
    ),
  ),
  view: Type.Optional(
    Type.String({ description: "View name (snake_case). Required for get_state and dispatch." }),
  ),
  op: Type.Optional(
    Type.String({
      description:
        "Specific action to dispatch (e.g. 'select_card', 'send_message', 'open_modal'). Required for dispatch. Run list_views first to discover the actions each view supports.",
    }),
  ),
  args: Type.Optional(
    Type.Object({}, { additionalProperties: true, description: "Action arguments (object)." }),
  ),
  timeoutMs: Type.Optional(
    Type.Number({ description: "Override the default 10s wait for the browser response." }),
  ),
  instanceId: Type.Optional(
    Type.String({
      description:
        "Target a browser tab by client instance id (UUID from list_clients). If duplicated tabs share the id, the focused/most-recently-used match is selected; prefer connId for an exact tab.",
    }),
  ),
  connId: Type.Optional(
    Type.String({
      description:
        "Target a specific browser tab by WebSocket connection id from list_tabs/list_clients.",
    }),
  ),
  tab: Type.Optional(
    Type.String({
      description:
        "Voice-friendly window handle: a codename like 'Alpha', 'Romeo-2' (unique per window, shown as '[Alpha] InfiniBot — …' in its title bar), a custom tab label, or 'monitor:<name>' for the window on that monitor (list_tabs shows each tab's monitor).",
    }),
  ),
  label: Type.Optional(
    Type.String({
      description: "User-visible label for action='set_label'. Empty labels are rejected.",
    }),
  ),
  routing: Type.Optional(
    stringEnum(["first", "active"], {
      description:
        "'active' (default) targets the tab bound to this chat session, then the focused/most-recently-used tab. 'first' targets only the first connected tab. Use tab/connId for an exact tab, or scope='all' only when the user explicitly wants every tab changed.",
    }),
  ),
});

export function createUIControlTool(opts: { agentSessionKey?: string } = {}): AnyAgentTool {
  return {
    label: "UI Control",
    name: "ui_control",
    description: [
      "Drive the InfiniBot browser UI in real time. The browser registers per-view controllers on a UIControlBus; this tool sends RPC over the gateway and returns structured responses.",
      "SIMPLEST: action='click_text' { query:'New document', tab? } clicks any visible control by its label on any page (doc rows, graph labels, project tabs like 'Spec'). action='open_by_name' { query:'Clothing Brand AI OS: Project Spec', tab:'Romeo', args:{ kind:'document'|'project'|'workflow', section?:'spec' } } opens the item in that window and brings that exact window to the front. The answer's routingNote names the window (connId + [Codename] + title) — if two windows show the same name, the one the owner is looking at wins.",
      "FIRST CHOICE — CLICK / OPEN ANYTHING ON SCREEN (works on every page, no per-view knowledge needed; NEVER use screenshots + pixel clicks or hyprland_input for the InfiniBot UI):",
      "  • Click by label: { action:'dispatch', view:'page', op:'click', args:{ text:'New document' } } — buttons, links, tabs, tree/list rows (a document title in the Documents list), menu items, icon buttons by aria-label/title, inside shadow DOM. Also op:'double_click', 'hover', 'scroll_into_view', 'press' {key:'Escape'|'Enter'|'Ctrl+K'}, 'type' {text:'Search', value:'…', submit?}, 'select' {text:'Model', option:'…'} or {text:'Enabled', checked:true}.",
      "  • Not sure what is on screen? op:'get_visible_text' → compact accessible tree with a [ref] per control (cheaper and more exact than a screenshot); op:'find_elements' {text?, role?} → matches with refs. Then op:'click' {ref:'e12'}.",
      "  • code AMBIGUOUS → pick from `candidates` and retry with {ref} (or index / role / within:'<dialog or panel title>'). code HUMAN_ONLY → payments, deletes, secrets/password fields and live-trade confirms are the user's to click: tell them what to press. code NOT_FOUND → get_visible_text, or navigate first.",
      "  • Open a document: { view:'notes', op:'open_document', args:{ title:'Q4 plan' } } (or {id} from create_doc / doc_search, or {path:'Folder / Doc'}) — one call switches to Documents and opens it, including docs created seconds ago. Open a project tab: { view:'kanban', op:'open_project_page', args:{ projectId, tab:'spec'|'notes'|'tasks'|'files' } }. Links that open items: /notes?doc=<id>, /projects?project=<id>&tab=spec.",
      "Workflow:",
      "  1. action='list_views' AT THE START OF EVERY TASK. The action set evolves — older list_views answers from earlier in this conversation are stale and missing newer verbs (open_by_name, find_*, run_by_name, spawn_session, etc.). Do NOT rely on memory; re-list_views before deciding what a view can do.",
      "  2. action='get_state' { view } to read what the user is currently looking at (selected items, open modals, loaded data).",
      "  3. action='dispatch' { view, op, args } to take an action — open a modal, send a message, move a card, switch tabs, fill a form.",
      "  4. action='list_tabs' lists user-visible UI tab pills. action='set_label' changes a pill label. action='focus_tab' focuses a tab.",
      "If a dispatch returns `unknown action: X`, that does NOT mean the view doesn't support X — it may mean the *responding* browser tab is running an older bundle. Call list_views again to get the authoritative action list, then retry.",
      "Pass timeoutMs to override the default 10s wait.",
      "FEDERATION (other devices) — every window is addressed as node + tab, e.g. node='laptop', tab='Foxtrot' (or tab='laptop/Foxtrot'):",
      "  • action='list_windows' → every window on every connected node (node, nodeName, codename/label, route, focused, lastSeenAt) plus per-node online/version/latencyMs. action='list_nodes' → just the nodes.",
      "  • Any action with node set runs on that node exactly as locally: { action:'navigate', node:'laptop', tab:'Foxtrot', route:'/research' }, { action:'dispatch', node:'laptop', tab:'Foxtrot', view:'grid', op:'list_panels' }, { action:'get_state', node:'laptop', view:'whiteboard' }.",
      "  • action='screenshot' { node?, tab? } → the window's current screen as an image (saved to a file). action='window_state' → its route/title/size.",
      "  • action='mirror' { node, tab, source:{ node, tab } } shows source's screen live inside node/tab (e.g. show the master's Research page on the laptop's Foxtrot window).",
      "  • code NODE_UPDATE_REQUIRED → that node runs an older build; tell the user and offer `update` (federation.node.update) — never run it without their go-ahead. NODE_UNREACHABLE → the node is offline.",
      "MULTI-MONITOR TARGETING (in priority order):",
      "  • tab='Alpha' — voice-friendly handle. Every connected InfiniBot tab is auto-assigned a NATO phonetic codename (Alpha, Bravo, Charlie...) visible in its window title bar and in list_tabs. Codenames are unique per window and never change while it stays open; a second window that would collide gets 'Alpha-2'. User says \"open notes on Bravo\" → tab='Bravo'.",
      "  • tab='monitor:DP-1' — the InfiniBot window on that monitor (list_tabs shows `monitor` per tab when the desktop can tell). A tab's custom label (set_label) also works as tab.",
      '  • routing=\'active\' (the default) — target the tab bound to this chat session, then the focused/most-recently-used tab. Best when the user implies "this screen" / "the page I\'m looking at" without naming a tab.',
      "  • instanceId='<uuid>' — explicit raw UUID from list_clients. Use when you've already resolved the target programmatically.",
      "  • with none of the above, exactly one active tab is selected. Ordinary dispatches such as nav.switch_tab and nav.open_page never mirror across tabs unless scope='all' is explicit.",
      "If no browser is connected, the tool returns ok=false with a clear message — open the InfiniBot web UI to enable agent-driven UI control.",
      'Grid panels: dispatch { view: "grid", op: "list_panels"|"refresh_panel"|"scroll_panel"|"focus_panel"|"add_panel"|"remove_panel"|"edit_in_panel"|"get_panel_state"|"list_voice_panels"|"set_voice_injection_mode" } — run list_views first to see the full per-op args.',
      "KNOWLEDGE GRAPH (view 'knowledge-graph', alias 'knowledge_graph'; page Memory › Knowledge graph). Nodes are plain names or ids. One call from any page (the gateway opens the graph if needed): { action:'dispatch', view:'knowledge-graph', op:'highlight_node', args:{ node:'InfiniBot', hops?:1-3 } } → animated glow + connected edges. Also: focus/zoom_to {node}, select, clear_highlight, search {query}, filter {kinds|hide|show}, group {mode}, toggle_hulls {on?}, expand/collapse {node}, show_path {from,to}, add_node {kind,label,linkTo?}, edit_node {node,label?,kind?,tags?,notes?}, delete_node {node,confirm?}, link/edit_edge/unlink {from,to,label?}, layout_reset, fit, screenshot. get_state { view:'knowledge-graph' } → nodes, edges, selected, highlight, filters, groups, zoom. highlight_text { args:{ query:'InfiniBot' } } on the graph page glows that node (pass args.view:'knowledge-graph' to force it). If the page isn't mounted list_views reports it under onDemandViews.",
      "",
      "SHOWING THE USER WHERE THINGS ARE (use these instead of describing click-paths from memory — never invent menus like 'gear → Settings'):",
      "  • action='find_targets' { query:'where do I add an API key' } → ranked UI targets (id, title, route, available). action='list_targets' { args:{ kind?, plugin?, prefix? } } lists the registry.",
      "  • action='navigate' { target | query | route } opens the exact page / host sub-tab / plugin page / settings section / modal and reports the final route. Example: { action:'navigate', target:'plugin:solatrix/settings/agent-access' }.",
      "  • action='highlight' { target | query, text, style? } reveals the element (navigating, opening sub-tabs/sections/modals as needed) and draws a live gold highlight with a callout carrying your name. Example: { action:'highlight', target:'control:solatrix/agent-access/mode', text:'Set this to Read-only' }. Example: { action:'highlight', query:'chart source switch', text:'Switch the data source here', style:'arrow' }.",
      "  • action='guide' { steps:[…], title? } runs a multi-step walkthrough the user advances (advance:'click' moves on when they click the highlighted control). Example (add an API key): steps:[{ target:'control:apikeys/add', text:'Click + Add Key', advance:'click' }, { target:'control:apikeys/dialog/provider', text:'Pick your provider' }, { target:'control:apikeys/dialog/key', text:'Paste the key, then Save' }].",
      "  • action='clear_highlight' removes it; action='back' goes back; action='open_panel'/'open_modal' { target|query } opens modals (modal:chat, modal:approvals, modal:chart, modal:launchpad, modal:learn).",
      "  • Results: ok=false code AMBIGUOUS_TARGET → ask the user which of `candidates` they mean (or pick one) and retry with target=<id>. code TARGET_UNAVAILABLE → relay `error`; `fixTarget` is where to fix it (e.g. plugin:solatrix/enable) — offer a guide: step 1 fixTarget, step 2 the original target.",
      "  • Delivery: goes to the user you're talking to — the tab bound to this chat session, else their most recently active tab. Never every tab (pass scope:'all' only if asked). Works the same from voice, Telegram, sub-agents and MCP.",
      "  • After it succeeds, tell the user briefly what you opened/highlighted (resolved.title) — the highlight is already on their screen.",
    ].join(" "),
    parameters: UIControlSchema,
    execute: async (_id, args) => {
      const params = args as Record<string, unknown>;
      try {
        // clear_highlight clears both kinds: overlay-card text highlights
        // (args.id) and the live element highlight / running guide.
        if (params.action === "clear_highlight") {
          const overlay = handleOverlayAction("clear_highlight", params.args);
          const ui = await invokeUIControlAction({
            ...params,
            sessionKey: opts.agentSessionKey,
          } as Record<string, unknown>);
          return jsonResult({
            ...ui,
            ok: ui.ok !== false || overlay.ok === true,
            overlayCleared: overlay.ok === true,
          });
        }
        // highlight_text on the knowledge graph: graph nodes are canvas-drawn,
        // so DOM text search can't find them — glow the node instead.
        if (params.action === "highlight_text") {
          const kg = await highlightOnKnowledgeGraph(params, opts.agentSessionKey);
          if (kg) return jsonResult(kg);
        }
        // Overlay verbs (spawn_overlay, highlight_text, …) run against the
        // in-process overlay router rather than the browser UIControlBus.
        if (isOverlayAction(params.action)) {
          return jsonResult(handleOverlayAction(params.action, params.args));
        }
        const result = await invokeUIControlAction({ ...params, sessionKey: opts.agentSessionKey });
        if (params.action === "screenshot") return await screenshotResult(result);
        if (params.action === "dispatch" && isKgViewName(params.view) && params.op === "screenshot")
          return await screenshotResult(result);
        return jsonResult(result);
      } catch (err: unknown) {
        const e = err as { code?: string; message?: string };
        return jsonResult({
          ok: false,
          error: e?.message ?? String(err),
          code: e?.code,
          action: typeof params.action === "string" ? params.action : undefined,
        });
      }
    },
  };
}

/**
 * Screenshots come back as a data URL; save them under the state dir and hand
 * the model the image (plus the path) instead of a megabyte of base64 text.
 */
/**
 * `highlight_text {query}` → knowledge-graph node glow when the user's tab is
 * on the graph page (or args.view / args.target names it). Returns null to
 * fall through to the DOM text highlighter.
 */
export async function highlightOnKnowledgeGraph(
  params: Record<string, unknown>,
  sessionKey: string | undefined,
  invoke: (p: Record<string, unknown>) => Promise<Record<string, unknown>> = (p) =>
    invokeUIControlAction(p as never),
): Promise<Record<string, unknown> | null> {
  const args = (params.args && typeof params.args === "object" ? params.args : {}) as Record<
    string,
    unknown
  >;
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) return null;
  const explicit =
    isKgViewName(args.view ?? params.view) || isKgPageTarget(args.target ?? params.target);
  const route = {
    connId: params.connId,
    instanceId: params.instanceId,
    tab: params.tab,
    node: params.node,
    routing: params.routing,
    sessionKey,
  };
  if (!explicit) {
    // Only when the graph is what the user is looking at: probe the mounted view
    // directly (a plain dispatch to "knowledge-graph" would open the page).
    const probe = await invoke({
      ...route,
      action: "dispatch",
      view: "_meta",
      op: "list_views",
      timeoutMs: 2500,
    }).catch(() => null);
    const views = JSON.stringify(probe?.payload ?? probe?.result ?? "");
    if (!views.includes('"knowledge-graph"')) return null;
  }
  const r = await invoke({
    ...route,
    action: "dispatch",
    view: "knowledge-graph",
    op: "highlight_node",
    args: { node: query, hops: typeof args.hops === "number" ? args.hops : 1 },
    timeoutMs: typeof params.timeoutMs === "number" ? params.timeoutMs : 15_000,
  });
  if (r.ok === false && !explicit) return null; // not a node name — DOM text highlight instead
  return {
    ...r,
    highlightedOn: "knowledge-graph",
    via: "dispatch knowledge-graph highlight_node",
  };
}

async function screenshotResult(result: Record<string, unknown>) {
  const payload = (result.payload ?? null) as { dataUrl?: unknown } | null;
  const dataUrl = typeof payload?.dataUrl === "string" ? payload.dataUrl : "";
  const m = /^data:(image\/(png|jpeg|webp));base64,(.+)$/.exec(dataUrl);
  if (result.ok === false || !m) return jsonResult(result);
  const [, mimeType, ext, base64] = m;
  const dir = path.join(resolveStateDir(), "media", "ui-screenshots");
  await fs.mkdir(dir, { recursive: true });
  const node = coerceString(result.node, "local").replace(/[^\w.-]+/g, "_");
  const file = path.join(dir, `${node}-${Date.now()}.${ext === "jpeg" ? "jpg" : ext}`);
  await fs.writeFile(file, Buffer.from(base64!, "base64"));
  const { dataUrl: _drop, ...meta } = payload as Record<string, unknown>;
  const details = { ...result, payload: { ...meta, path: file } };
  return imageResult({
    label: "ui_control screenshot",
    path: file,
    base64: base64!,
    mimeType: mimeType!,
    extraText: JSON.stringify({ ...details, media: `MEDIA:${file}` }, null, 2),
    details,
  });
}
