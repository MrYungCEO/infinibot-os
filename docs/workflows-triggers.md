---
summary: "Start a user workflow automatically from a webhook, a schedule, an API poll, an InfiniBot event or a manual run, with filters and rate limits"
read_when:
  - Adding or debugging a workflow trigger
  - Calling a workflow from an external service
title: "Workflow triggers"
---

# Workflow triggers

A workflow can have any number of **triggers**. Each one has a type, a config, an optional
filter, optional rate shaping, and an enabled switch. When a trigger fires, InfiniBot starts
a normal workflow run (the same pipeline as the Run button) and passes the event in as
`trigger` context.

Manage triggers in **Workflows → open a workflow → Triggers**, or through the API:

| Surface | Name |
| --- | --- |
| Gateway RPC | `workflows.triggers.catalog / list / upsert / delete / run / capture.start / capture.get / capture.stop / poll.test / filter.test / secret.reveal / secret.rotate` |
| REST (gateway auth) | `GET/POST /api/workflow-triggers`, `GET /api/workflow-triggers/catalog`, `DELETE /api/workflow-triggers/:id`, `POST /api/workflow-triggers/:id/run`, `POST/GET /api/workflow-triggers/:id/capture`, `POST /api/workflow-triggers/poll-test` |
| Agent tool `workflows` | `trigger_catalog`, `triggers_list`, `trigger_upsert`, `trigger_delete`, `trigger_run`, `trigger_poll_test` |

Triggers are stored in the workflow file's frontmatter (`triggers:`). Secrets are not:
see [Secrets](#secrets).

## Trigger types

### Webhook

Every webhook trigger gets its own URL:

```
POST|GET  https://<your-gateway>/hooks/wf/<triggerId>
```

- **Auth**: `none`, `token` (header `x-webhook-token`, configurable, or `Authorization: Bearer <secret>`),
  or `hmac` (header `x-signature-256: sha256=<hex>`, configurable; HMAC-SHA256 of the raw
  request body, or of the raw query string for GET).
- **Response**: `immediate` returns `202 {"ok":true,"status":"fired","runId":"wfr_…"}`.
  `wait` holds the request until the run finishes (up to `responseTimeoutSeconds`, max 120)
  and returns `200 {status, runId, result, error}`, or `202` if it is still running.
- **Payload**: `{ method, path, query, headers, body }`. JSON and form bodies are parsed.
  Auth headers are redacted before the payload is stored or shown.
- **Limits**: `rateLimitPerMinute` per trigger (default 60), 120 requests/minute per IP on
  the whole `/hooks/wf/` prefix, body cap `maxBodyBytes` (default 256 KiB, max 1 MiB → 413).
- Other responses: `401` bad or missing auth, `404` unknown trigger, `405` method not allowed,
  `429` rate limited, `200 {"status":"filtered"|"throttled"|"deduped"}` when the event did
  not start a run.

**Listen for test event.** In the editor, press *Listen for test event*. The next request to
the URL is captured and shown (for 3 minutes) instead of starting the workflow. Click any
captured field to add it as a condition.

Token example:

```bash
curl -X POST "https://<gateway>/hooks/wf/wft_AbC123xyz" \
  -H "content-type: application/json" \
  -H "x-webhook-token: $SECRET" \
  -d '{"email":"ada@example.com","plan":"pro"}'
```

HMAC example:

```bash
BODY='{"email":"ada@example.com","plan":"pro"}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | cut -d' ' -f2)
curl -X POST "https://<gateway>/hooks/wf/wft_AbC123xyz" \
  -H "content-type: application/json" \
  -H "x-signature-256: sha256=$SIG" \
  -d "$BODY"
```

The secret is generated when you save the trigger. Copy it from *Reveal*, or rotate it.

### Schedule

`mode: cron` with a 5- or 6-field `cron` expression and an IANA `timezone`, or
`mode: interval` with `intervalSeconds` (minimum 60). It uses the same cron engine as
`src/cron` (`computeNextRunAtMs`). Payload: `{ scheduledAt, firedAt }`.

### Poll API

Calls an HTTP API every `intervalSeconds` (minimum 60, default 300) and fires only for
**new** items (n8n "new item" semantics).

- `method` (GET/POST), `url`, non-secret `headers`, `body` (POST).
- `auth`: `none`, `bearer`, `api_key_header` (`authName`, default `x-api-key`),
  `api_key_query` (`authName`, default `api_key`), `basic` (`username` + password).
  The credential is stored in the vault. Headers that look like credentials are rejected,
  so put them in auth.
- `itemsPath`: dotted path to the items array (`data.results`). Blank means the response root.
  A non-array is treated as one item.
- `dedupe`: `id` (by `idField`, default `id`) or `hash` (SHA-256 of the whole item).
  The seen set is persisted in `<stateDir>/workflows/trigger-state.json`, so it survives a restart.
- `skipExistingOnFirstPoll` (default true): the first poll records what is already there
  without firing.
- `fireMode`: `per_item` (one run per new item, payload `{item, itemKey}`) or `batch`
  (one run, payload `{items, count}`).
- **SSRF guard**: every request and redirect hop is resolved and pinned through
  `src/infra/net/ssrf.ts`. Loopback, private, link-local (including `169.254.169.254`) and
  `localhost`, `*.local` and `*.internal` hosts are refused unless listed in config:

  ```json5
  { hooks: { workflowTriggers: { allowPrivatePollHosts: ["nas.local", "10.0.0.5"] } } }
  ```

  Credentials are dropped when a redirect goes to another origin.
- **Test request** in the editor runs the request once and shows the status, the request
  (credentials redacted), the extracted items, and how many would be new. It neither fires
  nor marks anything as seen.

### App event

Fires on internal InfiniBot events. Only events the codebase emits today are offered:

| Event | Emitted from | Payload fields |
| --- | --- | --- |
| `gmail.message.received` | Gmail watcher push to `/hooks/gmail` (`src/gateway/server-http.ts`) | `id, from, subject, snippet, body` (one event per message) |
| `kanban.task.status_changed` | `noteKanbanTaskWrite` (`src/tasks/kanban-events.ts`): UI, agent tool or verifier status writes | `taskId, status, done, title, projectId, source` |
| `channel.message.received` | Inbound dispatch (`src/auto-reply/reply/dispatch-from-config.ts`): Telegram, Discord, Slack, WhatsApp and others; secure-mode sessions excluded | `channel, from, senderId, senderName, senderUsername, content, conversationId, messageId, threadId, sessionKey` |
| `subagent.run.finished` | Agent lifecycle `end`/`error` on sub-agent sessions (`src/infra/agent-events.ts`) | `runId, sessionKey, status (ok/error), error, label` |

Every app-event payload also carries `event` (the event type).

### Manual

A **Run now** button with an optional JSON `testPayload`. Run now works on every trigger
type. It skips the enabled switch, throttle, debounce and dedupe, and it skips the filter
unless the API call sets `applyFilter: true`.

## Trigger logic

### Condition builder

Rules on payload fields, combined in groups:

```json
{
  "combinator": "and",
  "rules": [
    { "field": "body.plan", "op": "equals", "value": "pro" },
    {
      "combinator": "or",
      "not": false,
      "rules": [
        { "field": "body.email", "op": "regex", "value": "@example\\.com$", "ignoreCase": true },
        { "field": "query.source", "op": "exists" }
      ]
    }
  ]
}
```

- **Fields** are dotted paths: `body.items[0].id` or `body["odd key"]`. Only the payload's own
  properties can be read. `__proto__`, `prototype` and `constructor` are refused.
- **Operators**: `equals`, `not_equals`, `contains` (substring, or array membership),
  `not_contains`, `regex`, `gt`, `gte`, `lt`, `lte` (numbers, falling back to ISO dates and
  then strings), `exists`, `not_exists`, `is_empty` (missing, null, `""`, `[]` or `{}`), `is_not_empty`.
- `equals` is loose for numbers (`"150"` equals `150`). `ignoreCase` applies to
  equals, contains and regex.
- A group can be negated with `not: true`. An empty group always passes.

### Safe expression (optional)

An expression is evaluated **in addition to** the conditions. It is parsed by a small
hand-written parser and interpreter. It never uses `eval` or `new Function`, cannot call
methods, and cannot reach prototypes or globals.

```
body.amount > 100 && body.currency == "USD"
lower(body.email) endsWith "@example.com" or body.vip == true
body.tags contains "urgent" and len(body.items) >= 2
!exists(body.cancelledAt)
body.name matches "^A.*"
"pro" in body.plan
```

- Operators: `== != > >= < <= && || !` (also `and or not`), plus `contains matches startsWith endsWith in`.
- Functions: `exists() isEmpty() len() lower() upper() trim() number() string() now()`.
- Literals: numbers, `"strings"`, `'strings'`, `true`, `false`, `null`. Indexes must be literals.

Anything else is rejected when you save (for example `process.exit()`, `constructor.constructor(...)`,
`body.x.toString()`, `a = 1`, `` `tpl` ``, `body[x]`). A runtime error makes the filter fail closed.

### Throttle, debounce, dedupe

- `rate.throttleSeconds`: start at most one run per N seconds. Extra events are logged as `throttled`.
- `rate.debounceSeconds`: wait until there have been no events for N seconds, then fire once with the **last** payload.
- `rate.dedupeKey`: a template such as `{{body.id}}`. If the same key was seen within
  `dedupeWindowSeconds` (default 24 h), the event is logged as `deduped`.

The pipeline order is: enabled → filter → dedupe → debounce → throttle → run.

## Using the payload in the workflow

The run gets a `<trigger>` block (`triggerId`, `type`, `name`, `firedAt`, `payload`) in front of
the workflow body. Webhook, poll and app-event payloads are wrapped as untrusted external
content. In the body you can write:

```
Send a welcome email to {{trigger.body.email}} on plan {{trigger.body.plan}}.
New item: {{trigger.item.title}} ({{trigger.payload.item.id}})
```

`{{trigger.X}}` is a shortcut for `{{trigger.payload.X}}`. Declared workflow `inputs` with the
same name as a top-level field of `payload.body` (or of the payload itself) are filled from it
and validated as usual. The run record (`workflows.run.get`) stores `trigger` too. Payloads
over 32 KB are stored as a preview.

## Security

- A trigger can only start **its own workflow**. The payload is data: it cannot choose the
  agent, model, tools, execution mode, working directory or body. Those come from the workflow
  definition only.
- Webhooks run before the gateway's auth gate, like `/hooks/*`, and authenticate per trigger.
  Use `token` or `hmac` for anything public.
- `workflows.create` and `workflows.update` ignore a `triggers` field. Triggers can only be
  written through `workflows.triggers.upsert`, which validates them and manages their secrets.

## Secrets

Webhook tokens, HMAC keys and poll credentials are stored encrypted in
`<stateDir>/workflows/secrets/workflow-trigger-secrets.ibsec`. This is the Secure Mode vault
format: an AES-256-GCM envelope, with the master key in the OS keyring or
`INFINIBOT_SECURE_MASTER_KEY`. The workflow file keeps only `secretRef: vault:wft_…`.
A poll trigger may instead reference an env var with `secretRef: env:MY_API_KEY`.

List and get responses never contain secret values. They contain `hasSecret` and a masked
`secretPreview` (`••••••abcd`). `workflows.triggers.secret.reveal` is the one operator-only
way to read a webhook secret back, and the agent tool never returns generated secrets.

## Execution log

Each trigger keeps its last 25 executions (`fired`, `filtered`, `throttled`, `debounced`,
`deduped`, `rejected`, `error`), with a short redacted payload preview, its last fired time,
last status and next scheduled time. They are shown on the trigger card and returned by
`workflows.triggers.list`.
