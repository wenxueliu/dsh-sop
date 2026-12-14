# The product is an SOP engine; a template is still the stored object

The plugin was called `dsh-pipeline`, and the word was doing two jobs badly. On the product side it reads as CI/CD: a pipeline is a conveyor from A to B, while what this plugin schedules is a versioned **standard operating procedure** — steps with roles, checkpoints where a person decides, checks that judge artifacts, and rework that sends the work back to an earlier step. On the implementation side `pipeline` also named the stored object, which made "create a pipeline", "run a pipeline", and "a pipeline's version" sound like one record with three faces.

So the name moves to the layer it describes. The plugin, its package, its tools, its service, its projection, its storage units, and its UI copy are now **SOP**: `dsh-sop`, `sop_template`, `sop_run`, `ctx.sops`, the `sop` projection, the SOPs page. The **stored object stays a template** and one execution stays a **run**, because an SOP is what a template is *for*, not a second name for the row: a run executes an SOP version, and a task is a step of one. The naming rule is therefore positional, not interchangeable: `SOP` is the product noun, `template`/`run`/`task` are the entities.

The domain vocabulary in `CONTEXT.md` follows that rule. Nothing about scheduling, gates, retries, checks, or resume changes; this is a rename, not a redesign.

**Consequences**

- Every name-bound surface moves together: repository and package name, the locale namespace and both bundle rows (`sop`, `sop-tools`), the model-facing tools, error codes (`SOP_*`), the HTTP prefix `/api/dsh-sop`, the wire names, and the two storage units (`dsh_sop_templates`, `dsh_sop_runs`).
- Two surfaces cannot be renamed retroactively, so they are handled instead of renamed. **Session logs** are durable: the `sop` projection still folds the `plugin:dsh-pipeline/*` records a pre-rename Session wrote, otherwise its runs would vanish from the panel. **Storage documents** are files named after their unit, so `pnpm migrate-storage` copies the old units to the new names; it copies rather than moves, because a profile can still be booted from the old package until it is reinstalled.
- An installed profile must be re-added: a Git install is pinned to one commit's tarball and its build allowlist, and a `link:` install to a directory that just changed name. `README.md` states this under *Upgrading from dsh-pipeline*.
- The tool names are gone, not aliased. An alias would put two names for one action into every Session's prompt, and a stale prompt that says `pipeline_run` now fails loudly with an unknown tool instead of half-working under a second name.
- The `sub_pipeline` field of a task reference becomes `sub_sop`, and its error code `SOP_SUBPIPELINE_INVALID` becomes `SOP_REFERENCE_INVALID`: `SOP_SUBSOP_INVALID` was the mechanical result and reads as a stutter, so the code names the thing it rejects (a bad template reference).

**Considered options**

- *Rename only the repository and the prose, keeping `pipeline` as an internal identifier*: cheapest, but the docs, the UI, and the tools would name the same thing three ways, which is the inconsistency this decision exists to remove.
- *Keep `pipeline_*` tools as deprecated aliases for one release*: easier on users, but doubles the model-facing surface and delays the only migration that actually has to be forced (the tools).
- *Rename the stored entity to SOP and call the plugin something else*: maximizes the mismatch — an SOP catalog that cannot say "SOP" without meaning a row, and a `template` field in every tool argument.
- *Skip the storage migration and let the catalog start empty*: one script is cheaper than every user rediscovering that their templates are still on disk under the old name.
