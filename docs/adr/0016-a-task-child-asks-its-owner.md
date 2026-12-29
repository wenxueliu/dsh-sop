# A task child asks its owner through a shadowed ask tool

A node that needs decisions *before* it can finish — requirement clarification over several rounds — cannot use the post-work `human: true` gate without splitting the flow across nodes and losing the child's context. The child Session instead keeps the host's normal `ask_user_question` workflow: the SOP service shadows that tool in a task child's scope for the duration of the attempt and forwards the request to the run owner's live root Agent through the same user-questions seam the gate uses. The answer returns as the tool result to the child, so the node stays one Session across as many rounds as it needs.

This is deliberately different from ADR 0007's gate: a gate is a hold in front of dependents after the node finished; this is a wait inside the node before it finishes. The trade-off is accepted here because the host already exposes a blocking ask tool to models and the skill ecosystem uses it; forcing a separate protocol would require every template to reteach the model.

**Details.** The service reserves the child id at dispatch for a local continuable provider, installs the scoped tool synchronously on the `subagent/start` edge (before the first prompt is queued), and passes the owner root, never the child, to `userQuestions.ask`. The child's attempt deadline is paused while the tool waits for a person and resumes on answer, dismissal, or abort; waiting time is not model timeout budget. A profile without `tools` or `userQuestions`, or a task on an external provider, keeps the host behavior — the child's own ask is refused rather than silently answered. A template's `do` still has to allow the interaction; one that says "no interactive channel, run in draft mode" remains forbidden.

**Consequences**

- A node that asks holds its concurrency slot while waiting and stays `in_progress`. It does not park the run: the human gate's cross-restart survival and zero-slot hold do not apply to this wait. If a process restart is unacceptable for an interactive node, use the gate plus a rerun instead.
- The feature needs a local provider that can reserve a child id (`prepareContinuable`), plus the tools and user-questions services. External ACP providers keep the previous refusal.
- The card is mounted in the root Session, so a user answer reaches the child directly; the model running the SOP is not in the loop and must not relay or settle it.
- The attempt's timeout is paused for a person, not removed. A single wait could be indefinite, matching the gate's "a person owes an answer" semantics; the run's own abort still ends it.

**Considered options**

- *Use the `human: true` gate and send the node back to itself after each answers batch:* durable and provider-agnostic, but each round is a fresh Session and loses the clarification context unless the whole Q&A is serialized into the prompt; the answer form is a single reason field.
- *Add a new SOP-specific ask tool and teach templates to use it:* no tool shadowing, but every existing skill and workflow would need to switch tools and prompts would diverge from the host's normal ask behavior.
- *Park the node when the child asks and cold-resume the persisted child Session after the answer:* durable, but the host exposes no public API to wait for a cold-resumed child's result; it would require a new scheduler state and a fragile continuation protocol.
