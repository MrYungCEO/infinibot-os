# AI-first InfiniBot: one registry for UI and agents

When the user asks "where is X" the agent opens X in the user's own window and
highlights it. When they ask it to "set up / change X", the agent does it with
the same RPC the button calls, under the same approval rules, and then shows the
result. This works the same with every brain: embedded API models, local models,
and the Claude Code / Codex / OpenCode / Grok CLI brains over MCP.

```
user words ─▶ ui_find ─▶ target ids (places)  ─▶ ui_navigate ─▶ user's window: route → reveal → highlight
                      └▶ action ids (+params) ─▶ ui_do ─▶ gate ─▶ same RPC / tool as the button
                                                        └▶ ui.sync event ─▶ open UIs refresh ─▶ show result (or deep link)
user's window ─▶ ui.client.activity {context} ─▶ [Screen: …] line on every chat turn · ui_state
```

## Registry

- **Places** are the UI target registry (`src/ui-targets`, `docs/gateway/ui-targets.md`).
  Ids follow `kind:path`, for example `plugin:infinitrade/copier/strategy`. A target can
  be **parameterised**: it declares `params: ["source"]` and uses `{source}` placeholders
  in its route, reveal steps and selectors, plus `entities` that say how the user's
  words ("Alex", "both groups") resolve to ids. `ui_navigate` fills the
  placeholders and registers a concrete id such as
  `plugin:infinitrade/copier/source-settings?source=src_123` for 30 minutes.
  A `state` entry (`{rpc|tool, params}`) is what `ui_state` reads.
- **Actions** live in `src/ui-actions`. Each action has a dotted id
  (`plugins.enable`, `infinitrade.copier.setting`), a title, keywords and one
  backing:
  - `rpc`: the gateway method the UI button calls
  - `tool`: a gated agent tool, for example `infinitrade_copier` for copier settings, so that
    the copier's own risk and approval rules apply
  - `ui`: a UIControlBus action in the user's window, for example the theme

  An action also declares:
  - `params` (compact schema), `entities`, `fanOut` (run once per resolved id)
  - `fixed`, `map`, `pathValueInto` (`{path, value}` becomes a nested patch)
  - `risk` (`safe` | `confirm` | `approval`) and `ownerOnly`
  - `target` and `covers`: where the result shows

- **Core** entries are in `src/ui-actions/core.ts`. **Plugins** declare theirs in the
  manifest:

```json
"contributes": { "ui": {
  "targets": [{ "id": "plugin:demo/tab/logs", "title": "Demo › Logs", "route": "/demo",
                "reveal": [{ "kind": "click", "selectors": ["button.tab >> text=Logs"] }],
                "selectors": ["[data-ib-target=\"plugin:demo/tab/logs\"]"] }],
  "actions": [{ "id": "demo.alerts.toggle", "title": "Turn demo alerts on/off",
                "rpc": "demo.alerts.set", "risk": "safe", "target": "plugin:demo/tab/logs",
                "params": { "type": "object", "properties": { "enabled": { "type": "boolean" } }, "required": ["enabled"] } }]
} }
```

The block is linted when the plugin loads (`src/ui-actions/manifest.ts`). The manifest is
refused when:

- action ids aren't `<plugin>.*`, or target ids aren't `plugin:<plugin>/…`
- an rpc isn't in `contributes.rpc` or a tool isn't in `contributes.tools`
- an action is marked `read:true` but points at a write method
- a target's route isn't one of the plugin's pages
- a `{placeholder}` is used but not declared

`node --import tsx scripts/ui-targets/ai-first-coverage.ts --check` runs the same lint
for every first-party plugin, and also fails when a required place is unregistered.
The SDK (`infinibot/plugin-sdk`) exports `lintUiContribution`, `defineUiContribution`,
`uiTargetAttr` and the types.

Selectors pierce shadow roots and support chains: `A >> text=Label >> B`. A `text=`
step matches readable text and skips `<select>`/`<option>` content. Put
`data-ib-target="<id>"` on the element whenever you can; it is tried first.

## Tools (every brain)

| Tool | Does |
| --- | --- |
| `ui_find {query}` | Ranked places and actions, with the param docs of the top actions (lazy schema loading) |
| `ui_navigate {target\|query, params?, text?}` | Opens the place in the tab the user is using and highlights it. When no window is open, returns `link` (https opener) and `deepLink` |
| `ui_do {action, params, show?}` | Validate → resolve names → gate → run (fan-out) → `ui.sync` → show the result |
| `ui_state {id?}` | Reads the place's live data, or (with no id) what the user is looking at |

Local brains see all four with full schemas (`LOCAL_CORE_TOOLS`). CLI brains get them
through the InfiniBot MCP server like any tool. `ui_do` is self-gated:

- risk `approval` creates the owner approval card (Approvals inbox and Telegram), and the
  identical retry runs once approved
- in shared rooms, `confirm` actions also need approval and `ownerOnly` actions are refused
- the backing tool's own owner-gate rule applies too

## Live sync and screen context

- After any write, `ui_do` broadcasts `ui.sync {actionId, target, tab, pluginId}`. The UI
  dispatches the window event `infinibot:ui-sync`, which plugin views listen for, and
  reloads the active tab when it matches.
- Each UI tab reports a compact snapshot with its presence pings: route, heading, selected
  tabs, open dialog, `data-ib-context` state, visible target ids, last click, selected
  text, viewport and surface. `chat.send` appends it to the agent's copy of the message as
  `<screen_context>[Screen: …]</screen_context>`. Chat bubbles and session titles hide it.

## Behaviour rules

`src/ui-actions/prompt.ts` holds the rules: navigate and say one line, act instead of
instructing, respect approvals, never ask for secrets, and send the link when the user
isn't on a connected window. They are injected for native agents (`system-prompt.ts`), voice and the
MCP orchestrator instructions. With the ui tools present, the older product-expert lines
that said "give the breadcrumb, let them change it" are rewritten (`aiFirstExpertLines`).

## Coverage and eval

- `docs/reference/ai-first-coverage.md` (generated) covers every page, tab and setting of
  the owner-named areas: registered, navigable and settable.
- `bash scripts/e2e/ai-first-eval.sh` runs about 40 natural-language requests. It covers
  an API/local model (embedded) and Claude Code over MCP, on an isolated side gateway with
  a headless window. Each request is scored on the right navigation or action (including the
  side effect in state), no click-by-click instructions, and approvals respected. The eval
  produces `report.md` and a screen recording.
