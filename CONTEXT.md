# dsh-sop

The domain of durable SOPs in the DeepSeek Harness: editable YAML templates,
immutable node definitions, and authoritative runs made of formal node instances
executed in ordinary main Sessions.

The authoritative product design is
[`docs/design/final-design.zh.md`](docs/design/final-design.zh.md). This page is
the short vocabulary the code uses.

## Catalog

**Template**
A durable, host-wide definition of one scenario's SOP: identity, name,
description, archive flag, and an append-only list of versions. One template is
one YAML file. A template stores no owners.
_Avoid_: workflow, job, flow, pipeline, task graph

**Template version**
One immutable snapshot of a protocol-shaped `sop-graph/v2` graph and its shared
defaults. It references node definitions by exact `(id, version)`.
_Avoid_: revision, iteration

**Node definition**
The reusable unit a graph references by `(id, version)`. Its `spec` is one of
the implementation kinds `agent`, `check`, `template`, or `foreach`; it
declares its inputs, outputs, routes, and protocol dependencies. A definition
owns no Session, Attempt, or run. Changing behavior requires a new exact version.
_Avoid_: capability, task, step

**Node definition catalog**
The immutable version store under `<templatesDir>/definitions`. Identical
content is a no-op; different content at an existing version is refused.

**Template reference**
A `template` node definition: at run start it contributes the referenced
template version's nodes and edges to the same run under qualified ids, then
disappears. It takes no arguments and shares the run's params and edge bindings.
_Avoid_: sub-flow, child SOP, sub-SOP (the UI may say it)

**Foreach boundary**
A `foreach` node definition: it reads a JSON list of `{id, input}` items from a
work source node in the same graph and expands the referenced template version
once per item at run time into formal nodes under
`<boundary>.<item>.<node>` ids. Each item has its own Owner, Gate, checks, and
retry. The source resetting never re-expands; resume reuses finished items and
redoes only failed or unfinished ones.
_Avoid_: fan-out task, dynamic subgraph, child run

**Defaults**
The runtime settings a template version shares with node instances that do not
override them: provider, agent backend, model, reasoning effort, token cap,
agent preset, retry, repair budget, check parallelism, and check timeout.

**Archive**
Retiring a template without destroying it: every version and past run remains
readable, while new runs and versions are refused until unarchived.

## Execution

**Run**
One execution of a pinned template version and its frozen resolved graph, with
params and owners, belonging to one Session. Its authoritative record lives in
the host run store. A Run has one static execution graph; there is no generation,
adoption, or upstream redo.
_Avoid_: instance, execution, job

**Node instance**
One node in the run: its graph id, exact definition reference, per-instance
config, Owner, attempts, state, and settlement. A node settles once with
`success`, `failure`, `not_selected`, or `blocked`.
_Avoid_: task, step, capability; bare "instance"

**Node Session**
The ordinary persistent main Session that performs one node Attempt. It is not
a subagent child. It receives its node instruction, resolved inputs/entry data,
and any owner feedback; it retains history and may talk to its Owner or ask
questions in place.

**Node Report**
The probe file written under the Attempt directory and the sole completion
channel for node work. Its run/node/attempt/session identity is checked, and
late or mismatched reports are refused. A Node Session's later chat never
changes an accepted output.

**Attempt**
One try of a node instance in its Node Session. Retry creates another Attempt
inside the same node under its retry policy. A Gate return creates a new Attempt
only for that same node.

**Settlement**
The single committed outcome of a node instance: outcome, selected route or
failure route, outputs, settlement id, and time.

**Edge resolution**
The single resolution of an authored edge after its source settles: `active`,
`passive`, or `blocking`, with any active port bindings. Downstream targets wait
until every incoming edge resolves.

**Gate**
A persistent human decision hold on one completed node instance. Approval
accepts that node's proposed result and releases its edges; return creates a new
Attempt of the same node with feedback. A Gate never sends work to an upstream
node. A card may be presented in the owner Session; absence of a card leaves the
Gate open.

**Check node**
A node definition whose spec runs model and/or script verifiers in fresh child
Sessions. One check group has one automatic repair budget and one Gate. Failed
checks may select the earliest topological failure-route target; a mechanical
verdict failure is an execution error, not a business rejection.

**Failure route**
A named list of targets on a check definition. An upstream or explicit
definition/template target becomes a Capability Invocation inside the current
Attempt; an unsettled downstream target activates only when the node finally
settles failure.

**Capability Invocation**
A nested call made inside one node Attempt: a node definition's work/check or a
template SOP with its own internal scope and nodes. It creates no main-graph
Node Instance, Edge, Settlement, or Gate. Its record and nested nodes appear on
the parent run view.

**Artifact revision**
A deliverable published by an accepted Attempt, with revision id, node/attempt,
path, optional sha256, and optional supersedes reference.

**Notification outbox**
Persistent events on the run record: `event_id`, `kind`, `run_id`, `node_id`,
`owner_id`, `payload`, `created_at`, and `dedup_key`. Handlers route attention;
the event is not state truth and never carries another Owner's private session
content.

**Owner**
The accountable person/label for a formal node instance, assigned at run start
or by a reference/foreach boundary's fallback. It is a display and notification
target, not a login/ACL boundary. The template never stores it.

**Resume**
Starting a NEW run from a terminal predecessor: same template version and exact
params. Nodes already settled `success` are inherited as `restored` with no new
Attempt; failed and unfinished nodes re-execute. It is not same-run rollback.
