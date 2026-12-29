# dsh-sop as an implementation of the SOP Graph Protocol

English | [简体中文](README.zh.md)

dsh-sop is one implementation of the [SOP Graph Protocol version 1](../protocol/sop-graph-v1.md).
The protocol defines only the graph, node definitions, node instances, edges, and
their schemas. dsh-sop adds everything an implementation needs around that
graph. The two are kept apart on purpose: a protocol document contains no
dsh-sop templates, versions, catalogs, defaults, runtime settings, authoring
workflow, or execution state.

dsh-sop is split into two sides that read the protocol separately:

- **[Design-time](design-time.md)** — defines SOPs. It authors protocol graphs and
  node definitions, and manages the dsh-sop objects around them: templates,
  versions, node definition catalog, defaults, drafts, approval, and storage.
- **[Runtime](runtime.md)** — takes a chosen SOP from design-time, parses its
  protocol graph, instantiates its nodes, and executes them.

The protocol owns:

- the `sop-graph/v1` identifier and the two document kinds, `node-definition` and
  `graph`;
- node definition identity `(id, version)`, its opaque `spec`, and its document
  shape;
- graph node instances (`id`, `definition` reference, opaque `config`), edges
  (`from`, `to`), and the well-formed graph rules;
- the structural JSON Schema.

dsh-sop owns, and documents here and in its ADRs:

- templates: identity, name, metadata, append-only versions, current version,
  archive, and the storage/authoring rules (ADR 0012, ADR 0013);
- the node definition catalog and the dsh-sop schema for `spec` ([node-definitions.md](node-definitions.md)), including its node kinds and work description;
- the dsh-sop schema for node instance `config`: per-instance settings, gates,
  checks, and any other flow-local data;
- the dsh-sop template envelope that wraps a protocol graph for a version, plus
  version defaults and the authoring YAML used by tools and files;
- preview/approval/create, manual and online editing, capability checks, and
  reference resolution;
- all execution semantics and state: scheduling, concurrency, fan-out and
  fan-in behavior, retries, gates, checks, child Sessions, outputs, run records,
  resume, abort, and the catalog and UI.

| Protocol resource | In design-time | In runtime |
|---|---|---|
| Node definition `(id, version, spec)` | A reusable work definition, authored and catalogued by dsh-sop; `spec` is dsh-sop's schema | Resolved to the exact definition version and used to instantiate a node |
| Graph (`nodes`, `edges`) | The graph of one template version | Parsed, validated, expanded, and snapshotted for a run |
| Node instance (`id`, `definition`, `config`) | A node placed in the template version, with dsh-sop per-instance `config` | A runtime node with attempts and state; its id may become qualified by template-reference expansion |
| Edge (`from`, `to`) | An authored dependency in the template graph | A precedence constraint read by the scheduler |

The protocol treats `spec` and `config` as opaque objects. dsh-sop validates
them with its own schemas; it must not add members to the protocol envelopes
themselves. A protocol-conforming dsh-sop graph is still valid even if its
dsh-sop node definitions are absent from that document — dsh-sop resolves them
from its own definition catalog.

**Status.** The plugin now implements the final design: protocol-shaped
`sop-graph/v2` graphs embedded in template versions, immutable node definition
versions, the final main-session runtime, and the pages/tools over those
records. The protocol itself does not depend on those implementation choices.
