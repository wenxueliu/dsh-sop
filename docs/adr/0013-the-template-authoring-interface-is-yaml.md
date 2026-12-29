# The template authoring interface is a YAML template document

> The authoring-interface decision recorded here stands. The `tasks`/`depends_on`
> field vocabulary described below is the current implementation's legacy
> vocabulary; the neutral protocol and dsh-sop's target design-time/runtime split
> are recorded in [ADR 0014](0014-the-sop-graph-protocol-is-neutral.md) with
> the protocol in `docs/protocol/` and the implementation in
> `docs/implementation/`.

`sop_template` accepts a template as one YAML `document` in `preview` and
`create`, and returns templates as YAML from `list`, `get`, `create`, `update`,
`archive`, and `unarchive`. The document is the same vocabulary the template
file stores and the Config tab copies, so one document can be copied from the
page or a file into the tool, edited, previewed, and committed without a second
translation layer.

The draft document is the version definition: `template_id` (present to append
to that template, omitted to create a new one), `name`, optional `description`,
optional `defaults`, and `tasks`, all snake_case. The full document — the file
or a `get` result — adds `current_version`, `versions` (each a `version` with
`created_at`, `defaults`, and `tasks`), `archived`, `updated_at`, and `file`.
A full document is accepted as a draft too; its current version supplies
`tasks`/`defaults`. `template_id` is still accepted as a top-level argument for
`preview`/`create` as a fallback, and must agree when both are given.

## Why

- The Config tab already rendered this YAML as the shape the tool accepts, and
  the tool used structured JSON arguments for the same document. Turning those
  arguments into the YAML document makes "copy, edit, append" exact rather than
  a reading rule the agent had to know.
- The file and the tool now speak the same shape. A person repairing a file can
  hand that file straight back to `preview`/`create`; `get` can hand a template
  out in the same shape.
- YAML is the format operators read in the template file; using it at the
  authoring seam removes the camelCase/snake_case translation the tool used to do
  on the way in. Validation reports YAML and schema errors path-qualified and
  capped, like the graph checks.

## The shape

```yaml
template_id: tpl-...     # optional; include it to append a new version
name: ...
description: ...        # optional
defaults:                # optional
  provider: ...
  model: ...
  reasoning_effort: ...
  max_tokens: ...
  agent_preset: ...
  retry: { max_attempts: 2, backoff_ms: 2000, max_backoff_ms: 30000 }
tasks:
  - id: ...
    do: ...
    depends_on: [...]
```

A task's other fields (`sub_sop`, `checks`, `agent`, `model`,
`reasoning_effort`, `max_tokens`, `agent_preset`, `output`, `retry`, `human`,
`max_returns`) keep the names they had. A script check's `on_fail` and a script
`timeout_ms` are snake_case; a model check's `reasoning_effort` and `max_tokens`
are too. Unknown keys are rejected at their path rather than dropped.

## The file migration

Existing template files said `id` at the top level. They still parse — both
spellings are accepted — and on the next store open a file that has `id` and no
`template_id` is rewritten once with `template_id`. The flat draft documents
already stored by hand are unaffected. The nested `template_id` of a `sub_sop`
reference keeps its meaning; only the file's own top-level key was renamed.

**Considered options**

- *Keep structured tool arguments and add YAML only on output.* Rejected: the
  authoring loop would still translate between the copied document and the
  arguments, and a hand-edited file could not be passed back without conversion.
- *Accept YAML only as a full template file, never a flat draft.* Rejected: a new
  template has no versions to point at, and the Config tab's copyable document is
  the flat form. Accepting both keeps the common path (copy the Config tab's
  YAML) and the round-trip path (copy a file or a `get` result) working.
- *Rename every record field across the code to snake_case.* Rejected: the
  record types are internal and camelCase by convention; the translation now
  lives at the YAML document boundary, where files and tools meet.
