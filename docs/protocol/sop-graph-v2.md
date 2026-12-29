# SOP Graph Protocol — Version 2 (Node Packages and Conditional Edges)

```text
Document:            SGP-2
Protocol identifier: sop-graph/v2
Status:              Draft specification
Schema:              sop-graph-v2.schema.json
Updates:             SGP-1 (sop-graph/v1)
```

English | [简体中文](sop-graph-v2.zh.md)

## Status of This Memo

This document specifies version 2 of the SOP Graph Protocol. It extends version
1 ([SGP-1](sop-graph-v1.md)) by making a node definition an immutable node
package with exact package dependencies, and by adding **conditional edges,
named routes, settlement outcomes, and edge data bindings**. Everything in SGP-1
applies unless this document changes or adds to it. Version 1 is not modified by
this document.

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD",
"SHOULD NOT", "RECOMMENDED", "MAY", and "OPTIONAL" are to be interpreted as
described in BCP 14 [RFC2119] [RFC8174] when, and only when, they appear in all
capitals.

## Abstract

Version 2 keeps the version 1 structure — node definitions and a graph of node
instances and edges — and treats a node definition as a **node package**: a
reusable unit fixed by `(id, version)` that declares an interface and exact
package dependencies. A node definition may declare named input and output
ports, routes, and exact dependencies on other node packages; package
dependencies are availability and reuse requirements, not graph nodes or edges.
A graph places node instances, each pinned to an exact definition version, and
makes an edge a conditional, optionally data-carrying dependency. A node instance
settles with a **settlement outcome** (`success`, `failure`, `not_selected`, or
`blocked`) and, on success, with at most one selected route. An edge is
**active** only when its activation condition matches the source's settlement;
inactive edges are **blocking** when the source failed or was blocked, and
**passive** otherwise. A node with incoming edges waits for all of them to
resolve and settles according to whether any edge is active or blocking. An
active edge may carry explicit bindings from source output ports to target input
ports.

The protocol fixes these package identities, interfaces, dependencies, and graph
semantics only. What a node does, how it is packaged and resolved, whether and
how sessions are isolated or reused, how output is judged and accepted, and how
versions are proposed, evaluated, or promoted remain implementation concerns.
Packages evolve by publishing a new version; the protocol defines no in-place
rewrite.

## Table of Contents

1. [Introduction](#1-introduction)
2. [Terminology](#2-terminology)
3. [Protocol Identifier and Inherited Rules](#3-protocol-identifier-and-inherited-rules)
4. [Node Definition Additions](#4-node-definition-additions)
5. [Edge Additions](#5-edge-additions)
6. [Settlement and Edge Semantics](#6-settlement-and-edge-semantics)
7. [Data Bindings](#7-data-bindings)
8. [Branch, Fan-out and Fan-in](#8-branch-fan-out-and-fan-in)
9. [Well-Formed Graph Rules](#9-well-formed-graph-rules)
10. [Conformance](#10-conformance)
11. [Versioning and Extensibility](#11-versioning-and-extensibility)
12. [Security Considerations](#12-security-considerations)
13. [IANA Considerations](#13-iana-considerations)
14. [References](#14-references)
15. [Appendix A. Examples](#appendix-a-examples)
16. [Appendix B. Edge scenarios](#appendix-b-edge-scenarios)

## 1. Introduction

SGP-1 models an edge as a directed dependency with no condition or data. Version
2 keeps that as the default behavior and adds four optional capabilities:

- **node packages** — a node definition is a fixed-version package that may
  declare interface ports, routes, and exact package dependencies; a graph
  pins definitions through node instances, and package dependencies are not
  execution edges;
- **named routes** on node definitions — a node that can decide between named
  outcomes declares them, and on success selects one;
- **edge activation** — an edge can state which settlement outcomes activate it
  and which selected routes activate it;
- **edge data bindings** — an edge can name which source output ports feed which
  target input ports.

The target rule is fixed in this version: a node with incoming edges waits until
every incoming edge has resolved, then runs if at least one edge is active and
none is blocking. Alternate join policies (any, quorum, race) are outside
version 2. Package dependencies do not affect this rule: they create no node
instance and impose no execution order.

### 1.1 Out of scope

In addition to the exclusions of SGP-1, version 2 does not define:

- join policies other than "wait for every incoming edge to resolve";
- looping graphs or cycles (the graph remains a DAG);
- dynamic creation or mutation of nodes or edges at run time, including
  runtime-instantiated subtask graphs;
- expression languages for conditions (conditions are expressed through
  declared outcomes and routes, not arbitrary scripts);
- types, schemas, required-ness, or validation rules for port values;
- how a node selects a route, or how its `spec` or `config` are interpreted;
- package registries, version ranges, dependency resolution policy, package
  publication, or dependency upgrades;
- acceptance criteria, test suites, evaluators, version promotion, or node
  package evolution;
- the number of attempts, whether each attempt uses a fresh session, or session
  isolation and reuse; these belong to the runtime, not to the package or graph;
- retries, timeouts, human gates, checks, budgets, or run records.

### 1.2 Conditions and dynamic graphs

A condition in version 2 is not a predicate expression. A node definition
declares route names; the implementation that executes the node chooses one of
them on a successful settlement; an edge is route-conditioned when its
`activation.routes` contains the selected route. The decision logic that produces
that route is part of the node's implementation behavior (its opaque `spec` and
runtime), not of the graph document. Version 2 has no `when` expression or script
field; all possible route names and all edges are fixed at design time.

The graph is static. Every node instance and edge exists before the run starts; a
run may activate a subset of edges and settle unselected targets `not_selected`,
but it cannot add, remove, or rewrite nodes or edges. Dynamic subtasks are
therefore not represented as protocol graph nodes in version 2. A subtask that a
node starts internally is part of that node's opaque behavior, not a graph node
or edge. Static template expansion before execution is likewise an implementation
concern. Runtime creation of graph nodes or edges would require a new protocol
version with semantics for their identity, edges, and settlement.

### 1.3 Why routes instead of a `when` expression

A `when` member would have to answer questions this version deliberately leaves
to the implementation: which values a condition may read (source output ports,
inputs, run parameters, external state), what operators and value comparisons
mean, what happens when a value is missing or the wrong type, when the condition
is evaluated relative to source settlement and bindings, and how several guards
interact. If the protocol defines all of those, it adds a full expression
language, type rules, and an evaluator to a graph protocol whose port values are
currently opaque JSON. If it leaves them to the implementation, the protocol can
no longer validate conditions or tell two conforming readers what an active edge
means; conformance becomes implementation-specific.

Named routes avoid that choice. The node implementation makes the decision and
reports one identifier from a closed, declared set. The protocol can validate
that identifier, make edge activation deterministic, enforce one selected route
on success, and represent the decision in a run record or checkpoint. The
condition itself still exists; it lives in the node's implementation behavior
(`spec` and runtime), not in an expression field on the graph.

The tradeoff is real: a graph cannot write a data predicate over a node's output
unless that node produces a route. If graph-authored conditions over outputs are
required, the clean design is a new protocol version with an explicit guard model
— its visible data, operators, value comparisons, missing-value behavior,
evaluation timing, and multi-guard rules — not an opaque `when` string. If a node
only needs to choose a branch, declaring routes and selecting one satisfies the
need without adding a second expression language to the protocol.

## 2. Terminology

Terms from SGP-1 keep their meaning. Additions:

**Node package**
: A node definition considered as a reusable, versioned unit. In this document
  `node-definition` is the document kind, and node package names the same
  resource when its version, interface, and package dependencies matter. A
  package is not a run, node instance, attempt, or session.

**Package dependency**
: A requirement a node package places on another node package at an exact
  `(id, version)`, declared in `dependencies`. It is an availability and reuse
  requirement, not a graph node or edge, and it carries no execution order or
  data.

**Definition closure**
: The set of node packages reachable from a graph's node definition references
  by following `dependencies` transitively, including those references
  themselves. The whole closure MUST resolve before a graph is usable;
  dependencies do not become node instances.

**Settlement outcome**
: The single outcome with which a node instance settles: `success` (its work
  finished successfully), `failure` (its work was attempted and failed),
  `not_selected` (it did not run because no incoming edge was active and none was
  blocking), or `blocked` (it did not run because an incoming edge was blocking,
  or its data bindings conflicted).

**Selected route**
: On a `success` settlement of a node whose definition declares `routes`, exactly
  one route identifier declared by that definition. A route is selected by the
  implementation, not by this protocol. Other settlement outcomes have no
  selected route.

**Active edge**
: An edge whose activation condition matches its source's settlement outcome
  and, when specified, its selected route. Only an active edge contributes to
  making its target run and to delivering bound data.

**Inactive edge**
: An edge whose activation condition does not match. An inactive edge is
  **blocking** if its source's settlement outcome is `failure` or `blocked`;
  otherwise it is **passive**.

**Port**
: A declared input or output name on a node definition. Input ports and output
  ports are separate namespaces. A port value is an opaque JSON value.

**Binding**
: A pair of one output port name on the source definition and one input port
  name on the target definition, declared on an edge. Bindings carry data only
  when the edge is active.

## 3. Protocol Identifier and Inherited Rules

The protocol identifier is `sop-graph/v2`. Every document declares it with
`protocol: sop-graph/v2` and one of the same two `kind` values as SGP-1:
`node-definition` or `graph`.

Serialization (one YAML 1.2 document, JSON-compatible data model, no anchors,
aliases, custom tags, duplicate keys, or unknown members), identifier rules,
node instance structure, base graph rules, definition resolution, and the JSON
Schema conventions of SGP-1 apply unchanged. The schema for this version is
[`sop-graph-v2.schema.json`](sop-graph-v2.schema.json).

A version 2 reader MUST require the exact `protocol` value `sop-graph/v2` and
MUST reject a v1 document presented as v2. An implementation MAY additionally
support version 1, but each document is interpreted only under its declared
protocol version.

## 4. Node Definition Additions

A `node-definition` document in version 2 may carry four additional optional
members. When present, `inputs`, `outputs`, and `routes` are non-empty arrays of
unique identifiers; `dependencies` is a non-empty array of unique definition
references.

| Member | Type | Required | Meaning |
|---|---|---|---|
| `inputs` | array of identifiers | no | Named input ports this definition accepts |
| `outputs` | array of identifiers | no | Named output ports a successful settlement of this definition provides |
| `routes` | array of identifiers | no | Named outcomes this definition may select on a successful settlement |
| `dependencies` | array of definition references | no | Other node packages this package requires at exact versions; not graph edges |

The base members (`protocol`, `kind`, `id`, `version`, `spec`) are unchanged; as
in SGP-1, `spec` is opaque to the protocol. An absent array means no ports,
routes, or package dependencies. Duplicate names or references in any one array
are invalid.

If `routes` is present, a `success` settlement of a node instance using this
definition MUST select exactly one identifier from the declared `routes`. A
settlement that cannot select a declared route MUST NOT be `success`; an
implementation that cannot produce a route settles as `failure`. A failure,
`not_selected`, or `blocked` settlement carries no selected route.

On a `success` settlement, the implementation MUST make a JSON value available
for every declared output port. Port names are the only thing this protocol fixes
about data; values, types, and their validation are implementation-defined.

### 4.1 Where node behavior lives

This protocol does not define what a node does. That behavior belongs to the
implementation that resolves its node definition, which reads the definition's
opaque `spec` (and, for a particular node instance, its opaque `config`) under
its own schema and execution rules. A conforming protocol reader preserves `spec`
and `config` without interpreting or executing them; the protocol fixes only the
identity, the optional ports, routes, and package dependencies, and the graph and
settlement semantics above. The scenarios in Appendix B put human-readable
instructions into `spec` under one implementation's field names (`do`, `output`)
so the examples can be read as work; those field names are illustrative
implementation payload, not protocol members.

### 4.2 Node packages and graph instances

Version 2 treats every node definition as a node package. Its `(id, version)`
identifies a package version; `inputs`, `outputs`, and `routes` are its
interface, `dependencies` are its package requirements, and `spec` carries
implementation metadata. A package does not execute: a graph places node
instances, each pinned to an exact definition version, and a node instance is
what a run executes and settles. Multiple instances in one graph or across runs
may independently reference the same package version.

The content of a node package version is fixed. Within one resolution scope, a
`(id, version)` MUST denote one definition; any change to behavior, interface,
package dependencies, or implementation metadata MUST use a new version. Version
1 left immutability to the implementation; version 2 requires version identity
to be fixed. The protocol does not define where versions live, how they are
published, or who may publish them.

The protocol does not define sessions, attempts, isolation, concurrency, retries,
human gates, acceptance criteria, test suites, evaluation, promotion, or
rollback. An implementation may run each attempt in a fresh isolated session and
judge results against package-level or run-level acceptance criteria when a node
executes or afterwards; those are implementation matters, not protocol members.
The protocol observes, from an executed node, its settlement outcome, any
selected route, and its declared output values; a success decision may
incorporate implementation-owned acceptance, which the protocol does not define.
Multiple node instances may run in parallel, and the protocol does not say
whether they share or isolate an execution environment.

Node packages evolve by publishing a new version. The protocol provides no
in-place modification of a node package or graph. Proposing, evaluating,
accepting, promoting, or rolling back a candidate version is implementation
policy and does not change exact references already pinned by a graph.

### 4.3 Package dependencies

A `dependencies` entry is a definition reference containing exactly `id` and
`version`, both required and naming an exact version. It declares that the node
package requires another node package to be available; it expresses no range,
tag, or `latest`. It is an availability and reuse requirement, not a graph node,
graph edge, instance `config`, or run instruction. Resolution policy, version
ranges, and upgrades belong to the design-time or resolution domain; protocol
documents carry only resolved exact references.

A package dependency creates no node instance, does not require the dependency
to execute before an edge into this node, produces no dataflow, and binds no
port. Only edges, as defined in Section 5, produce execution order and
bindings. If a package implementation uses a required package internally, that
belongs to the implementation's opaque behavior; the protocol models no nested
invocation and shows no internal node in the graph. If it is to be visible in the
graph, an author must place a node instance and draw the edge explicitly.

Package dependencies are transitive: a required definition brings its own
declared dependencies, if any. An implementation MUST resolve the complete
definition closure before treating a package or graph as usable; any unresolved
direct or transitive dependency makes the graph unusable (Section 9). A required
package need not appear as a node in the graph.

An example:

```yaml
protocol: sop-graph/v2
kind: node-definition
id: review-invoice
version: 1
inputs: [label]
outputs: [finding]
dependencies:
  - id: invoice-labels
    version: 1
spec:
  # implementation metadata
```

Here `review-invoice` requires version 1 of `invoice-labels`. That declaration
places no `invoice-labels` instance in a graph and adds no edge.

## 5. Edge Additions

A `graph` document in version 2 may give each edge two additional optional
members:

| Member | Type | Required | Meaning |
|---|---|---|---|
| `activation` | object | no | When this edge is active |
| `bindings` | array of binding pairs | no | Source output ports to deliver to target input ports when active |

An edge's `activation` object may contain:

| Member | Type | Required | Meaning |
|---|---|---|---|
| `outcomes` | array of settlement outcomes | no | Outcomes of the source that activate the edge; default `[success]` |
| `routes` | array of identifiers | no | Routes that activate the edge; default: any selected route |

Each array is non-empty and has unique entries. The members of a `routes` array
MUST all be declared in the source definition's `routes`. When `routes` is
declared on the source definition, a `success` settlement always selects one
route; an edge without `routes` is unaffected by which route was selected, and an
edge with `routes` is active on success only if the selected route is in its list.

If `routes` is present, the edge's effective `outcomes` MUST be exactly `[success]`
(absent means `[success]`). Routes are defined only for a successful settlement,
so combining `routes` with another outcome is invalid.

A `bindings` entry is a mapping with exactly `output` and `input`, both
identifiers. The `output` name MUST be declared in the source definition's
`outputs`, and `input` MUST be declared in the target definition's `inputs`. The
same target input MUST NOT appear twice within one edge. If `bindings` is
present, the edge's effective `outcomes` MUST be exactly `[success]`.

## 6. Settlement and Edge Semantics

A run has no cycles; every node instance settles at most once. A node with no
incoming edges is a root and executes when the run starts. Every other node
instance waits until every edge into it has resolved (that is, until every source
has settled and the edge is active or inactive), and then settles as follows:

1. If any incoming edge is **blocking**, the node settles `blocked` without
   executing.
2. Otherwise, if no incoming edge is active, the node settles `not_selected`
   without executing.
3. Otherwise, if bindings from the active incoming edges assign the same target
   input name more than once, the node settles `blocked` without executing.
4. Otherwise, the node executes. An executed node settles `success` or `failure`;
   on `success`, if its definition declares routes, it also selects exactly one
   declared route.

Nodes with no incoming edges always execute; a root is never `not_selected` or
`blocked` by the rules above.

### 6.1 Edge resolution

When its source settles, an edge is evaluated once. It is **active** when both:

- the source's settlement outcome is in its effective `outcomes` (default
  `[success]`); and
- if `routes` is present, the source settled `success` and its selected route is
  in the edge's `routes` list.

Otherwise the edge is inactive. An inactive edge is **blocking** when the source's
outcome is `failure` or `blocked`; every other inactive edge is passive.

This gives failure propagation a precise shape: a failed node makes its default
(success) outgoing edges blocking, so downstream nodes settle `blocked`; an edge
whose `outcomes` includes `failure` is instead active and can start recovery work.
Unselected branches produce `not_selected` settle outcomes, whose default edges
are passive and therefore do not block a merge. An inactive route-conditioned
edge from a successful source is passive, not blocking.

### 6.2 Outcomes and routes at the boundary

The protocol defines the outcome vocabulary, not the mechanism that produces it.
An implementation may retry a node, delay it at a person's gate, or apply any
other policy in its own schema; when the node settles, it reports exactly one of
the four outcomes above. A node whose definition declares routes reports its
selected route only on `success`. Settlements of `failure`, `not_selected`, and
`blocked` carry no route, so edges conditioned on a route cannot be active for
those outcomes.

An implementation MUST make the settlement outcome and selected route (when any)
deterministic for a given execution, so that edge activity and the resulting
bindings are reproducible. How it records those facts, and how much of them a run
log keeps, is implementation-defined.

## 7. Data Bindings

Only active incoming edges deliver data. For each active incoming edge, each
binding pair takes the JSON value of its source `output` port on the source's
`success` settlement and provides it as the target's `input` port value when the
target executes. Bindings of inactive edges are ignored. An edge without
`bindings` delivers no data even when active: it is a control dependency.

A node definition's declared inputs are a namespace available to bindings, not a
required-input declaration. If an input has no binding from an active incoming
edge, it has no value; whether the node implementation requires it, defaults it,
or rejects its absence is outside this protocol. Values are opaque JSON; the
protocol does not validate types or shapes. Port name mismatches are invalid
graph references and MUST be rejected (Section 9).

## 8. Branch, Fan-out and Fan-in

**Branch.** A node whose definition declares `routes` chooses exactly one route on
success. Outgoing edges whose `routes` list contains that route become active;
those whose `routes` list does not are inactive and passive. Because the selected
route is unique, route-conditioned edges to different targets are mutually
exclusive; targets on unselected routes settle `not_selected` and propagate that
as passive edges. A route may instead match no outgoing edge, in which case no
target is selected from that outcome.

**Fan-out.** Multiple outgoing edges from one node can be active for the same
settlement. Without `routes`, every success edge is active on success; with
`routes`, every edge whose list contains the selected route is active. All active
targets may proceed within the same run.

**Fan-in.** A target with several incoming edges waits for all of them to
resolve. It runs when at least one is active and none is blocking. For a branch
merge this means the selected branch's active edge and the unselected branch's
passive edge are both resolved, and the merge proceeds; if the selected branch
failed, its blocking edge settles the merge `blocked`. An edge on `failure` or
`blocked` is active and can instead make a recovery target run.

Join modes other than the fixed rule in Section 6 are not part of version 2.

## 9. Well-Formed Graph Rules

All well-formedness rules of SGP-1 apply, plus:

1. Every name in a node definition's `inputs`, `outputs`, or `routes` is unique
   within its array; every definition reference in `dependencies` is unique; and
   each array is non-empty when present.
2. Every definition a graph's node instances reference, and every definition in
   the complete definition closure of those references, resolves to an exact
   `(id, version)`. Any unresolved direct or transitive package dependency makes
   the graph invalid.
3. A node instance's `id` remains unique in the graph and every edge still names
   existing nodes in the same graph; edges remain unique by `(from, to)`, have no
   self-loop, and the graph is acyclic.
4. Every `routes` name on an edge is declared in the resolved source definition's
   `routes`; an edge with `routes` but a source definition with no routes is
   invalid.
5. Every binding `output` is declared in the resolved source definition's
   `outputs`; every binding `input` is declared in the resolved target
   definition's `inputs`. An edge with `bindings` but a definition missing the
   ports is invalid.
6. Within one edge, no target input appears in more than one binding. (Two
   active edges filling the same target input are not a static graph error; they
   settle the target `blocked` at run time, Section 6.)
7. An edge whose effective `outcomes` is not exactly `[success]` has neither `routes`
   nor `bindings`.
8. Duplicate keys/members and unknown members are rejected as in SGP-1.

Rules 2 and 4–5 require resolved definitions. An implementation MUST resolve a
graph's definition closure before declaring the graph usable and MUST report an
unresolved reference, an undeclared port/route, or a missing package dependency
as invalid. A package dependency need not have a node instance in the graph.

## 10. Conformance

A conforming v2 reader MUST:

1. require `protocol: sop-graph/v2` and a valid `kind`, validate the schema, and
   reject unknown members at every non-opaque mapping;
2. resolve nodes' `definition` references to exact `(id, version)` values and
   resolve the complete definition closure of each reference, treating one
   `(id, version)` within a resolution scope as one fixed-content node package
   and never silently substituting a different version or different content
   under the same version;
3. enforce all of SGP-1's graph rules and the additional rules of Section 9;
4. preserve `spec` and `config` as opaque JSON objects;
5. not treat `dependencies` as graph nodes, edges, execution order, or dataflow;
   only edges and bindings act as Sections 5–8 define;
6. interpret edge activity, blocking/passive inactivity, target settlement,
   route matching, and data binding exactly as Sections 6–8 define; and
7. not reinterpret an unknown protocol version or silently fall back to v1.

A conforming writer emits `sop-graph/v2`, the complete member set defined here,
and no unknown members at non-opaque levels. Every `dependencies` entry it emits
is an exact-version definition reference. The schema in
[`sop-graph-v2.schema.json`](sop-graph-v2.schema.json) describes structure; the
rules of this document are normative where the schema cannot express them.

Conformance still does not require any particular authoring surface, storage,
node package registry, dependency-resolution implementation, schedule, execution
mechanism, session management, acceptance evaluation, version-promotion process,
retry policy, or run record.

## 11. Versioning and Extensibility

Adding, removing, or changing a required or allowed member, a settlement outcome,
an activation rule, a target rule, a binding rule, or a package-dependency rule
requires a new protocol identifier. Version 2 extends version 1 without changing
version 1; `sop-graph/v1` documents remain governed by SGP-1.
Implementation-specific behavior continues to live in opaque `spec` and
`config`, and must not be used to smuggle in different edge semantics.

A node package version is immutable: all protocol-defined members of a version
(its interface and package dependencies) and its opaque `spec` are fixed content
of that version. Changing any of them produces a new version.
Evolution of a node package therefore means publishing a new version; a graph
pins exact versions and is never redirected to a later one. Version ranges,
`latest`, tags, and upgrade selection are not protocol values; they are
design-time or resolution-domain policy and MUST be resolved into exact
references before being written into a protocol document.

Version 2 strengthens version identity relative to version 1: SGP-1 left it to
the implementation whether definition versions are immutable, while version 2
requires one `(id, version)` to always denote the same content within a
resolution scope. How versions are proposed, evaluated, promoted, or rolled back
is implementation-defined; the protocol does not specify those processes.

## 12. Security Considerations

Activation outcomes and selected routes can encode decisions that determine which
work runs and what data reaches a target. An implementation SHOULD validate that
outcomes and routes come from its own execution model, MUST reject undeclared
routes and ports before use, and SHOULD enforce document and graph limits.
Opaque port values and `spec`/`config` objects may come from untrusted sources and
must receive the same authorization and sandboxing as any other input. A node
package and its dependencies form a definition closure that may also come from
untrusted sources: an implementation MUST validate the whole closure as untrusted
input, apply the same authorization, provenance, and integrity rules as for any
executable extension, and MUST NOT let different content under the same version,
or a new version, replace an already pinned reference. This protocol still
supplies no authentication, integrity, or confidentiality; those must come from
the catalog, registry, or storage system carrying the documents.

## 13. IANA Considerations

This document has no IANA actions.

## 14. References

Normative references are those of SGP-1, including BCP 14 ([RFC2119],
[RFC8174]), JSON ([RFC8259]), YAML 1.2, and JSON Schema 2020-12. SGP-1 is
normative for every rule not changed here: [SGP-1](sop-graph-v1.md).

## Appendix A. Examples

- [`examples/v2/graph.yaml`](examples/v2/graph.yaml) — a graph with a route
  branch, active and passive edges, data bindings, and a merge that waits for
  both branches.
- [`examples/v2/`](examples/v2/) — the node definitions that the graph
  references, including `routes`, `inputs`, `outputs`, and `dependencies`.
  `review-invoice` declares a package dependency on `invoice-labels`; that
  package appears as no graph node and produces no edge.

The outcomes and route selection shown by these examples are illustrative; the
protocol does not define how the implementation chooses them. The graphs and
their step-by-step outcomes are expanded in Appendix B and in
[`examples/v2/scenarios/`](examples/v2/scenarios/README.md).

## Appendix B. Edge scenarios

This appendix makes Sections 6–8 concrete. Every document below is a
`sop-graph/v2` document and is also stored under
[`examples/v2/scenarios/`](examples/v2/scenarios/README.md). The shared node
definitions are:

```yaml
# step.yaml
protocol: sop-graph/v2
kind: node-definition
id: step
version: 1
inputs: [value]
outputs: [result]
spec:
  do: |
    Take the input value and return a short text result.
  output: A short text result.
```

```yaml
# router.yaml
protocol: sop-graph/v2
kind: node-definition
id: router
version: 1
inputs: [value]
outputs: [result]
routes: [left, right]
spec:
  do: |
    Inspect the input value. If it contains the word "urgent", choose route
    "left"; otherwise choose route "right". Return that route together with
    a short text result.
  output: The chosen route and a short text result.
```

```yaml
# merge.yaml
protocol: sop-graph/v2
kind: node-definition
id: merge
version: 1
inputs: [left, right]
outputs: [result]
spec:
  do: |
    Combine the inputs that are available into one short text result.
  output: A short text result.
```

The `spec` members (`do`, `output`) are an **illustrative implementation
payload**, not protocol members. They are written out so each node's behavior is
readable; the protocol treats the whole `spec` object as opaque and never
interprets or executes it (Section 4.1).

Each scenario assumes that every node that executes succeeds and supplies its
declared outputs unless the text says otherwise. "The router selects `left`"
means an implementation's successful settlement of that node chose route `left`;
how it chooses is implementation-defined.

### B.1 Fan-out and fan-in (`fan-out-fan-in.yaml`)

```yaml
protocol: sop-graph/v2
kind: graph
nodes:
  - { id: source, definition: { id: step, version: 1 } }
  - { id: left, definition: { id: step, version: 1 } }
  - { id: right, definition: { id: step, version: 1 } }
  - { id: merge, definition: { id: merge, version: 1 } }
edges:
  - { from: source, to: left, bindings: [{ output: result, input: value }] }
  - { from: source, to: right, bindings: [{ output: result, input: value }] }
  - { from: left, to: merge, bindings: [{ output: result, input: left }] }
  - { from: right, to: merge, bindings: [{ output: result, input: right }] }
```

`source` is a root and runs. Its two default success edges both become active
when `source` succeeds: `left` and `right` run. `merge` waits for both incoming
edges. With both branches succeeding, both edges are active, the two bindings
fill `merge`'s `left` and `right` inputs, and `merge` runs.

If `left` fails while `source` and `right` succeed, `left → merge` is inactive and
**blocking** (source outcome `failure`); `right → merge` is active. `merge` then
settles `blocked` and does not run: an unhandled failed branch propagates through
the join. If `source` fails, both default out-edges are blocking, so `left`,
`right`, and then `merge` settle `blocked` in turn.

### B.2 Branch and merge (`branch-merge.yaml`)

```yaml
protocol: sop-graph/v2
kind: graph
nodes:
  - { id: decide, definition: { id: router, version: 1 } }
  - { id: left, definition: { id: step, version: 1 } }
  - { id: right, definition: { id: step, version: 1 } }
  - { id: merge, definition: { id: merge, version: 1 } }
edges:
  - { from: decide, to: left, activation: { routes: [left] }, bindings: [{ output: result, input: value }] }
  - { from: decide, to: right, activation: { routes: [right] }, bindings: [{ output: result, input: value }] }
  - { from: left, to: merge, bindings: [{ output: result, input: left }] }
  - { from: right, to: merge, bindings: [{ output: result, input: right }] }
```

If `decide` selects `left` and `left` succeeds, `decide → left` is active and
`decide → right` is inactive and passive. `right` therefore settles
`not_selected`, and its edge `right → merge` is passive. `merge` waits until both
`left → merge` (active) and `right → merge` (passive) resolve, then runs with only
its `left` input bound. If `left` fails, `left → merge` is blocking and `merge`
settles `blocked`. Selecting `right` is symmetric. If `decide` fails, both
route-constrained edges are inactive and blocking, so both branches and `merge`
settle `blocked`.

### B.3 A route that selects no edge (`route-not-covered.yaml`)

```yaml
protocol: sop-graph/v2
kind: graph
nodes:
  - { id: decide, definition: { id: router, version: 1 } }
  - { id: left, definition: { id: step, version: 1 } }
edges:
  - { from: decide, to: left, activation: { routes: [left] }, bindings: [{ output: result, input: value }] }
```

If `decide` succeeds and selects `right`, the only route-conditioned edge
`decide → left` is inactive and passive. `left` now has no active incoming edge
and no blocking one, so it settles `not_selected` without running. If `decide`
selects `left`, `left` runs normally.

### B.4 Failure recovery (`failure-recovery.yaml`)

```yaml
protocol: sop-graph/v2
kind: graph
nodes:
  - { id: source, definition: { id: step, version: 1 } }
  - { id: normal, definition: { id: step, version: 1 } }
  - { id: recovery, definition: { id: step, version: 1 } }
edges:
  - { from: source, to: normal, bindings: [{ output: result, input: value }] }
  - { from: source, to: recovery, activation: { outcomes: [failure] } }
```

If `source` fails, the default success edge `source → normal` is inactive and
blocking, so `normal` settles `blocked`. The failure edge `source → recovery` is
active, so `recovery` runs. That edge has no bindings (a failure produces no
`success` output values), so `recovery`'s `value` input is unbound; the protocol
does not require inputs to be present. If `source` succeeds, `normal` runs and the
failure edge is inactive and passive, so `recovery` has no active incoming edge
and settles `not_selected`.

### B.5 Two active bindings for one input (`binding-conflict.yaml`)

```yaml
protocol: sop-graph/v2
kind: graph
nodes:
  - { id: a, definition: { id: step, version: 1 } }
  - { id: b, definition: { id: step, version: 1 } }
  - { id: target, definition: { id: step, version: 1 } }
edges:
  - { from: a, to: target, bindings: [{ output: result, input: value }] }
  - { from: b, to: target, bindings: [{ output: result, input: value }] }
```

`a` and `b` are roots and both succeed. Both edges into `target` are active and
both bind their `result` to `target`'s input `value`. The target rule detects the
duplicate input binding and settles `target` `blocked` without executing.

### B.6 Triggering on an unselected node (`not-selected-trigger.yaml`)

```yaml
protocol: sop-graph/v2
kind: graph
nodes:
  - { id: decide, definition: { id: router, version: 1 } }
  - { id: left, definition: { id: step, version: 1 } }
  - { id: observer, definition: { id: step, version: 1 } }
edges:
  - { from: decide, to: left, activation: { routes: [left] } }
  - { from: left, to: observer, activation: { outcomes: [not_selected] } }
```

If `decide` selects `right`, `decide → left` is passive, `left` settles
`not_selected`, and `left → observer` explicitly activates on `not_selected`;
`observer` runs. If `decide` selects `left`, `left` succeeds and its
`not_selected` edge is inactive and passive, so `observer` has no active edge and
settles `not_selected`. If `left` fails, its edge to `observer` is inactive and
blocking, so `observer` settles `blocked`.

### B.7 One-edge quick reference

| Source settlement | Edge declaration | Edge state |
|---|---|---|
| `success` | default / `outcomes: [success]`, no route constraint | active |
| `success` | `routes: [x]`, selected route is not `x` | inactive, passive |
| `success` | `outcomes: [failure]` | inactive, passive |
| `failure` | default / `outcomes: [success]` | inactive, **blocking** |
| `failure` | `outcomes: [failure]` | active |
| `not_selected` | default | inactive, passive |
| `not_selected` | `outcomes: [not_selected]` | active |
| `blocked` | default | inactive, **blocking** |
| `blocked` | `outcomes: [blocked]` | active |

The final step at a target is always: all incoming edges resolved; any blocking
edge → `blocked`; else any active edge → execute; else `not_selected`; a
duplicate input binding from active edges also settles the target `blocked`.

