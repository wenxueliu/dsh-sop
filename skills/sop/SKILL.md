---
name: sop
description: "Create, revise, run, resume, or inspect durable SOP task graphs with sop_template and sop_run. Use when the user asks to set up, change, start, monitor, resume, abort, or debug a multi-step SOP / workflow / DAG, or mentions sop_template or sop_run. Checks required SOP inputs and host runtime (provider, model, preset) and asks the user before acting when anything is missing. [trigger: SOP, 创建SOP, 运行SOP, 执行SOP, 工作流, 任务图, DAG, sop_template, sop_run]"
---

# SOP authoring and execution

Drive `sop_template` and `sop_run` for the dsh-sop plugin. A **template** is one
scenario's durable, versioned task graph; a **run** is one execution of a
template version with `params`. A task's child Session sees only its `do`, the
run's `params`, and its upstream task outputs — never this conversation.

## Preflight — check before any tool call

Inspect what the user actually supplied. If a required item is missing, unclear,
or the user has not chosen among materially different options, call
`ask_user_question` for the missing fields and wait for the answer. Do not guess,
and do not call `create` or `start` with placeholders.

### Creating or changing a template (`sop_template`)

- **Scenario and goal** — the recurring procedure this SOP is, and the artifact
  it produces. Two different goals need different templates, not different tasks.
- **New template or new version** — call `list` first, and `get` for a likely
  match. If an existing template covers the scenario, append a version with its
  `template_id`; only a new scenario starts a new template. If the user says
  "change the name/description", use `update`; a graph change is a new version.
- **Tasks** — for every task: an `id`, a self-contained `do` (or a `sub_sop`
  reference in place of `do`), its `depends_on` (a DAG; no cycles), and an
  `output` when downstream work reads it. Ask for the missing steps rather than
  inventing them.
- **Manual edits** — each template is one YAML file and `get` reports its
  absolute `file` path. If the user wants to change the definition by hand,
  give them that path: editing an existing version in place does not bump its
  version number. Use `preview` then `create` when they want a new version.
- **Run parameters** — if the SOP will run repeatedly with different input data,
  name the `params` shape the task instructions expect and tell the user what to
  pass at start time.
- **Runtime** — `provider`, `model`, `reasoning_effort`, `max_tokens`,
  `agent_preset` on the template `defaults` (or a task). If the user did not
  choose, inherit the host default and do not invent a model id; if the scenario
  implies a specific provider or model, ask.
- **Optional features only when asked** — retry policies, `human` gates, check
  nodes, script checks, and template references are opt-in. Do not add them by
  default.

### Running a template (`sop_run`)

- **`template_id`** (and `template_version` when the user cares) — resolve a
  scenario the user describes through `list`/`get`; ask when it matches more
  than one template or version.
- **`params`** — the input data the template's instructions expect. Ask for the
  required fields that were not provided, and omit `params` only when the
  template genuinely takes none.
- **`owners`** — who is accountable for nodes other than the current user.
  Ownership is required for every node, but it defaults to the current user, so
  do not ask who owns each node: a task left out of `owners` takes the current
  user automatically. Ask only when the user names someone else for a specific
  task. Keys are task ids (qualified ids such as `check.extract` for a spliced
  template); values are free text — a name, role, or team, at most 30
  characters. The template stores none of this. Unknown ids and blank or
  over-long values are refused.
- **`agent`** — only when the user wants to move the run to another provider.
- **`run_id`** — needed by `get`, `resume`, `abort`, `delete`, `approve`, and
  `rework`.

### Host runtime capability

- If `sop_template` or `sop_run` is not in your tool list, the dsh-sop bundle is
  not fully loaded: tell the user to check the plugin rows and restart the host.
  Do not substitute another tool for the missing one.
- A task's provider must be registered on this host and support the requested
  model, reasoning effort, token cap, or agent preset. `sop_template` action
  `preview` reports `SOP_PROVIDER_UNAVAILABLE` and `SOP_CAPABILITY_UNAVAILABLE`;
  `sop_run` action `start` re-checks the same before recording a run.
- If the session exposes a provider or model listing tool (for example
  `list_subagent_models`), use it to offer real choices instead of guessing
  names.
- When a capability check fails, name the failing field to the user and ask
  which provider, model, or preset to use (or whether to fix the profile). Do not
  retry the same call unchanged.
- The host configuration section below states the resolved default provider and
  limits; treat them as the truth for this host.

## Authoring (`sop_template`)

1. `list` (and `get` for a named template) before drafting; avoid duplicates.
2. Draft the full graph. Shared input goes in the run `params`; every task that
   reads it must name the same key.
3. Call `action: "preview"` with the complete draft. Fix every `violation` and
   preview again; `warnings` are worth surfacing but do not block. `preview`
   writes nothing.
4. When the preview is clean, call `action: "create"` with the **same arguments**
   (or `update` for name/description only). `create` blocks on the user's review
   card. If the user chooses to keep editing, treat their feedback as the new
   requirement: revise, preview again, then create. Never create before a clean
   preview, never create twice for the same draft, and never report success
   without the tool's result.
5. Report the template id and version, plus any warnings.

## Node granularity

The host does not constrain task size beyond structural and host limits (64 tasks per version; by default 128 after expansion, depth 3, 4 at once). Choose boundaries at the seams the engine actually cuts:

- A task is a full fresh Session, not one tool call. It sees only `do`, the run `params`, and upstream outputs; its `output` is the artifact downstream reads and, when declared, what a SILENT failure is judged against.
- The task is the unit of retry, resume, human gate, check, per-node configuration, and failure isolation: a retry reruns the whole node in a new Session, resume adopts finished tasks, and a failed node skips its dependents.

Default: **one node = one deliverable you can name, or one place that needs its own control.** Many tool calls may happen inside one node.

Split when downstream needs a named artifact from it; when it needs its own model or preset, retry policy, human gate, check, resume checkpoint, or parallel lane; when a late failure would redo expensive or irreversible work; or when it must be judged or approved before the next step. Keep together steps that share context and control needs. Do not split only because a step has several actions. Prefer independent sibling nodes feeding a join over a long serial chain.

Special nodes:

- A check node is one gate: group the checks that make one decision about one set of artifacts; they run in parallel under one budget and one escalation. Never split one decision across sibling check nodes, and never chain check nodes.
- Put a human gate at the decision it protects.
- A template reference is a reuse boundary, not a smaller node: extract a sequence only when multiple templates reuse it. References take no arguments and share the run's `params`.

Before `preview`, name each node's deliverable, check that every `do` is self-contained for a child that never saw this conversation, and for every adjacent pair ask what merging would lose — if nothing, merge. Do not add checks, gates, or retries just to mark a boundary; they are opt-in and problem-driven.

## Execution (`sop_run`)

1. `action: "start"` always gives every node an owner (the current user unless
   `owners` names someone else) and returns immediately with a run id; tasks
   keep running in the background.
2. Poll `action: "get"` until the status is terminal (`succeeded`, `failed`,
   `aborted`, `interrupted`, or `awaiting_human`). Report progress between polls
   instead of waiting silently; do not busy-loop.
3. Read each task's status, `attempts`, `round`, `failure.kind`, and `output`.
   `HARD` with a runtime message means this host cannot run it; `SILENT` means
   the work finished but missed the expected output; `CASCADE` came from an
   upstream failure; `LOOP` means the retry budget is spent.
4. Human gates: when `gates[].presented` is `true`, the card is already in front
   of the user. Report the gate and STOP — do not ask the same question again
   and do not settle it yourself. Only when no card could be shown, relay the
   user's decision: `approve` with `task_id` alone, or `rework` with `task_id`,
   `target`, and the user's `feedback`. Never approve or rework on your own
   judgement.
5. `action: "resume"` starts a NEW run that adopts finished tasks and re-executes
   only the rest. It requires the same template version and the same `params`;
   omit `owners` to carry the predecessor's assignment, or pass a map to change
   it (tasks it omits take the current user). A succeeded run is not resumable —
   start it again. Do not resume automatically after a restart without telling
   the user; a resume spends money again.
6. `action: "abort"` stops a live run. `action: "delete"` removes a run from the
   catalog and archives its sessions; use it only when the user asks to clear a
   run, and say that the sessions are archived.
7. After results, a new input value is another run with different `params` on
   the same template; a changed procedure is a new template version (preview and
   create with the same `template_id`).

## Missing or unclear parameters

Ask with `ask_user_question`; if that tool is unavailable, ask in the
conversation and wait for the answer. Ask only what cannot be discovered by
listing templates or reading runs:

- creation: scenario/goal, task steps and dependencies, expected outputs, chosen
  runtime, and whether to append a version or start a template;
- execution: which template (and version), required run `params`, any node
  owned by someone other than the current user (`owners`), and any non-default
  provider/model;
- failures: the failing field from the violation or error, plus the user's
  preferred alternative.

Offer concrete options when the set is finite (existing template ids, versions,
configured providers/models, the missing fields). Group related questions into
one call. If the user skips a question, continue only with what they answered;
never invent the skipped value.

## Red flags

- Calling `create` or `start` with placeholder names, instructions, models, or
  params, or with an owner id that names no task.
- Treating a preview warning as a blocker, or creating before every violation is
  fixed.
- Re-asking a gate that already has `presented: true`.
- Retrying a capability failure unchanged.
- Resuming a succeeded run, or resuming with different `params`.
- Approving or reworking a human gate on your own judgement.
