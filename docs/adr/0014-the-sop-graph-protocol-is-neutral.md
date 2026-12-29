# The SOP Graph Protocol is neutral, and dsh-sop implements it

[简体中文](0014-the-sop-graph-protocol-is-neutral.zh.md)

_Status: accepted; not yet implemented. The plugin and stored files still use
the ADR 0012/0013 vocabulary until the migration lands._

An SOP needs a shared definition of its graph, but a neutral protocol must not
carry templates, catalogs, authoring workflows, runtime settings, or execution
semantics. Keeping those in one document had mixed the protocol with one
implementation's concerns. The protocol is now its own specification; dsh-sop is
one implementation of it, split into design-time and runtime.

**Decision.** The neutral protocol is the **SOP Graph Protocol, version 1**
(`sop-graph/v1`), specified in RFC style in
[docs/protocol/sop-graph-v1.md](../../docs/protocol/sop-graph-v1.md) with a
[Chinese version](../../docs/protocol/sop-graph-v1.zh.md), a
[JSON Schema](../../docs/protocol/sop-graph-v1.schema.json), and examples. It defines only:

- `node-definition` documents: `id`, `version`, and an implementation-defined
  opaque `spec`;
- `graph` documents: node instances (`id`, a `definition` reference by
  `(id, version)`, an optional opaque `config`) and edges (`from`, `to`);
- the serialization, identifier rules, well-formed graph rules, conformance, and
  schema for those.

The protocol defines no templates, template versions, catalogs, storage,
defaults, runtime configuration, retries, gates, checks, execution, or run
state. An edge only declares a dependency; satisfying it is an
implementation's job. Implementation-specific payloads live only in the opaque
`spec` and `config` objects, or outside the protocol documents.

dsh-sop implements the protocol in two separated sides, documented bilingually
under [docs/implementation](../../docs/implementation/README.md):

- **Design-time** authors and validates protocol graphs and node definitions and
  manages the dsh-sop objects around them — templates, append-only versions,
  catalogs, defaults, drafts, approval, storage, manual editing, and its own
  schemas for node kinds inside `spec`/`config`.
- **Runtime** parses a chosen SOP's protocol graph, resolves the exact node
  definition versions, instantiates the graph as a run, and executes it —
  dependency scheduling, fan-out/fan-in behavior, retries, human gates, checks,
  child Sessions, output, state, snapshots, resume, abort, and the catalog/UI.

dsh-sop must not add members to the protocol envelopes to express template
metadata, defaults, or execution settings; those belong in its template envelope
or in `spec`/`config`. ADR 0012's file/version storage and ADR 0013's YAML
authoring interface remain dsh-sop design-time concerns, with their current
`tasks` vocabulary being legacy until the design-time migration.

**Considered options**

- *Put templates, drafts, versions, defaults, and execution semantics into the
  protocol so one schema covers everything.* Rejected: that makes one
  implementation's catalog and runtime contract normative for every other
  implementation, and the protocol can no longer change independently.
- *Specify the node definition's contents (instruction, runtime settings, gates,
  checks) in the protocol.* Rejected: those describe one execution model. An
  opaque `spec` plus implementation schemas keeps the protocol neutral.
- *Combine the protocol and dsh-sop documentation in one file.* Rejected: the
  boundary that matters is exactly what this decision separates; one document
  invites the two layers to drift together again.
- *Publish the protocol in English only.* Rejected: the protocol and the
  implementation documents are provided in both English and Chinese.

**Consequences**

- The protocol docs and schema contain no template/envelope kinds or
  implementation vocabulary. The old `docs/protocol/sop-v1.*` draft, which mixed
  them, is removed and must not be used as a protocol reference.
- Changing graph structure or edge semantics requires a new protocol version;
  adding dsh-sop node behavior requires only an implementation change in
  `spec`/`config` or its template envelope.
- dsh-sop's current `tasks`/`depends_on` implementation is legacy in the
  protocol's terms. Migrating the code, files, tools, catalog, preview, resume,
  and UI to author/parse protocol graphs and resolve node definitions is a
  separate implementation step.
- The bilingual documents under `docs/protocol/` and
  `docs/implementation/` must stay in step with each other; the protocol and its
  schema are the only normative source for graph/node/edge structure.
