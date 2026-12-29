# Node definitions and node behavior

English | [简体中文](node-definitions.zh.md)

The [SOP Graph Protocol](../protocol/sop-graph-v2.md) defines graph structure,
edge semantics, and settlement outcomes, and treats every node definition as a
node package with exact package dependencies. It does **not** define what a node
does. For dsh-sop, node behavior is defined by dsh-sop's own schemas for a node
definition's `spec` and a node instance's `config`, stored by
[design-time](design-time.md) in its node-definition catalog and interpreted by
[runtime](runtime.md). The protocol preserves those opaque objects without
interpreting or executing them.

This is the boundary in one table:

| Member | Owner | Meaning |
|---|---|---|
| `id`, `version` | protocol | The node package's identity; the version is immutable and a graph pins both |
| `inputs`, `outputs`, `routes` | protocol (v2) | Named ports and successful routes of the definition |
| `dependencies` | protocol (v2) | Exact-version requirements on other node packages; not graph edges, node instances, or dataflow |
| `definition` reference, `config` | protocol (v2) | An instance pins a definition; `config` is opaque |
| `spec` | dsh-sop | The node package's reusable work, acceptance criteria, package tests, and other implementation metadata, validated by dsh-sop's node-definition schema |
| node-instance settings (runtime overrides, retry, gate, check bindings) | dsh-sop | Per-use implementation data, carried in opaque `config` or dsh-sop structures |

## Node packages, versions, and sessions

`(id, version)` is an immutable node package version. Any change to work
instructions, ports, package dependencies, acceptance criteria, or runtime
requirements is a new version, not an in-place edit; graphs and runs pin exact
versions. A node package is resolved from the design-time node-definition
catalog. The complete definition closure of its `dependencies` must resolve, but
a required package need not be instantiated as a graph node; a package dependency
is not a graph edge and produces no execution order or dataflow.

A node package is not a runtime instance. A package has no session, attempt, or
run state: a node instance is the graph's execution unit, and its runtime starts
a fresh child Session for each attempt. Acceptance has two layers as well:
acceptance criteria, tests, and evaluation for a candidate package version are
design-time package metadata; checking output, sending work back, or parking at
a human gate during a run belongs to runtime check nodes and gates. dsh-sop's
node-package schema defines acceptance criteria and package tests in `spec`; the
protocol interprets none of these fields and sees only settlement outcomes,
selected routes, and output values.

## Agent work nodes

For a dsh-sop agent work node, the implementation-defined `spec` carries the
reusable work description. The target profile is:

| Field | Required | Meaning |
|---|---|---|
| `do` | yes | Instruction given to the fresh child Session that attempts the node |
| `output` | no | Human-readable description of the expected artifact; a hint, not a validation schema |

Everything else about running that work is dsh-sop policy, not `spec` behavior:
which provider/model/preset starts the child Session, retries, concurrency, time
limits, and a human gate live in node-instance `config` and version defaults.
Inputs and outputs are the protocol v2 ports; dsh-sop runtime supplies input
values from active bindings and reports the declared output values and any
selected route as part of the node's settlement.

```yaml
protocol: sop-graph/v2
kind: node-definition
id: extract-invoice
version: 2
inputs:
  - invoice_text
outputs:
  - record
spec:
  do: |
    Read the invoice text and extract its issuer, dates, line items, totals,
    and currency. State anything you cannot read instead of guessing.
  output: A JSON object with the extracted invoice fields.
```

Here the protocol sees a node definition with two protocol ports (`invoice_text`,
`record`), an opaque `spec`, and the identity `(extract-invoice, 2)`. dsh-sop's
design-time schema validates `spec.do` and `spec.output`; its runtime passes `do`
to the child agent and reads the settlement's outputs and route according to its
own execution contract. Neither field is a protocol member.

## Other dsh-sop node kinds

Check nodes, template references, and any future dsh-sop node kinds use the same
protocol envelope: a `node-definition` with `id`, `version`, optional ports,
routes, and exact package dependencies, and an opaque `spec`. Their reusable
behavior payload lives in `spec` under dsh-sop's implementation schema, and
their flow-local bindings live in node-instance `config` or other dsh-sop
structures. Their concrete behavior remains the implementation's concern; the
protocol does not define or inspect it.
The existing behavior decisions are those in ADR 0008 (template references),
ADR 0007 (human gates), and ADR 0009 (check nodes), and are legacy in name until
the design-time migration moves them under the protocol envelope.

## Conditions and dynamic subtasks

In dsh-sop, a route condition is part of the node's implementation behavior, not
a field in the protocol node-definition or graph envelope. The node's
implementation — for an agent node, the child agent deciding which declared route
it chose while following `spec.do`; for another node kind, that kind's behavior —
produces the selected route. dsh-sop runtime validates that choice and reports it
in the node's settlement. The protocol declares only the route names and lets
edges match them. The protocol's rationale for routes rather than an edge-level
`when` expression is in [SOP Graph Protocol v2, Section 1.3](../protocol/sop-graph-v2.md).

dsh-sop does not create **protocol** graph nodes at run time. A package dependency
likewise creates no node instance: a required package may be used inside the
node's implementation and is invisible to the graph; if it is to be visible, an
author must place a node instance and draw an edge. Template references
(`sub_sop` in today's legacy vocabulary) are expanded at run start according to
the referenced template version, before nodes execute. A `foreach` fan-out
(ADR 0015) defers its referenced version's expansion until its source task
settles, then expands that version once per item of a JSON list into ordinary
instances of the same run — recorded, gated, retried, and resumed as tasks,
under `<fan-out id>.<item id>.<task>` ids. That is still implementation-level
expansion of a template, not a change to a protocol graph document: the authored
protocol graph stays static. An agent work node may internally start tools or
subagents, but that work stays inside the node's execution and is invisible to
protocol graph structure. Dynamic fan-out or runtime-created subtask graphs
represented as *protocol* nodes would require new protocol-level semantics for
dynamic node instances, edges, and settlement; version 2 and this target profile
do not define them.

## Current implementation and target

Today the plugin defines node behavior in the legacy template task schema: `do`
is the child agent's instruction, `checks` holds check definitions, and `sub_sop`
is a template reference. That schema is an implementation of node behavior, not
part of the protocol. The target above moves the same implementation-owned
behavior into the protocol node definition's `spec` (and per-instance data into
`config`), while keeping identity, ports, routes, package dependencies, graph,
and edge semantics in the protocol. Migrating the code and stored templates is a
separate step.

The protocol examples use `spec.do` / `spec.output` as an illustrative
implementation payload for readability; those names belong to this dsh-sop
profile and are opaque to the protocol.
