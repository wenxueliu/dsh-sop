# Runtime implementation

[简体中文](runtime.zh.md)

The authoritative design is [`../design/final-design.zh.md`](../design/final-design.zh.md).
This page maps the implementation onto its main records and modules.

## Modules

| Module | Responsibility |
|---|---|
| `src/model.ts` | Zod schemas and types for protocol documents, templates, run records, attempts, gates, invocations, artifacts, and notifications |
| `src/definitions.ts` | Immutable node-definition catalog (`<templatesDir>/definitions/<id>/<version>.yaml`) and dependency closure checks |
| `src/graph.ts` | Structural graph validation, failure-route validation, topological levels, and canonical graph hashing |
| `src/template-authoring.ts` | YAML authoring documents and normalized template versions |
| `src/template-catalog.ts` | Editable one-file-per-template YAML catalog |
| `src/expansion.ts` | Static template-reference expansion with qualified ids and rewired boundaries |
| `src/engine.ts` | One static run graph: Nodes, Attempts, Settlements, Edge Resolutions, Gates, checks, repair budget, capability dispatch, and dynamic foreach expansions |
| `src/node-execution.ts` | Main-session Node execution, Node Report validation, verifier child sessions, and script checks |
| `src/node-report.ts` | Node Report schema, paths, identity checks, and deliverable validation |
| `src/run-store.ts` | Authoritative host run storage and interrupted-run repair |
| `src/runtime.ts` | Template preparation, run start/resume/abort/delete, gate decisions, gate cards, notification routing, and nested capability invocations |
| `src/service.ts` | `ctx.sops` surface: catalogs, authoring, run controls, browser adapters, notification handlers |
| `src/projection-v2.ts` | Session projection of authoritative run snapshots |
| `src/legacy-view.ts` | Read-only adaptation of final records to the existing browser task view |

## Run lifecycle

1. `start` resolves the template version, its definition closure and static
   template-reference expansion, validates structure and host capability,
   resolves Owners, and persists a new `RunRecord` before control flow begins.
2. The engine schedules ready node instances up to the concurrency limit. Each
   Attempt uses a main Node Session; its Node Report is validated and is the only
   work result the Coordinator accepts.
3. Attempts retry under the resolved retry policy. A successful work node
   settles once (or opens its human Gate); a check node runs its verifier group,
   invokes its repair budget, selects failure routes, and opens one Gate when the
   budget is exhausted.
4. Edge resolution happens exactly once and activates or blocks downstream
   targets. `foreach` boundaries expand once when ready, adding formal per-item
   nodes/edges to the same run; a source reset never re-expands them.
5. The run ends `succeeded`, `failed`, or `aborted`; a restart repairs an
   unfinished `running` record to `interrupted` while preserving a parked Gate.

## Resume

`resume` creates a new run over the same template version and exact params. Nodes
that settled `success` are copied as `restored` with no new Attempt; failed and
unfinished nodes run again. For foreach boundaries the already-expanded items
are retained: completed items are inherited and failed items retry, without
re-expanding the boundary.

## Gate and capability semantics

- Appointing a node calls it `awaiting_gate`; the Coordinator persists the Gate.
  The owner can approve the node's proposal or return it, creating a new Attempt
  only on that same node.
- A check failure route targeting an upstream or explicit capability becomes a
  Capability Invocation inside the current Attempt. It never adds a main-graph
  node, edge, settlement, or Gate. A downstream target only activates when the
  node finally settles failure.
- Every run mutation is persisted before the next control-flow step. Notification
  events are appended to the run record's outbox and may be observed by
  registered handlers; they are routing, not authority.
