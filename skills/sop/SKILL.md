---
name: sop
description: "Create, revise, run, resume, or inspect durable SOP task graphs with sop_template and sop_run. Use when the user asks to set up, change, start, monitor, resume, abort, or debug a multi-step SOP / workflow / DAG, or mentions sop_template or sop_run. Checks required SOP inputs and host runtime (provider, model, preset) and asks the user before acting when anything is missing. [trigger: SOP, 创建SOP, 运行SOP, 执行SOP, 工作流, 任务图, DAG, sop_template, sop_run]"
---

# SOP authoring and execution

Drive `sop_template` and `sop_run` for the final dsh-sop runtime. A **template**
is one scenario's durable, append-only version family; a **run** is one
execution of a pinned template version and its resolved graph. Nodes are formal
Node Instances backed by ordinary main Sessions, and a Node Report is the only
completion channel.

Do not invent a hidden orchestration layer: one run has one frozen execution
graph. There is no generation, adoption, upstream redo, or task round beyond a
node's own Attempts.

## Preflight — check before any tool call

Inspect what the user actually supplied. If a required item is missing, unclear,
or the user has not chosen among materially different options, call
`ask_user_question` for the missing fields and wait for the answer. Do not guess,
and do not call `create` or `start` with placeholders.

### Creating or changing a template (`sop_template`)

- **Scenario and goal** — the recurring procedure and the artifact it produces.
  Two different goals need different templates; another input is just run
  `params`.
- **New template or new version** — `list` first, then `get` for a likely match.
  An existing scenario gets a new version with the same `template_id`; another
  scenario gets a new template without `template_id`. Use `update` only for
  name/description; a graph change is a new version.
- **Graph** — the YAML document uses snake_case with `template_id` (append
  target), `name`, optional `description`, optional `defaults`, `graph`, and
  optional `node_definitions`. `graph` is `protocol: sop-graph/v2`, `kind:
  graph`, `nodes` (`[id, definition: {id, version}, optional config]`), and
  `edges` (`[from, to, optional activation, optional bindings]`). Node
  definitions are immutable exact versions with `spec.kind` one of `agent`,
  `check`, `template`, or `foreach`.
- **Node definitions** — publish a new exact version in the same document's
  `node_definitions`; never mutate an existing version. A node definition
  carries its own `inputs`, `outputs`, `routes`, and `spec`; the graph node only
  references it and adds per-instance `config` (runtime, retry, human gate,
  repair budget, check parallelism/timeout, failure-route override).
- **Node granularity** — one node = one deliverable you can name, or one place
  that needs its own control (retry, gate, check, resume checkpoint, model,
  preset, or parallel lane). A node is a full main Session, not one tool call.
  Its `do` must be self-contained; it sees only its own instruction, node inputs
  and bound port values, never this conversation.
- **Template references and foreach** — a `template` definition splices its
  version at run start under `<reference id>.<node id>` ids, with no arguments
  of its own (it shares run `params`/bindings). A `foreach` boundary has `from`
  (a work node in the same graph whose output is a JSON list of
  `{"id","input"}` items) and a referenced `template_id`; each item expands at
  run time into formal nodes `<boundary>.<item>.<node>` with independent Owner,
  Gate, checks, and retries. A source reset does **not** re-expand; an invalid
  list, duplicate id, missing version, or expansion-limit overflow fails the
  boundary. Do not use `foreach` when a single task merely loops internally.
- **Defaults and runtime** — `provider`, `agent`, `model`, `reasoning_effort`,
  `max_tokens`, `agent_preset`, `retry`, `repair_budget`, `check_parallelism`,
  and `check_timeout_ms`. Node config overrides defaults per instance. If the
  user did not choose, inherit the host/agent default and never invent a model
  id. Run-level provider override is not a template field.
- **Manual edits** — each template is one YAML file; `get` reports its absolute
  `file` path. Editing an existing version in place does not bump its number;
  the Config tab can also edit and append online. Prefer `preview` then `create`
  when the user wants a new version.

### Document shape

A draft document is YAML (all snake_case) with `template_id` (present to append,
omit for new), `name`, optional `description`, optional `defaults`, `graph`,
and optional `node_definitions`. A full document from `get` (with
`current_version` and `versions`) is accepted too; its current version supplies
the graph and defaults. Example skeleton:

```yaml
template_id: tpl-example
name: Example
defaults:
  model: model-id-from-host
graph:
  protocol: sop-graph/v2
  kind: graph
  nodes:
    - id: research
      definition: { id: research-work, version: 1 }
  edges: []
node_definitions:
  - protocol: sop-graph/v2
    kind: node-definition
    id: research-work
    version: 1
    spec:
      kind: agent
      do: Research the topic and write the brief.
```

### Running a template (`sop_run`)

- **`template_id`** (and `template_version` when the user cares) — resolve the
  scenario through `list`/`get`; ask when it matches more than one.
- **`params`** — the input the template instructions expect. Ask for required
  fields that were not provided; omit only when the template takes none. On
  resume, `params` must equal the predecessor's.
- **`owners`** — who is accountable for nodes other than the current user. Every
  node gets an owner, defaulting to the current user; omit the map unless the
  user names someone else. Keys are formal node ids, a template reference id for
  its expanded descendants, or a foreach boundary id; values are free text up to
  30 characters. Keys naming no node and blank/over-long values are refused with
  `SOP_OWNER_INVALID`. A template stores no owner.
- **`run_id`**, **`task_id`**, **`target`**, **`feedback`** — needed by `get`,
  `resume`, `abort`, `delete`, `approve`, and `rework`. There is no run-level
  `agent` argument in this final interface.

### Host runtime capability

- If `sop_template` or `sop_run` is not in your tool list, the dsh-sop bundle is
  not fully loaded: tell the user to check plugin rows and restart the host. Do
  not substitute another tool.
- A node provider must be registered on this host and support its model,
  reasoning effort, token cap, or preset. `sop_template` action `preview`
  reports `SOP_PROVIDER_UNAVAILABLE` and `SOP_CAPABILITY_UNAVAILABLE`; `sop_run`
  action `start` re-checks these before recording a run. Node verifiers use the
  configured subagent backend; script checks are refused when disabled.
- If the session exposes a provider or model listing tool (for example
  `list_subagent_models`), use it to offer real choices rather than guessing.
- When a capability check fails, name the failing field and ask which provider,
  model, or preset to use (or whether to fix the profile). Do not retry the same
  call unchanged.
- The host configuration section below states the resolved default provider and
  limits; treat it as the truth for this host.

## Authoring (`sop_template`)

1. `list` (and `get` for a named template) before drafting; avoid duplicates.
2. Draft the full YAML document. Shared input belongs in run `params`; every
   node that reads it must use the same binding/input key. Keep the original
   `template_id` when revising an existing template.
3. Call `action: "preview"` with that `document`. Fix every violation and
   preview again; `warnings` are worth surfacing but do not block. `preview`
   writes nothing. It reports graph/definition resolution, static reference
   expansion, route/failure-route/foreach structure, and host capability checks.
4. When the preview is clean, call `action: "create"` with the **same document**
   (or `update` for name/description only). `create` blocks on the user's review
   card. If the user asks to keep editing, treat their feedback as a new
   requirement: revise the document, preview again, then create. Never create
   before a clean preview, never create twice for the same draft, and never
   report success without the tool result.
5. Report the template id and version, plus any warnings.

## Execution (`sop_run`)

1. `action: "start"` records the run and returns immediately; the nodes continue
   in the background inside that same run.
2. Poll `action: "get"` until status is terminal (`succeeded`, `failed`,
   `aborted`, `interrupted`) or `awaiting_human`. Report progress between polls;
   do not busy-loop. `succeeded` means every node settled as intended; `failed`
   includes a settled failure or blocked branch. Never treat `aborted` as a
   success.
3. Read each node's `state`/`outcome` (`success`, `failure`, `not_selected`,
   `blocked`), `route`, `failureRoute`, `outputs`, `attempts`, `verdicts`,
   `repairsSpent`, `waitingFor`, `sessionId`, `restored`, and `inputs`. `HARD`
   with a runtime message means this host cannot run it; `SILENT` means the work
   finished but missed the expected output; `CASCADE` came from an upstream
   failure; `LOOP` means the retry budget is spent. A mechanical verdict failure
   is an execution error, not a business rejection. Check business rejection is a
   verdict with a declared cause/failure route.
4. Human gates: when a node has a gate, `gates[].presented` true means the card
   is already in front of the user: report it and STOP. Otherwise relay the
   user's decision: `approve` with `task_id` alone, or `rework` with `task_id`,
   `target` equal to that same gated node, and the user's `feedback`. A gate
   return creates a new Attempt **only on that same node**; it never resends work
   to an upstream node. A running node may itself be waiting on an
   `ask_user_question` card in its own Session: its state stays `in_progress`,
   the answer goes straight back to that node, and you must not answer or skip
   it. A run waiting on such an in-node question reports `awaiting_human` while
   the node keeps its current Attempt.
5. Check nodes: one check group gets one automatic repair budget and one Gate.
   Verdicts and `repairsSpent` show the budget; failed checks may select the
   earliest declared failure route (upstream targets are invoked as capabilities
   in the current Attempt; downstream targets activate only on final failure).
   Capability invocations are listed in `invocations` with their nested states;
   they do not create main-graph nodes, edges, Settlements, or Gates. Artifact
   revisions are in `artifacts`.
6. `action: "resume"` starts a **new** run over the predecessor's exact template
   version and params. It inherits nodes already settled `success` (`restored:
   true`, no new Attempt) and re-executes the rest; it is not a rollback of the
   same run. Omit `owners` to carry the predecessor's map or pass a new one. A
   succeeded run is not resumable — start it again. Do not resume automatically
   after a restart without telling the user; it spends money again.
7. `action: "abort"` stops a live run without pretending success;
   `action: "delete"` removes a run record and archives its node Sessions. Use
   delete only when the user asks to clear a run, and say that sessions are
   archived.
8. After results, a new input is another run with different `params` on the same
   template; a changed procedure is a new template version (preview + create with
   the same `template_id`).

## Missing or unclear parameters

Ask with `ask_user_question`; if that tool is unavailable, ask in the
conversation and wait for the answer. Ask only what cannot be discovered by
listing templates or reading runs:

- creation: scenario/goal, node steps and edges, expected deliverables,
  definition/runtime choices, and whether to append a version or start a new
  template;
- execution: which template (and version), required run `params`, any node owned
  by someone other than the current user (`owners`), and any non-default
  provider/model;
- failures: the failing field from the violation or error, plus the user's
  preferred alternative.

Offer concrete options when the set is finite (existing template ids, versions,
configured providers/models, missing fields). Group related questions into one
call. If the user skips a question, continue only with what they answered; never
invent the skipped value.

## Red flags

- Calling `create` or `start` with placeholder names, instructions, models, or
  params, or with an owner id that names no node.
- Treating a preview warning as a blocker, or creating before every violation is
  fixed.
- Re-asking a gate that already has `presented: true`.
- Reworking a gate by targeting an upstream node, or approving/reworking on your
  own judgement.
- Retrying a capability failure unchanged.
- Resuming a succeeded run, or resuming with different `params`.
- Confusing a new Attempt after a gate return (current node only) with upstream
  redo, or treating an internal capability invocation as a main-graph node.
