/**
 * The dsh-sop product model after the final design.
 *
 * A template version wraps a protocol-shaped graph: node instances reference
 * immutable node definitions by exact `(id, version)`, and edges carry optional
 * activation rules and port bindings. Node definitions keep their reusable work
 * description in the implementation-owned `spec` object; the names here are
 * dsh-sop's schema, not protocol members.
 * @module dsh-sop/model
 */

import { z } from 'zod'

/** One user-facing name inside a graph. */
export const identifierSchema = z.string().trim().min(1).max(80)

/** One node-definition reference pinned to an exact version. */
export const definitionRefSchema = z.object({
  id: identifierSchema,
  version: z.number().int().positive(),
}).strict()

/** A retry policy: total attempts including the first, and the waits between them. */
export const retryPolicySchema = z.object({
  max_attempts: z.number().int().min(1).max(5).optional(),
  backoff_ms: z.number().int().min(0).max(60_000).optional(),
  max_backoff_ms: z.number().int().min(0).max(600_000).optional(),
}).strict()

/** One field a node instance or a template default may override. */
const runtimeFields = {
  provider: z.string().trim().min(1).max(80).optional(),
  /** Subagent execution backend for verifier children and capability calls. */
  agent: z.string().trim().min(1).max(80).optional(),
  model: z.string().trim().min(1).max(120).optional(),
  reasoning_effort: z.string().trim().min(1).max(40).optional(),
  max_tokens: z.number().int().positive().max(1_000_000).optional(),
  agent_preset: z.string().trim().min(1).max(80).optional(),
} as const

/** Shared runtime defaults of one template version. */
export const defaultsSchema = z.object({
  ...runtimeFields,
  retry: retryPolicySchema.optional(),
  /** Automatic repair invocations one check group may spend before its Gate. */
  repair_budget: z.number().int().min(0).max(10).optional(),
  /** Parallel verifiers inside one check node. */
  check_parallelism: z.number().int().min(1).max(8).optional(),
  /** Deadline for one verifier, capped by the host. */
  check_timeout_ms: z.number().int().positive().max(600_000).optional(),
}).strict()

/** A model verifier's classified failure cause. */
export const checkCauseSchema = z.object({
  id: identifierSchema,
  when: z.string().trim().min(1).max(500),
  /** The failure route this cause belongs to; absent uses the check's own route. */
  failure_route: identifierSchema.optional(),
}).strict()

const modelCheckSchema = z.object({
  id: identifierSchema,
  kind: z.literal('model'),
  rubric: z.string().trim().min(1).max(4000),
  causes: z.array(checkCauseSchema).min(1).max(12),
  /** Default failure route for this check's causes that do not name one. */
  failure_route: identifierSchema.optional(),
  ...runtimeFields,
}).strict()

const scriptCheckSchema = z.object({
  id: identifierSchema,
  kind: z.literal('script'),
  run: z.string().trim().min(1).max(4000),
  workdir: z.string().trim().min(1).max(400).optional(),
  timeout_ms: z.number().int().positive().max(600_000).optional(),
  /** The failure route this script's non-zero exit belongs to. */
  failure_route: identifierSchema.optional(),
}).strict()

/** One verifier inside a check node. */
export const checkSpecSchema = z.discriminatedUnion('kind', [modelCheckSchema, scriptCheckSchema])

/**
 * One target of a failure route.
 *
 * A graph node id names either a settled upstream node (the current attempt
 * calls that node's definition capability) or an unsettled downstream node
 * (the current node's failure activates that failure edge). An explicit
 * definition or template target is a repair capability available without a
 * graph node of its own.
 */
export const failureTargetSchema = z.union([
  z.object({ node: identifierSchema }).strict(),
  z.object({ definition: definitionRefSchema }).strict(),
  z.object({ template: z.object({
    template_id: identifierSchema,
    version: z.number().int().positive().optional(),
  }).strict() }).strict(),
])

/** One named failure route: a failure condition and what it may repair or activate. */
export const failureRouteSchema = z.object({
  id: identifierSchema,
  targets: z.array(failureTargetSchema).min(1).max(16),
}).strict()

/** Work a node session performs. */
export const agentSpecSchema = z.object({
  kind: z.literal('agent'),
  do: z.string().trim().min(1).max(20_000),
  /** Expected artifact, passed to the node as a hint. */
  output: z.string().trim().min(1).max(4000).optional(),
  /** Reusable acceptance note for the work. */
  acceptance: z.string().trim().min(1).max(4000).optional(),
}).strict()

/** A check node's reusable verification behavior and failure routes. */
export const checkNodeSpecSchema = z.object({
  kind: z.literal('check'),
  checks: z.array(checkSpecSchema).min(1).max(8),
  failure_routes: z.array(failureRouteSchema).min(1).max(16),
}).strict()

/** A node definition that splices another template version into the run graph. */
export const templateSpecSchema = z.object({
  kind: z.literal('template'),
  template_id: identifierSchema,
  /** Absent means the referenced template's current version at run start. */
  version: z.number().int().positive().optional(),
}).strict()

/** A boundary node that expands a referenced template once per item at run time. */
export const foreachSpecSchema = z.object({
  kind: z.literal('foreach'),
  /** The work node in the same graph whose output is the item list. */
  from: identifierSchema,
  template_id: identifierSchema,
  version: z.number().int().positive().optional(),
}).strict()

/** The implementation-owned behavior of a node definition. */
export const nodeSpecSchema = z.discriminatedUnion('kind', [
  agentSpecSchema,
  checkNodeSpecSchema,
  templateSpecSchema,
  foreachSpecSchema,
])

/** One immutable node definition version, in protocol envelope shape. */
export const nodeDefinitionSchema = z.object({
  protocol: z.literal('sop-graph/v2'),
  kind: z.literal('node-definition'),
  id: identifierSchema,
  version: z.number().int().positive(),
  inputs: z.array(identifierSchema).min(1).max(32).optional(),
  outputs: z.array(identifierSchema).min(1).max(32).optional(),
  routes: z.array(identifierSchema).min(1).max(32).optional(),
  dependencies: z.array(definitionRefSchema).min(1).max(32).optional(),
  spec: nodeSpecSchema,
}).strict()

/** Per-instance runtime overrides and implementation settings. */
export const nodeConfigSchema = z.object({
  ...runtimeFields,
  retry: retryPolicySchema.optional(),
  human: z.boolean().optional(),
  /** Automatic repair invocations this node's check group may spend. */
  repair_budget: z.number().int().min(0).max(10).optional(),
  /** Parallel verifiers inside this instance. */
  check_parallelism: z.number().int().min(1).max(8).optional(),
  check_timeout_ms: z.number().int().positive().max(600_000).optional(),
  /** Failure routes this instance overrides the definition's list with. */
  failure_routes: z.array(failureRouteSchema).min(1).max(16).optional(),
}).strict()

/** One node instance as authored in a template graph. */
export const graphNodeSchema = z.object({
  id: identifierSchema,
  definition: definitionRefSchema,
  config: nodeConfigSchema.optional(),
}).strict()

/** One settlement outcome a graph edge can activate on. */
export const outcomeSchema = z.enum(['success', 'failure', 'not_selected', 'blocked'])

/** What makes an edge active after its source settles. */
export const activationSchema = z.object({
  outcomes: z.array(outcomeSchema).min(1).max(4).optional(),
  routes: z.array(identifierSchema).min(1).max(16).optional(),
}).strict()

/** One port value carried from a source output to a target input by an active edge. */
export const bindingSchema = z.object({
  output: identifierSchema,
  input: identifierSchema,
}).strict()

/** One directed dependency between two node instances. */
export const graphEdgeSchema = z.object({
  from: identifierSchema,
  to: identifierSchema,
  activation: activationSchema.optional(),
  bindings: z.array(bindingSchema).min(1).max(16).optional(),
}).strict()

/** The graph document wrapped by one template version. */
export const graphSchema = z.object({
  protocol: z.literal('sop-graph/v2'),
  kind: z.literal('graph'),
  nodes: z.array(graphNodeSchema).min(1).max(64),
  edges: z.array(graphEdgeSchema).max(512),
}).strict()

/** One immutable template version. */
export const templateVersionSchema = z.object({
  version: z.number().int().positive(),
  created_at: z.number().int().nonnegative(),
  defaults: defaultsSchema.optional(),
  graph: graphSchema,
}).strict()

/** One template document as stored and as the authoring tools return it. */
export const templateRecordSchema = z.object({
  template_id: identifierSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().max(320).optional(),
  current_version: z.number().int().positive(),
  archived: z.boolean().optional(),
  updated_at: z.number().int().nonnegative().optional(),
  file: z.string().optional(),
  versions: z.array(templateVersionSchema).min(1),
}).strict()

/** One node instance's lifecycle state in the execution graph. */
export const nodeStateSchema = z.enum(['waiting', 'ready', 'running', 'awaiting_gate', 'settled', 'cancelled'])

/** One node instance's settlement, separate from its lifecycle state. */
export const settlementOutcomeSchema = z.enum(['success', 'failure', 'not_selected', 'blocked'])

/** One execution attempt of a node instance. */
export const attemptSchema = z.object({
  attempt_id: z.string().min(1),
  node_id: z.string().min(1),
  session_id: z.string().min(1).optional(),
  status: z.enum(['created', 'running', 'succeeded', 'failed', 'cancelled']),
  started_at: z.number().int().nonnegative().optional(),
  ended_at: z.number().int().nonnegative().optional(),
  /** Report path relative to the run directory, once it exists. */
  report_path: z.string().min(1).optional(),
  report_hash: z.string().min(1).optional(),
  /** 1-based attempt number for the node instance. */
  number: z.number().int().positive(),
  failure: z.object({
    kind: z.enum(['HARD', 'SILENT', 'CASCADE', 'LOOP']),
    severity: z.enum(['LOW', 'MEDIUM', 'HIGH']),
    retryable: z.boolean(),
    message: z.string(),
    attempt: z.number().int().nonnegative(),
    observed_at: z.number(),
  }).strict().optional(),
}).strict()

/** How one edge resolved after its source settled. */
export const edgeResolutionSchema = z.object({
  from: identifierSchema,
  to: identifierSchema,
  state: z.enum(['active', 'passive', 'blocking']),
  /** Bound port values carried by an active edge, keyed by target input name. */
  bindings: z.record(z.string(), z.json()).optional(),
  resolved_at: z.number().int().nonnegative(),
}).strict()

/** One check verdict, as a check node records it. */
export const verdictSchema = z.object({
  check_id: identifierSchema,
  kind: z.enum(['model', 'script']),
  pass: z.boolean(),
  cause: identifierSchema.optional(),
  failure_route: identifierSchema.optional(),
  reason: z.string().optional(),
  evidence: z.record(z.string(), z.string()).optional(),
  /** Set when the check could not produce a verdict; not a business rejection. */
  mechanical: z.string().optional(),
  exit_code: z.number().int().optional(),
  stderr_tail: z.string().optional(),
}).strict()

/** One gate the Coordinator holds over one node instance. */
export const gateSchema = z.object({
  gate_id: z.string().min(1),
  node_id: identifierSchema,
  attempt_id: z.string().min(1),
  status: z.enum(['open', 'approved', 'returned', 'superseded']),
  opened_at: z.number().int().nonnegative(),
  decided_at: z.number().int().nonnegative().optional(),
  reason: z.string().optional(),
  /** Whether a decision card is already in front of the owner. */
  presented: z.boolean().optional(),
}).strict()

/** One capability invocation inside a node's attempt. */
export const invocationSchema = z.object({
  invocation_id: z.string().min(1),
  parent_node_id: identifierSchema,
  attempt_id: z.string().min(1),
  /** The capability target: a node definition or a template. */
  target: z.union([
    z.object({ definition: definitionRefSchema }).strict(),
    z.object({ template: z.object({
      template_id: identifierSchema,
      version: z.number().int().positive().optional(),
    }).strict() }).strict(),
  ]),
  status: z.enum(['pending', 'running', 'succeeded', 'failed', 'cancelled', 'waiting_human']),
  started_at: z.number().int().nonnegative(),
  ended_at: z.number().int().nonnegative().optional(),
  /** Nested nodes of a template invocation, keyed by their local id. */
  nodes: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  error: z.string().optional(),
  output: z.string().optional(),
}).strict()

/** One artifact revision: a deliverable as a node published it. */
export const artifactRevisionSchema = z.object({
  revision_id: z.string().min(1),
  node_id: identifierSchema,
  attempt_id: z.string().min(1),
  path: z.string().min(1),
  sha256: z.string().min(1).optional(),
  published_at: z.number().int().nonnegative(),
  supersedes: z.string().min(1).optional(),
  invalidated: z.boolean().optional(),
}).strict()

/** One notification outbox event. */
export const notificationSchema = z.object({
  event_id: z.string().min(1),
  kind: z.string().min(1),
  run_id: z.string().min(1),
  node_id: identifierSchema.optional(),
  owner_id: z.string().optional(),
  payload: z.json(),
  created_at: z.number().int().nonnegative(),
  dedup_key: z.string().min(1),
}).strict()

/** One node instance in the authoritative run record. */
export const nodeInstanceSchema = z.object({
  node_id: identifierSchema,
  definition: definitionRefSchema,
  config: nodeConfigSchema.optional(),
  owner_id: z.string().min(1),
  state: nodeStateSchema,
  outcome: settlementOutcomeSchema.optional(),
  route: identifierSchema.optional(),
  failure_route: identifierSchema.optional(),
  outputs: z.record(z.string(), z.json()).optional(),
  output_text: z.string().optional(),
  settlement_id: z.string().min(1).optional(),
  settled_at: z.number().int().nonnegative().optional(),
  sessions: z.array(z.string().min(1)).optional(),
  current_session_id: z.string().min(1).optional(),
  attempts: z.array(attemptSchema),
  /** Check node verdicts of the latest check run. */
  verdicts: z.array(verdictSchema).optional(),
  /** A gate holds this completed result before it becomes a settlement. */
  proposed_outputs: z.record(z.string(), z.json()).optional(),
  proposed_output_text: z.string().optional(),
  proposed_route: identifierSchema.optional(),
  proposed_failure_route: identifierSchema.optional(),
  /** Automatic repair invocations spent by this node's check group. */
  repairs_spent: z.number().int().nonnegative().optional(),
  /** Wait state when the node holds on a person. */
  waiting_for: z.enum(['question', 'gate']).optional(),
  /** The node input snapshot, resolved from active edge bindings. */
  inputs: z.record(z.string(), z.json()).optional(),
  /** Owner feedback carried into the next Attempt after a gate return. */
  feedback: z.string().optional(),
  /** Instance path when this node was spliced or expanded. */
  instance: z.string().optional(),
  /** Per-item entry data for a dynamic fan-out node. */
  entry: z.json().optional(),
  /** Set when a resumed run inherited this node's accepted output. */
  restored: z.boolean().optional(),
  /** Whether this node is a check node. */
  check: z.boolean().optional(),
  /** Whether this node is a run-time fan-out boundary. */
  boundary: z.enum(['foreach']).optional(),
  /** A foreach boundary has expanded its item instances once. */
  expanded: z.boolean().optional(),
  /** Item ids of an expanded foreach boundary, in list order. */
  foreach_items: z.array(identifierSchema).optional(),
}).strict()

/** One authoritative run record: everything a run owns. */
export const runRecordSchema = z.object({
  run_id: z.string().min(1),
  session_id: z.string().min(1),
  /** Absolute workspace the run's node deliverables resolve against. */
  workspace: z.string().min(1).optional(),
  template_id: identifierSchema,
  template_version: z.number().int().positive(),
  status: z.enum(['running', 'awaiting_human', 'succeeded', 'failed', 'aborted']),
  started_at: z.number().int().nonnegative(),
  ended_at: z.number().int().nonnegative().optional(),
  params: z.json().optional(),
  owners: z.record(z.string(), z.string()).optional(),
  resumed_from: z.string().min(1).optional(),
  /** Set when a previous process left the run unfinished; the view shows it as interrupted. */
  interrupted: z.boolean().optional(),
  template_name: z.string().min(1).optional(),
  /** The frozen resolved graph, including expanded references and dynamic nodes. */
  graph: graphSchema,
  /** The definition versions this run pinned, content included. */
  definitions: z.array(nodeDefinitionSchema).optional(),
  /** The template version defaults this run resolved. */
  defaults: defaultsSchema.optional(),
  /** Node instance records, including runtime-expanded nodes. */
  nodes: z.array(nodeInstanceSchema),
  edges: z.array(edgeResolutionSchema),
  gates: z.array(gateSchema),
  invocations: z.array(invocationSchema),
  artifacts: z.array(artifactRevisionSchema),
  notifications: z.array(notificationSchema),
  /** Hash of the resolved graph the run pinned. */
  graph_hash: z.string().min(1).optional(),
}).strict()

/** One immutable node definition version. */
export type NodeDefinition = z.infer<typeof nodeDefinitionSchema>
/** The implementation behavior inside a node definition. */
export type NodeSpec = z.infer<typeof nodeSpecSchema>
/** A check node's spec. */
export type CheckNodeSpec = z.infer<typeof checkNodeSpecSchema>
/** One verifier definition. */
export type CheckDefinition = z.infer<typeof checkSpecSchema>
/** One failure route definition. */
export type FailureRoute = z.infer<typeof failureRouteSchema>
/** One failure target. */
export type FailureTarget = z.infer<typeof failureTargetSchema>
/** One graph node instance. */
export type GraphNode = z.infer<typeof graphNodeSchema>
/** One graph edge. */
export type GraphEdge = z.infer<typeof graphEdgeSchema>
/** A graph document. */
export type SopGraph = z.infer<typeof graphSchema>
/** One template version. */
export type TemplateVersion = z.infer<typeof templateVersionSchema>
/** One template record. */
export type TemplateRecord = z.infer<typeof templateRecordSchema>
/** One template version's shared defaults. */
export type TemplateDefaults = z.infer<typeof defaultsSchema>
/** Per-instance configuration. */
export type NodeConfig = z.infer<typeof nodeConfigSchema>
/** One node instance runtime record. */
export type NodeInstance = z.infer<typeof nodeInstanceSchema>
/** One settlement outcome. */
export type SettlementOutcome = z.infer<typeof settlementOutcomeSchema>
/** One check verdict. */
export type Verdict = z.infer<typeof verdictSchema>
/** One gate record. */
export type GateRecord = z.infer<typeof gateSchema>
/** One capability invocation record. */
export type InvocationRecord = z.infer<typeof invocationSchema>
/** One artifact revision. */
export type ArtifactRevision = z.infer<typeof artifactRevisionSchema>
/** One notification event. */
export type NotificationEvent = z.infer<typeof notificationSchema>
/** One authoritative run record. */
export type RunRecord = z.infer<typeof runRecordSchema>
/** One edge resolution result. */
export type EdgeResolution = z.infer<typeof edgeResolutionSchema>
/** One attempt record. */
export type AttemptRecord = z.infer<typeof attemptSchema>
