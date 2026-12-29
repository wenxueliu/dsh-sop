# A fan-out expands a template reference inside the run, when its source settles

_Status: accepted; implemented in dsh-sop as `foreach`._

A foreach node repeats one referenced template version once per item of a JSON
list its source task produced. Neither the item count nor the item data is known
when the run starts, so the expansion happens at run time rather than at run
start. The SOP Graph Protocol is untouched: the authored graph stays static, and
the instances are dsh-sop's implementation-level expansion of a template
reference, the same kind of construct as `sub_sop`. The run stays one flat task
graph, and each instance is an ordinary task of it.

The foreach node itself is a boundary task that runs no child Session. It waits
for its own dependencies, reads `from`'s output as a JSON array of `{id, input}`
objects, expands the referenced version once per item under
`<fan-out id>.<item id>.<task id>` ids, and then waits for every instance exit.
The entry tasks of each instance wait on the boundary's dependencies and receive
the item's `input` as `input.entry`. Sending the source back drops the old
instances (skipped, removed from the recorded graph) and expands the new item
list; every other send-back keeps the instances and re-runs only the reset
portion. The resolved template version is pinned on first expansion.

**Why not add dynamic nodes to the protocol.** The protocol's neutrality depends
on its graph being readable without an execution history: every node and edge
exists before a run, settlement is compositional, and a conforming reader can
validate the whole document. Runtime-created nodes would push identity, edge,
join, and settlement semantics into a new protocol version for a fan-out use
that is already expressible as one template repeated over data. The price of
keeping the protocol is that instances are invisible to a protocol reader; that
is acceptable because the protocol's run graph is the authored template, not the
implementation's execution trace.

**Why not a child run per item.** Child runs reuse the whole run lifecycle, but
they give up the one-run model: per-item gates, returns inside an item, and
resume would need cross-run orchestration, concurrency multiplication against
the host cap, and a separate lifecycle for every instance. Fan-out instances
are tasks, so the existing retry, gate, check, resume, and abort semantics apply
unchanged per item, and an item gate's targets are ordinary task ids.

**Why not expand at run start.** The list is a task's output, so it does not
exist until that task settles. Pre-creating a fixed maximum set of node
instances would waste nodes, complicate failure propagation, and still not
model a list whose length is data. Running the source before recording the run
would make `start` block on model work and delay every observability surface.

**Records and resume.** The run's structural snapshot (`plugin:dsh-sop/run`'s
`expansion`) starts with the boundary; every runtime expansion appends a
`plugin:dsh-sop/expansion` record carrying the updated snapshot, including the
per-item instance paths, entry inputs, the pinned version, and the boundary's
exit list. A drop appends the snapshot without the removed instances. Resume
and re-entry rebuild the recorded graph instead of re-expanding against today's
catalog, adopt finished instances task by task, and treat a removed instance's
final `skipped` row as no longer part of the graph. A process that dies before an
expansion has the boundary still pending; the next run resolves the list from
the adopted source output.

**Limits.** A fan-out counts toward the run's `maxExpandedTasks` (default 128)
and its boundary depth counts toward `maxNestedDepth` (default 3). An expansion
that would exceed either fails the boundary with a clear error. Invalid lists,
unknown/archived targets, and collisions with existing task ids fail the same
way; the boundary's dependents are skipped with `CASCADE`.

**Considered options**

- *A protocol version with runtime-instantiated nodes.* Rejected for now: it
  would require new identity, dynamic-edge, and settlement semantics in a
  neutral specification for a need the template-expansion feature already
  covers; the protocol remains static.
- *A child run per item.* Rejected: it breaks the one-run model and per-item
  gate/resume integration.
- *One agent node that loops over the items internally.* Rejected when items
  need independent retry, gates, visibility, or resume; it remains the cheaper
  option only when none of those matter.
- *Pre-creating a fixed maximum of item nodes with conditional edges.* Rejected:
  unbounded data still needs a runtime boundary, and wasted nodes obscure
  failure propagation.

**Consequences**

- The protocol documents and schema stay unchanged; every example still
  validates.
- `TaskDefinition` gains an implementation-level `foreach` member, not a
  protocol member; `spec`/`config` remain dsh-sop's own schemas.
- The scheduler gains one dynamic boundary: it inserts a boundary's generated
  tasks when the source settles, waits on their exits, and aggregates their
  outputs; every other scheduling rule is reused.
- A run's recorded graph can grow after its run record; readers that rebuild a
  run must fold the expansion records, and resume must tolerate instances a
  later re-expansion dropped.
