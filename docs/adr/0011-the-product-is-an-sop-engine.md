# Naming: SOP is the product, a template is the stored object

This plugin schedules versioned standard operating procedures: steps with roles, checkpoints where a person decides, checks that judge artifacts, and rework that sends the work back to an earlier step. The product noun for one of those procedures is **SOP**, and it is the only word that says what the thing is *for* rather than how it is drawn.

The words are positional, not interchangeable:

- **SOP** names the procedure — "write the weekly digest", "review this batch of contracts". It is what a user asks for.
- **Template** names the stored object: an identity, a name, a description, and an append-only list of versions. One template is one scenario's SOP.
- **Run** names one execution of a template version, and **task** names one step of it.

So an SOP *is* a template, a run *is not*, and no entity is renamed `sop` in code: a `template_id` still names a template, and a run still has tasks. What changes with this decision is the product layer — repository, package, tools, service, projection, page, copy — which now says SOP everywhere instead of describing itself as a conveyor.

**Consequences**

- Every name-bound surface follows the product noun: the locale namespace and both bundle rows, the model-facing tools (`sop_template`, `sop_run`), the service (`ctx.sops`), the `sop` Session projection, the HTTP prefix, the wire names, the two storage units, the task-reference field, and the error codes (`SOP_*`).
- Tools are renamed, not aliased. A second name for one action doubles the model-facing surface and lets a stale prompt half-work under the old name instead of failing loudly.
- Three surfaces cannot follow a name change on their own and are handled instead of renamed: **session logs** replay through a compatibility read in the projection, **stored documents** are copied to the new unit names by `pnpm migrate-storage`, and **installed profiles** are re-added because an install is pinned to one commit's tarball and its build allowlist.
- `SOP_REFERENCE_INVALID` (not `SOP_SUBSOP_INVALID`) names the rejected thing, a bad template reference, rather than repeating the abbreviation.
- Documentation in both languages uses the same three words, so "the SOP", "the template", and "the run" never mean each other.

**Considered options**

- *Rename only the prose and keep the internal identifiers*: cheapest, but docs, UI, and tools would name the same thing three ways.
- *Keep the old tool names as deprecated aliases for one release*: easier on users, but preserves exactly the ambiguity this decision removes.
- *Rename the stored entity to SOP and give the plugin another name*: maximizes the mismatch — an SOP catalog that cannot say "SOP" without meaning a row.
- *Skip the storage copy so the catalog starts empty*: one command is cheaper than every user rediscovering that their templates are still on disk under earlier unit names.
