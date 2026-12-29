# Templates are YAML files, and a hand edit does not bump the version

> The file-storage and manual-edit decisions recorded here stand. The YAML field
> vocabulary listed below is the current implementation's legacy vocabulary; the
> neutral protocol and dsh-sop's target design-time/runtime split are recorded in
> [ADR 0014](0014-the-sop-graph-protocol-is-neutral.md) with the protocol in
> `docs/protocol/` and the implementation in `docs/implementation/`.

Each template is one YAML file under the host templates directory (`$DSH_HOME/sops`
by default, configurable as `templatesDir`). The file is the source of truth: the
plugin reads it on every catalog access and writes it atomically when the
authoring tools run. The file is a template document: the same snake_case
definitions the `sop_template` tool accepts — `tasks`, `defaults`, `checks`,
`retry`, `reasoning_effort`, `max_tokens`, `agent_preset` — plus the version
metadata (`template_id`, `versions[].version`, `created_at`, `current_version`,
`archived`, `updated_at`). One file carries every version of its template, and
the whole file can be passed back to `preview`/`create` (see ADR 0013).

**Why a file rather than the storage domain.** Operators asked to read and edit a
definition directly. A YAML file is inspectable in any editor, diffable, and
backup-friendly without a plugin-specific export. The config view remains the
place to read what a run will resolve, but it is no longer the only way to change
a definition.

**The manual-edit contract.** Editing an existing version in the file changes that
version in place and does **not** append a version. The authoring tools keep
appending versions as before; the two paths are deliberately different acts.
This relaxes the old "every version is immutable" rule for hand edits. A run
still records its own expansion and resolved configuration, so a historical run
replay stays self-contained, but a new run pinned to a hand-edited version number
now sees the edited graph. That is the trade the operator asked for: no version
bump when editing the file directly.

**Reading and validation.** The catalog reads files uncached so an edit is visible
on the next access without a watcher or restart. Each file is validated with the
same schemas the tools use, including the per-version graph checks and a
file-name/id match. A malformed file is reported to the host log and omitted from
the catalog until fixed; opening the file path from the template page remains the
way to repair it. A file is written to a temporary sibling and renamed into place,
so a crash cannot leave a half-written definition.

**Migration.** On the first start where the YAML directory contains no template
file, the old `$DSH_HOME/storages/dsh_sop_templates.json` is imported and renamed
to `.migrated`. The import is all-or-nothing: an invalid legacy row leaves the
legacy file untouched and the YAML directory empty, so a failed import does not
lose data. A file that still spells the template id `id`, as the first YAML
format did, is still read and is rewritten once with `template_id` on the next
open; invalid files are left for the catalog's problem report.

**Opening the file.** The template detail view shows the absolute path and can
open the file in the system's default text editor or reveal it in the file
manager through the host's native path opener. A host without a desktop only
shows and copies the path. The browser never supplies a path: the Host derives it
from the template id.

**Considered options**

- *Keep the storage domain and add a YAML export/import.* Rejected: the export
  can drift from the stored definition, and a hand edit would still need a round
  trip before it takes effect.
- *Watch the directory instead of reading on access.* Rejected: watcher platforms
  disagree on events and rename semantics, and the catalog is small enough that
  re-reading is cheap. Fresh reads also avoid missed and duplicate events.
- *Bump a version for every external change.* Rejected: the request was expressly
  the opposite — editing the file is the no-bump path. A bump stays on the
  authoring tools.
- *One YAML file per version.* Rejected: version history belongs to the template,
  and one file makes a template's whole history copyable as one unit.
