# Edge scenarios for `sop-graph/v2`

English | [简体中文](README.zh.md)

All files here are `protocol: sop-graph/v2` documents. The three shared node
definitions are [`step.yaml`](step.yaml), [`router.yaml`](router.yaml), and
[`merge.yaml`](merge.yaml):

- `step` — input `value`, output `result`;
- `router` — input `value`, outputs `result`, routes `left` and `right`;
- `merge` — inputs `left`, `right`, output `result`.

In these examples the router's condition is written into its node behavior: if
the input contains `urgent`, choose `left`; otherwise choose `right`. The
protocol never reads that sentence; it only sees the resulting selected route.

The `spec` fields (`do`, `output`) are an **illustrative implementation payload**,
not protocol members. They are written out so each node's behavior is readable;
the SOP Graph Protocol treats the whole `spec` object as opaque and never
interprets or executes it. What a node actually does is defined by the
implementation that resolves its node definition.

Each scenario assumes that every node that executes succeeds and supplies its
declared output unless the scenario says otherwise. The protocol does not define
how an implementation selects a route or produces a failure; those are
implementation behavior recorded as settlement outcomes.

## 1. Fan-out and fan-in — `fan-out-fan-in.yaml`

`source` has two outgoing edges, to `left` and `right`. Both edges default to
`activation.outcomes: [success]`, so after `source` succeeds both are active and
`left` and `right` run. Each branch binds its `result` to one of `merge`'s two
inputs.

`merge` waits for both incoming edges: `left → merge` and `right → merge`. When
both branches succeed, both edges are active; the two bindings fill inputs
`left` and `right`, and `merge` executes.

If `left` fails instead, `left → merge` is inactive and **blocking** (the source
outcome is `failure`), while `right → merge` is active. `merge` settles
`blocked` without executing. The failure travels through the graph as a
blocking edge; no explicit skip instruction is needed.

## 2. Branch and merge — `branch-merge.yaml`

`decide` is a `router`: on success it selects exactly one of `left` and `right`.
The edge `decide → left` is active only when the selected route is `left`; the
edge `decide → right` is active only for `right`. The unselected branch's target
receives only an inactive, **passive** incoming edge. It settles `not_selected`
without executing, and its edge into `merge` is passive as well.

When `decide` selects `left` and `left` succeeds, `merge` sees one active edge
(from `left`) and one passive edge (from the unselected `right`). It waits until
both edges have resolved, then executes with only the `left` input bound; the
`right` input has no value. If `left` fails instead, `left → merge` is blocking
and `merge` settles `blocked`. Selecting `right` is symmetric.

## 3. A route that selects no edge — `route-not-covered.yaml`

Only the `left` route has an outgoing edge. If `decide` selects `right`, the
edge `decide → left` is inactive and passive (the source succeeded, but its
selected route does not match). `left` then has no active incoming edge and no
blocking one, so it settles `not_selected`. If `decide` selects `left`, `left`
executes normally.

## 4. Failure recovery — `failure-recovery.yaml`

`source → normal` is a default success edge; `source → recovery` activates only
on `failure`. If `source` fails, the default edge is inactive and blocking, so
`normal` settles `blocked`, while the failure edge is active and `recovery` runs.
`recovery` has no data binding (failure has no success output values), so its
declared input is absent; the protocol does not require inputs to be bound.

If `source` succeeds, `normal` runs through the active success edge. The
failure edge is inactive and passive, so `recovery` has no active edge and
settles `not_selected`.

## 5. Two active bindings for one input — `binding-conflict.yaml`

Both `a` and `b` are roots and succeed; both edges into `target` are active, and
both bind their `result` to `target`'s input `value`. The target rule detects
the duplicate binding and settles `target` `blocked` without executing.

## 6. Trigger on an unselected node — `not-selected-trigger.yaml`

`left` is selected only by the `left` route. If `decide` selects `right`,
`left` settles `not_selected`; the edge `left → observer` explicitly activates
on `not_selected`, so `observer` executes. If `decide` selects `left`, `left`
executes and the `not_selected` edge is inactive and passive, leaving `observer`
with no active incoming edge. If `left` instead fails, its edge to `observer` is
inactive and blocking, so `observer` settles `blocked`.

## Outcome matrix for one incoming edge

| Source settlement | Edge activation | Edge state |
|---|---|---|
| `success` | default / `outcomes: [success]`, no route constraint | active |
| `success` | `routes: [x]` and selected route is not `x` | inactive, passive |
| `success` | `outcomes: [failure]` | inactive, passive |
| `failure` | default / `outcomes: [success]` | inactive, **blocking** |
| `failure` | `outcomes: [failure]` | active |
| `not_selected` | default | inactive, passive |
| `not_selected` | `outcomes: [not_selected]` | active |
| `blocked` | default | inactive, **blocking** |
| `blocked` | `outcomes: [blocked]` | active |

A target executes only when all its incoming edges are resolved, at least one is
active, none is blocking, and no target input receives two bindings. These files
are reference examples, not claims about how a particular implementation produces
`success`, `failure`, `not_selected`, or `blocked`.
