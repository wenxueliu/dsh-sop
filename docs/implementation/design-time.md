# Design-time

English | [简体中文](design-time.zh.md)

The design-time side of dsh-sop defines SOPs. It produces and stores two kinds of
protocol document — node definitions and graph documents — and manages the
dsh-sop objects that surround them. Design-time never executes an SOP; the
[runtime](runtime.md) does that.

Design-time reads and writes the neutral [SOP Graph Protocol](../protocol/sop-graph-v1.md)
but adds its own layers around it. The protocol document shapes stay exactly as
the protocol defines them; implementation data lives in the opaque `spec` and
`config` objects of those documents, or in dsh-sop's own template envelope.

## 1. Protocol objects design-time owns

### Node definitions

A dsh-sop node definition is a protocol `node-definition` document. Its `(id,
version)` is the reusable identity; its `spec` is validated by dsh-sop's own
schema and describes the work dsh-sop performs for that node. dsh-sop's node kinds — agent work, template references, and check nodes — and the work
description (instruction, expected output, and any reusable node-level data) are
dsh-sop schema concerns, not protocol members. The node-behavior profile, including
which `spec` fields define an agent work node, is documented in
[node-definitions.md](node-definitions.md). The protocol never interprets `spec`.

Design-time manages a node-definition catalog: it stores definitions, resolves
`(id, version)` references, decides which versions are available, and keeps them
reusable by many template versions. Nothing in the protocol requires that
catalog, its storage layout, or an immutability policy; those are dsh-sop
decisions.

### Graphs

Each template version contains one protocol `graph` document: node instances
with graph-local ids, `definition` references, and optional `config`, joined by
edges. dsh-sop authoring produces that graph and validates it against the
protocol (kind, members, references, acyclicity, and the other well-formed graph
rules) before its own validation runs.

## 2. dsh-sop-specific design-time layer

Around the protocol documents, design-time owns:

- **Templates and versions.** A template is the named SOP object with an
  identity, metadata, append-only versions, a current version, and an archive
  state. Each version wraps a protocol graph and optionally carries that
  version's dsh-sop defaults. The wrapper, its identity and version metadata,
  and the storage file are dsh-sop's template envelope — not a protocol
  document.
- **Node kind semantics.** dsh-sop defines the meaning of its node kinds in the
  implementation schema for `spec` and node `config`: the agent instruction and
  expected output of a work node; the target of a template reference; the checks,
  causes, and return targets of a check node; and per-instance overrides such as
  runtime settings, retry, and a human gate. These are dsh-sop features; the
  protocol sees only a reference and opaque objects.
- **Authoring workflow.** Drafts, preview, the confirmation/review card, create
  or append-version, metadata update, archive/unarchive, the YAML authoring
  document, online editing, and manual editing of a template file are all
  design-time surfaces. The protocol says nothing about any of them.
- **Catalog and storage.** The host catalog, template files, node definition
  storage, per-version defaults, catalog queries, and the SOPs page are host-side
  design-time concerns.
- **Validation and capability checks.** Design-time validates, in order: protocol
  structure and graph rules; dsh-sop's node definition and `config` schemas,
  template envelopes, defaults, and version rules; reference resolution
  (definitions and template references); and host runtime capability (provider,
  model, preset, expansion limits). The last three are implementation checks and
  must not be reported as protocol violations.

## 3. What design-time does not do

Design-time does not schedule or execute nodes, create child Sessions, hold
gates, retry work, or mutate a run. It produces the graph, node definitions, and
implementation objects that [runtime](runtime.md) consumes. It must not add
dsh-sop members to protocol `node-definition` or `graph` documents to express
template metadata, defaults, or execution settings; those belong in the template
envelope or in the implementation-defined `spec` and `config` objects.

## 4. Current implementation status

The plugin currently stores the legacy `tasks`/`depends_on` template vocabulary
(ADR 0012, ADR 0013). This document describes the target separation: dsh-sop
design-time will author and store protocol graphs and node definitions, with
its own envelope and schemas around them. Migrating the authoring surface, files,
catalog, and preview path to that shape is a separate implementation step.
