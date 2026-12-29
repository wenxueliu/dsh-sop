# SOP Graph Protocol — Version 1

```text
Document:            SGP-1
Protocol identifier: sop-graph/v1
Status:              Draft specification
Schema:              sop-graph-v1.schema.json
```

English | [简体中文](sop-graph-v1.zh.md)

## Status of This Memo

This document specifies version 1 of the SOP Graph Protocol. It is an
implementation-neutral data protocol. It does not describe any authoring tool,
catalog, storage format, runtime, or execution engine.

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD",
"SHOULD NOT", "RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be
interpreted as described in BCP 14 [RFC2119] [RFC8174] when, and only when, they
appear in all capitals, as shown here.

## Abstract

This document defines a neutral interchange protocol for the definition of a
standard operating procedure (SOP) as a directed graph. The protocol consists of
node definitions, node instances, edges, and the graph that contains them. It
defines their data model, identity, serialization, and the structural rules a
well-formed graph obeys. Everything about authoring, versioning a template,
catalogs, storage, scheduling, execution, state, retries, gates, and checks is
outside this protocol and belongs to an implementation.

## Table of Contents

1. [Introduction](#1-introduction)
2. [Terminology](#2-terminology)
3. [Protocol Identifier and Serialization](#3-protocol-identifier-and-serialization)
4. [Node Definition Document](#4-node-definition-document)
5. [Graph Document](#5-graph-document)
6. [Conformance](#6-conformance)
7. [Versioning and Extensibility](#7-versioning-and-extensibility)
8. [Security Considerations](#8-security-considerations)
9. [IANA Considerations](#9-iana-considerations)
10. [References](#10-references)
11. [Appendix A. Examples](#appendix-a-examples)

## 1. Introduction

An implementation that authors or executes an SOP needs a shared description of
what the SOP is: the nodes it contains and the relationships between them. This
document defines that description and nothing else. The protocol is small on
purpose: it names the graph vocabulary and fixes its structure, leaving every
operational decision to the implementation that uses it.

### 1.1 Scope

This protocol defines:

- **node definitions**: reusable, identified, versioned units that an SOP graph
  references but does not contain;
- **node instances**: the nodes placed in one graph;
- **edges**: the directed relationships between node instances in one graph;
- **graphs**: documents containing node instances and edges;
- the serialization, identifier rules, graph validity rules, and JSON Schema for
  those four things.

### 1.2 Out of Scope

The following are explicitly not part of the protocol. An implementation may
provide them, but their formats, semantics, and existence are not governed here:

- templates, template identity, template version history, drafts, approval, or
  catalogs;
- storage location, file names, archive state, or manual editing;
- authorization, ownership, review, or user interaction;
- execution, scheduling, concurrency, ordering guarantees, fan-out or fan-in
  behavior, retries, timeouts, human gates, or checks;
- run state, attempts, child sessions, output capture, resume, or abort;
- runtime configuration, providers, models, credentials, or budgets;
- the meaning of a node definition's implementation payload or of a node
  instance's configuration;
- conditional routing, alternative join semantics, or data mapping on edges.

## 2. Terminology

**Node Definition**
: A reusable, identified, versioned description of a unit of work. It is a
  document of kind `node-definition`, with fields `id`, `version`, and an
  implementation-defined `spec`. It has no edges and no relationships.

**Node Instance**
: One placement of a node in a graph. It has a graph-local `id`, a `definition`
  reference to a node definition by `(id, version)`, and an optional
  implementation-defined `config`. It is what edges connect.

**Edge**
: A directed relationship from one node instance to another in the same graph.

**Graph**
: A document of kind `graph` containing a set of node instances and a set of
  edges between them.

**Protocol Identifier**
: The literal `sop-graph/v1` carried by every protocol document. It identifies
  the document shape and the rules in this specification.

**Opaque Object**
: A JSON object whose members this protocol does not interpret. `spec` and
  `config` are opaque objects. An implementation defines and validates their
  contents; a protocol-conforming reader preserves them.

## 3. Protocol Identifier and Serialization

### 3.1 Documents and Kinds

A protocol document is a mapping with a top-level `protocol` member and a
top-level `kind` member. Both are REQUIRED. `protocol` MUST be the exact string
`sop-graph/v1`. `kind` MUST be one of the kinds defined in this document:

| Kind | Document | Defined in |
|---|---|---|
| `node-definition` | One reusable node definition | Section 4 |
| `graph` | One graph of node instances and edges | Section 5 |

A document contains exactly one resource; a node definition document does not
contain a graph, and a graph document does not contain node definitions.

### 3.2 Serialization

This version serializes a protocol document as one YAML 1.2 document encoded in
UTF-8. The YAML data model MUST be JSON-compatible [RFC8259]: mappings with
string keys, arrays, strings, numbers that are integers where an integer is
required, booleans, and null. Mapping keys are case-sensitive. Duplicate mapping
keys, anchors and aliases, and custom tags are not part of the protocol; a
conforming reader MUST reject them or resolve aliases before validation, and a
conforming writer MUST NOT emit them. Comments and formatting carry no meaning.

Every member named by this protocol is snake_case. A mapping at a place where
this protocol defines its members MUST NOT contain a member not named there,
except inside the opaque `spec` and `config` objects. A reader MUST reject an
unknown member rather than ignore it; a writer MUST NOT emit one.

### 3.3 Identifiers and Values

An identifier (a node definition `id`, a node instance `id`, an edge endpoint) is
a string that contains at least one non-whitespace character and has no leading
or trailing whitespace. Identifiers are compared as exact, case-sensitive
sequences of characters. A reader MUST NOT trim, lowercase, normalize, or
otherwise reinterpret an identifier. The protocol sets no length limit;
implementations MAY impose smaller limits and report an exceeded limit as a
local validation error.

A version is a positive integer (1, 2, ...). The pair `(id, version)` names one
node definition in a resolution scope. The protocol does not define that scope,
where definitions live, or how they are resolved; see Section 6.

### 3.4 Schema

The structure of this version is described by the JSON Schema
[`sop-graph-v1.schema.json`](sop-graph-v1.schema.json), using JSON Schema
Draft 2020-12. The schema is a machine-readable description of the structure
only. The graph validity rules in Section 5 and the conformance rules in Section
6 are normative even where the schema cannot express them.

## 4. Node Definition Document

A `node-definition` document defines one reusable node:

```yaml
protocol: sop-graph/v1
kind: node-definition
id: extract-invoice
version: 1
spec:
  # implementation-defined content
```

A node definition document MUST contain exactly these members and no others:

| Member | Type | Required | Meaning |
|---|---|---|---|
| `protocol` | string | yes | `sop-graph/v1` |
| `kind` | string | yes | `node-definition` |
| `id` | identifier | yes | Identity of the node definition within its resolution scope |
| `version` | positive integer | yes | Version of this definition |
| `spec` | opaque object | yes | The implementation-defined description of the work |

The protocol does not interpret `spec`. It MAY contain any JSON object,
including nested objects and arrays; an implementation defines its schema and its
meaning. A definition MUST NOT contain `nodes`, `edges`, `edges_from`, or any
member describing a relationship. Relationships exist only between node
instances in a graph.

The protocol does not require a definition version to be immutable, nor does it
define how versions are listed or selected. Those are resolution-scope and
implementation policies. A graph refers to a definition by the exact pair
`(id, version)`, and an implementation MUST resolve that pair before it
executes or otherwise acts on the graph.

### 4.1 Where node behavior lives

This protocol does not define what a node does. The concrete behavior of a node
is defined by the implementation that resolves its node definition: it reads the
definition's opaque `spec` (and, for a particular node instance, its opaque
`config`) under its own schema and execution rules. A conforming protocol reader
preserves `spec` and `config` without interpreting or executing them; the
protocol fixes only identity, optional ports and routes in version 2, and graph
structure. Appendix A shows an illustrative implementation payload inside `spec`
to make the examples readable; those payload fields are not protocol members.

## 5. Graph Document

A `graph` document places node instances and joins them with edges:

```yaml
protocol: sop-graph/v1
kind: graph
nodes:
  - id: extract
    definition:
      id: extract-invoice
      version: 1
  - id: review
    definition:
      id: review-invoice
      version: 1
    config:
      # implementation-defined content
edges:
  - from: extract
    to: review
```

A graph document MUST contain exactly these members and no others:

| Member | Type | Required | Meaning |
|---|---|---|---|
| `protocol` | string | yes | `sop-graph/v1` |
| `kind` | string | yes | `graph` |
| `nodes` | array of node instances | yes | The graph's node instances |
| `edges` | array of edges | yes | The graph's edges |

### 5.1 Node Instance

A node instance is a mapping with exactly these members and no others:

| Member | Type | Required | Meaning |
|---|---|---|---|
| `id` | identifier | yes | Unique name of this node instance in the graph |
| `definition` | reference | yes | The node definition used by this instance |
| `config` | opaque object | no | Implementation-defined, per-instance data |

A `definition` reference is a mapping with exactly `id` (identifier) and `version`
(positive integer), both REQUIRED. It MUST resolve to a node definition document
with that `id` and `version` in the resolution scope of the implementation.

`config` is opaque to this protocol. An implementation MAY use it for any
per-instance data, such as bindings or settings; the protocol fixes neither its
members nor its meaning. The protocol does not define whether two node instances
sharing a definition share or separate their `config`.

### 5.2 Edge

An edge is a mapping with exactly these members and no others:

| Member | Type | Required | Meaning |
|---|---|---|---|
| `from` | identifier | yes | A node instance id in the same graph |
| `to` | identifier | yes | A node instance id in the same graph |

An edge from A to B declares that B depends on A. The protocol does not define
how an implementation satisfies that dependency: waiting for completion,
propagating failure, joining several incoming edges, scheduling concurrency, and
handling retries or gates are all outside this protocol.

### 5.3 Well-Formed Graph Rules

A graph document is well-formed only if all of these hold:

1. `nodes` contains at least one node instance.
2. Every node instance `id` is unique within the graph.
3. Every edge's `from` and `to` values name node instances in the same graph.
4. No edge has `from` equal to `to`.
5. No two edges have the same `from` and `to` values.
6. The graph is a directed acyclic graph: following edges from `from` to `to`
   MUST NOT return to a node instance already visited.

The order of entries in `nodes` and `edges` is not semantically significant. A
reader MUST NOT attach meaning to that order; a writer MAY choose any order.
A graph MAY reference a node definition that is not present in the same document;
the document does not bundle definitions. Resolution is implementation-defined
and occurs before the graph is used.

## 6. Conformance

A conforming reader of protocol version 1 MUST:

1. require the top-level `protocol` member to equal `sop-graph/v1` and `kind` to
   be one of the kinds in Section 3.1; reject an unknown protocol identifier or
   an unknown kind;
2. validate structure against this document and its schema, rejecting unknown
   members at every non-opaque mapping;
3. preserve the contents of opaque `spec` and `config` objects without
   interpreting them, and reject only according to its own implementation rules;
4. enforce the graph validity rules in Section 5.3;
5. resolve every node definition reference to a document with the exact
   `(id, version)` before executing or acting on the graph, and reject an
   unresolved reference; and
6. treat the graph's node-definition references as references to definitions,
   not as inline copies; a reader MUST NOT silently substitute a definition that
   differs in id or version.

A conforming writer MUST emit a protocol identifier of `sop-graph/v1`, a valid
`kind`, and members as defined here, without extension members at non-opaque
levels. A writer MUST preserve the meaning of opaque `spec` and `config` objects.

Conformance to this protocol does not require any particular authoring surface,
storage format, catalog, scheduler, execution engine, or run record. Those are
implementation concerns. A conforming implementation MAY define its own schema
for `spec` and `config`; that schema is not part of this protocol.

## 7. Versioning and Extensibility

The protocol identifier `sop-graph/v1` names this exact document shape and these
exact rules. Adding, removing, or changing a required member, an allowed member,
an identifier rule, a well-formedness rule, or the meaning of a member requires a
new protocol identifier. A version 1 reader MUST reject a different protocol
identifier rather than guess.

An implementation's payload belongs in the opaque `spec` object of a node
definition and the opaque `config` object of a node instance. This is the
extension point: implementation-specific formats and their versions live there
and evolve independently of this protocol, provided that the opaque values remain
JSON objects and the enclosing node and graph structure remains valid. Changes
to graph structure or edge semantics MUST NOT be hidden in `spec` or `config`.

## 8. Security Considerations

Protocol documents and the opaque objects they carry may come from untrusted
sources. They can describe work an implementation might execute. A conforming
implementation SHOULD validate documents before acting on them, SHOULD enforce
resource limits for document size, node count, and edge count, and SHOULD NOT
execute instructions or commands found in opaque objects without the same
authorization and sandboxing it applies to any other input.

An implementation SHOULD resolve node definitions against an explicit, trusted
scope and SHOULD NOT let an identifier collision substitute one definition for
another. Readers that accept anchors or aliases in YAML can be exposed to
expansion attacks; Section 3.2 therefore forbids them in conforming documents.

The protocol provides no authentication, integrity, or confidentiality. Those
properties must come from the transport or storage system that carries the
documents.

## 9. IANA Considerations

This document has no IANA actions.

## 10. References

### Normative References

- [RFC2119] Bradner, S., "Key words for use in RFCs to Indicate Requirement
  Levels", BCP 14, RFC 2119, March 1997.
- [RFC8174] Leiba, B., "Ambiguity of Uppercase vs Lowercase in RFC 2119 Key
  Words", BCP 14, RFC 8174, May 2017.
- [RFC8259] Bray, T., Ed., "The JavaScript Object Notation (JSON) Data
  Interchange Format", STD 90, RFC 8259, December 2017.
- [YAML] YAML 1.2, "YAML Ain't Markup Language (YAML™) Version 1.2".

### Informative References

- JSON Schema 2020-12, "JSON Schema: A Media Type for Describing JSON Documents",
  including its Core and Validation specifications.

## Appendix A. Examples

- [`examples/node-definition.yaml`](examples/node-definition.yaml) — a node
  definition whose `spec` is an opaque implementation payload.
- [`examples/graph.yaml`](examples/graph.yaml) — a graph reusing one node
  definition in several node instances with fan-in edges, and one node with
  opaque `config`.

The examples are structurally valid under this protocol. The references in the
graph are resolved by whichever implementation reads them; no definition store
is part of this document.
