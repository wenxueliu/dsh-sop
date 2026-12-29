/**
 * Model-facing tools over `ctx.sops`: YAML template authoring and run control.
 * @module dsh-sop/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { InferValue, ValueSchemaSpec } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { stringify as stringifyYaml } from 'yaml'
import { declinedError, reviewDraft } from './confirm.ts'
import type { UserQuestions } from './confirm.ts'
import { SopError } from './errors.ts'
import type { DraftTarget, TemplateDraftInput } from './template-authoring.ts'
import { templateDocumentOf, templateDraftDocument, templateTargetDocument } from './template-authoring.ts'
import { parseTemplateAuthoringDocument } from './template-authoring.ts'
import type { TemplateInspection } from './service.ts'
import type { TemplateRecord } from './model.ts'

/** Cordis plugin name. */
export const name = 'sop-tools'
/** Services required by the SOP tools. */
export const inject = ['sops', 'tools']

/** The tool plugin takes no configuration. */
export type Config = Record<never, never>

/** Loader schema for the tool plugin. */
export const Config: z<Config> = z.object({})

/** Declare a JSON-rendered tool output. */
function jsonOutput<const S extends ValueSchemaSpec>(schema: S): {
  schema: S
  render: (args: unknown, value: InferValue<S>) => [{ type: 'text'; text: string }]
} {
  return {
    schema,
    render: (_args: unknown, value: InferValue<S>) => [{ type: 'text', text: JSON.stringify(value) }],
  }
}

/** Declare a YAML-rendered tool output. */
function yamlOutput<const S extends ValueSchemaSpec>(schema: S): {
  schema: S
  render: (args: unknown, value: InferValue<S>) => [{ type: 'text'; text: string }]
} {
  return {
    schema,
    render: (_args: unknown, value: InferValue<S>) => [{ type: 'text', text: stringifyYaml(value, { lineWidth: 0 }) }],
  }
}

/** Widen a plugin-built view to the lossless JSON an output schema promises. */
function asJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

/** Recover the calling Agent the tool executor guarantees for a live call. */
function callingAgent(agent: Agent | undefined, toolName: string): Agent {
  if (agent === undefined) throw new ToolContextUnavailableError(`${toolName} requires a calling Agent`)
  return agent
}

/** Render an inspection using the authoring document's vocabulary. */
function previewValue(inspection: TemplateInspection): unknown {
  const target = inspection.target as DraftTarget | undefined
  return {
    ...inspection,
    ...target === undefined ? {} : { target: templateTargetDocument(target) },
    ...inspection.draft === undefined ? {} : { draft: templateDraftDocument(inspection.draft) },
  }
}

/** Render an archive review card. */
function renderArchiveMarkdown(template: TemplateRecord): string {
  return [
    `# Archive sop “${template.name}”`,
    `Retires template \`${template.template_id}\` (${String(template.versions.length)} version${template.versions.length === 1 ? '' : 's'}, currently v${String(template.current_version)}).`,
    '',
    '**Nothing is deleted.** Every version, node definition version, and past run stays readable.',
    '',
    'While archived:',
    '- new runs are refused until it is unarchived;',
    '- it is hidden from `sop_template` action "list" unless `include_archived` is set;',
    '- appending a version with `create` is refused too — unarchive first.',
  ].join('\n')
}

/** Register the template and run tools. */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'sop_template',
    description: [
      'Author, list, or read durable SOP templates. A template is a named SOP stored as append-only versions; each version wraps one graph whose node instances reference immutable node definitions by exact (id, version).',
      'YAML authoring document (snake_case): `template_id` (append target; omit for a new template), `name`, optional `description`, optional `defaults`, `graph`, and optional `node_definitions` to publish reusable node definition versions together with the version. `graph` has `protocol: sop-graph/v2`, `kind: graph`, `nodes` ([{`id`, `definition`: {`id`,`version`}, optional `config`}]), and `edges` ([{`from`,`to`, optional `activation`: {`outcomes`,`routes`}, optional `bindings`: [{`output`,`input`}]}]). `defaults` takes `provider`, `agent`, `model`, `reasoning_effort`, `max_tokens`, `agent_preset`, `retry` ({`max_attempts`,`backoff_ms`,`max_backoff_ms`}), `repair_budget`, `check_parallelism`, `check_timeout_ms`.',
      'Node definitions are separate protocol documents (`protocol: sop-graph/v2`, `kind: node-definition`, `id`, `version`, optional `inputs`/`outputs`/`routes`/`dependencies`, and `spec`). dsh-sop spec kinds: `agent` (`do`, optional `output`,`acceptance`), `check` (`checks` with model/script verifiers and `failure_routes` targets), `template` (`template_id`, optional `version`) and `foreach` (`from` source work node, `template_id`, optional `version`). Models never need to invent runtime fields on a reference or foreach boundary; those have no config.',
      'A preview validates the graph, all definition references, the static template-reference expansion, failure routes and this host\'s provider/capability limits, and returns every violation. Fix all violations and preview again before create. Create shows the draft as a blocking confirmation and only writes after approval.',
      'Templates are host-wide and persist across Sessions. A document without `template_id` starts a new template; with `template_id` it appends a new version and leaves earlier versions intact. Each template is one editable YAML file (the document returned by get includes its file path); a person editing an existing version in place changes it without bumping its number.',
      'Owner is not authored in a template: it is assigned at run start (`sop_run` action start). A template reference expands when a run starts into qualified node ids `<reference id>.<node id>`; a foreach boundary expands its referenced template once per list item at run time into formal nodes `<boundary id>.<item id>.<node id>` in the same run.',
      'Changing a template is preview + create with the same template_id. Update only changes metadata. Archive retires without deleting and refuses new runs/versions; unarchive restores it. List supports `query` and `include_archived`.',
    ].join(' '),
    parameters: {
      action: { type: 'string', required: true, enum: ['preview', 'create', 'list', 'get', 'update', 'archive', 'unarchive'], description: 'Operation to perform.' },
      template_id: { type: 'string', description: 'Existing template id: required for get, update, archive, and unarchive. For preview/create it is a fallback and must agree with the document.' },
      document: {
        type: 'string',
        description: 'For preview/create: the template as a YAML document. Full documents returned by get are accepted too; their current version supplies the graph and defaults.',
      },
      name: { type: 'string', description: 'For action "update": the new template name.' },
      description: { type: 'string', description: 'For action "update": the new description. An empty string clears it.' },
      query: { type: 'string', description: 'For action "list": case-insensitive text matched against name, description, and id.' },
      include_archived: { type: 'boolean', description: 'For action "list": include archived templates.' },
    },
    output: yamlOutput({ type: 'json' }),
    async execute(args, exec) {
      if (args.action === 'list') {
        const templates = await ctx.sops.listTemplates({
          ...args.query === undefined ? {} : { query: args.query },
          ...args.include_archived === undefined ? {} : { includeArchived: args.include_archived },
        })
        return asJson({ templates: templates.map(templateDocumentOf) })
      }
      if (args.action === 'get') {
        if (args.template_id === undefined) throw new ToolArgsError(['template_id is required for action "get"'])
        return asJson({ template: templateDocumentOf(await ctx.sops.getTemplate(args.template_id)) })
      }
      if (args.action === 'update') {
        if (args.template_id === undefined) throw new ToolArgsError(['template_id is required for action "update"'])
        if (args.name === undefined && args.description === undefined) {
          throw new ToolArgsError(['update needs name or description; the graph changes by appending a version, not by update'])
        }
        return asJson({
          template: templateDocumentOf(await ctx.sops.updateTemplate(args.template_id, {
            ...args.name === undefined ? {} : { name: args.name },
            ...args.description === undefined ? {} : { description: args.description.trim() === '' ? undefined : args.description },
          })),
        })
      }
      if (args.action === 'unarchive') {
        if (args.template_id === undefined) throw new ToolArgsError(['template_id is required for action "unarchive"'])
        return asJson({ template: templateDocumentOf(await ctx.sops.unarchiveTemplate(args.template_id)) })
      }
      if (args.action === 'archive') {
        if (args.template_id === undefined) throw new ToolArgsError(['template_id is required for action "archive"'])
        return asJson({
          template: templateDocumentOf(await archiveWithReview(ctx, args.template_id, callingAgent(exec.agent, 'sop_template'), exec.signal)),
        })
      }
      if (args.document === undefined) throw new ToolArgsError([`document (a YAML template) is required for action "${args.action}"`])
      if (args.name !== undefined || args.description !== undefined) {
        throw new ToolArgsError([`for action "${args.action}" put name and description inside the YAML document; they are top-level arguments only for action "update"`])
      }
      const parsed = parseTemplateAuthoringDocument(args.document)
      if (!parsed.ok) {
        if (args.action === 'preview') return asJson({ preview: { violations: parsed.violations, warnings: [], markdown: '' } })
        throw new SopError(parsed.violations.join('; '), 'SOP_TEMPLATE_INVALID', { violations: parsed.violations })
      }
      let input: TemplateDraftInput = parsed.input
      if (args.template_id !== undefined) {
        if (input.templateId !== undefined && input.templateId !== args.template_id) {
          const violations = [`template_id: the argument "${args.template_id}" disagrees with the document's template_id "${input.templateId}"`]
          if (args.action === 'preview') return asJson({ preview: { violations, warnings: [], markdown: '' } })
          throw new SopError(violations.join('; '), 'SOP_TEMPLATE_INVALID', { violations })
        }
        if (input.templateId === undefined) input = { ...input, templateId: args.template_id }
      }
      if (args.action === 'preview') {
        return asJson({ preview: previewValue(await ctx.sops.inspectTemplate(input)) })
      }
      const inspection = await ctx.sops.inspectTemplate(input)
      if (inspection.violations.length > 0) {
        throw new SopError(inspection.violations.join('; '), 'SOP_TEMPLATE_INVALID', { violations: inspection.violations })
      }
      const caller = callingAgent(exec.agent, 'sop_template')
      const sessionId = caller.session.id
      const staged = inspection.draft === undefined || inspection.target === undefined
        ? undefined
        : ctx.sops.stagePreview(sessionId, inspection.draft, inspection.target)
      let outcome: Awaited<ReturnType<typeof reviewDraft>>
      try {
        outcome = await reviewDraft(ctx.get('userQuestions') as UserQuestions | undefined, 'create', {
          markdown: inspection.markdown,
          name: input.name,
          target: staged === undefined
            ? 'a new sop template'
            : staged.target.templateId === undefined
              ? 'a new sop template'
              : `version ${String(staged.target.version)} of sop template`,
          agent: caller,
          signal: exec.signal,
        })
      } finally {
        ctx.sops.clearPreview(sessionId)
      }
      if (!outcome.approved) throw declinedError(outcome.feedback)
      const created = await ctx.sops.createTemplate(input)
      return asJson({
        template: templateDocumentOf(created),
        ...inspection.warnings.length === 0 ? {} : { warnings: inspection.warnings },
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'sop_run',
    description: [
      'Start, inspect, list, resume, abort, or delete SOP runs, and settle gates. start returns immediately with the run id; the nodes keep executing in the background inside the same run.',
      'Poll action "get" until status is succeeded, failed, aborted, or interrupted, then read each node\'s settlement, attempts, outputs, failure route, check verdicts, repair budget and capability invocations. There is no completion notification, so report progress between polls.',
      'Each node value has `state`/`outcome` (`success`, `failure`, `not_selected`, `blocked`), `route`, `failureRoute`, `outputs`, `attempts`, `verdicts`, `repairsSpent`, `waitingFor`, `sessionId`, `restored` and `inputs`. Edges carry active/passive/blocking resolutions; gates are open Gate records; invocations and artifacts are the current node\'s inner repair and revision records.',
      'OWNERS: map node id to free text (at most 30 chars) at start; omitted nodes default to the current user, and a template reference id may assign its expanded descendants. Unknown ids and blank/over-long owners are refused with SOP_OWNER_INVALID. On resume omit owners to carry the predecessor\'s map or pass a new one.',
      'When a run stops with unfinished nodes (failed, aborted, interrupted), action "resume" starts a NEW run over the same template version and params. It inherits nodes already settled success (`restored: true`, no new Attempt) and re-executes the rest. A succeeded run is not resumable.',
      'GATES: a node with a human gate completes its work, then the run waits with an open Gate on that node; nothing downstream starts. Approve accepts the node\'s proposal and releases its edges; rework creates a new Attempt only on that same node with the supplied feedback (a gate never resends work to an upstream node). Check nodes also hold their checks, repair budget, and one Gate. A run waiting for an in-node ask_user_question card is awaiting_human while the node stays in its current Attempt.',
      'Use action "get" to read `gates[].presented`; if true a decision card is already in front of the owner: stop and do not ask again. Only when no card is available ask the owner and pass their answer with approve (run_id, optional node/task id) or rework (run_id, task/target id, feedback). Never approve or rework on the model\'s own judgement.',
      'delete removes the run record and archives its node Sessions; abort stops a live run without pretending it succeeded. Both require the calling Session that owns the run.',
    ].join(' '),
    parameters: {
      action: { type: 'string', required: true, enum: ['start', 'get', 'list', 'resume', 'abort', 'delete', 'approve', 'rework'], description: 'Operation to perform.' },
      run_id: { type: 'string', description: 'Run id: required for get, resume, abort, delete, approve, and rework.' },
      task_id: { type: 'string', description: 'For approve/rework: the gated node id. Omit only when the run holds exactly one open gate.' },
      target: { type: 'string', description: 'For rework: the gated node id itself. A gate return only creates a new Attempt of the current node; any other target is refused.' },
      feedback: { type: 'string', description: 'For rework: the owner\'s reason. Required.' },
      template_id: { type: 'string', description: 'Template to run, required for start.' },
      template_version: { type: 'integer', description: 'Template version to run; defaults to the current version at run start.' },
      params: { type: 'json', description: 'Run parameters passed to the graph. On resume it must equal the predecessor\'s params.' },
      owners: { type: 'json', description: 'Map node id (or a template reference id for its expanded descendants) to an owner label of at most 30 characters.' },
    },
    output: jsonOutput({ type: 'json' }),
    async execute(args, exec) {
      const caller = callingAgent(exec.agent, 'sop_run')
      if (args.action === 'list') return asJson({ runs: ctx.sops.listRuns(caller) })
      if (args.action === 'start') {
        if (args.template_id === undefined) throw new ToolArgsError(['template_id is required for action "start"'])
        if (args.template_version !== undefined && (!Number.isSafeInteger(args.template_version) || args.template_version < 1)) {
          throw new ToolArgsError(['template_version must be a positive integer'])
        }
        return asJson({
          run: await ctx.sops.startRun(caller, {
            templateId: args.template_id,
            ...args.template_version === undefined ? {} : { templateVersion: args.template_version },
            ...args.params === undefined ? {} : { params: args.params },
            ...args.owners === undefined ? {} : { owners: args.owners as Record<string, string> },
          }),
        })
      }
      if (args.run_id === undefined) throw new ToolArgsError([`run_id is required for action "${args.action}"`])
      if (args.action === 'resume') {
        return asJson({
          run: await ctx.sops.resumeRun(caller, {
            runId: args.run_id,
            ...args.params === undefined ? {} : { params: args.params },
            ...args.owners === undefined ? {} : { owners: args.owners as Record<string, string> },
          }),
        })
      }
      if (args.action === 'approve') {
        return asJson({
          run: await ctx.sops.approveGate(caller, {
            runId: args.run_id,
            ...args.task_id === undefined ? {} : { taskId: args.task_id },
          }),
        })
      }
      if (args.action === 'rework') {
        return asJson({
          run: await ctx.sops.reworkTask(caller, {
            runId: args.run_id,
            ...args.task_id === undefined ? {} : { taskId: args.task_id },
            ...args.target === undefined ? {} : { target: args.target },
            ...args.feedback === undefined ? {} : { feedback: args.feedback },
          }),
        })
      }
      if (args.action === 'delete') {
        const archived = await ctx.sops.deleteRun(caller, args.run_id)
        return asJson({ deleted: args.run_id, ...archived === undefined ? {} : { archived } })
      }
      if (args.action === 'abort') {
        await ctx.sops.abortRun(caller, args.run_id)
        return asJson({ run: ctx.sops.getRun(caller, args.run_id) })
      }
      return asJson({ run: ctx.sops.getRun(caller, args.run_id) })
    },
  }))
}

/** Retire a template behind the blocking confirmation a create uses. */
async function archiveWithReview(
  ctx: Context,
  templateId: string,
  caller: Agent,
  signal: AbortSignal | undefined,
): Promise<TemplateRecord> {
  const template = await ctx.sops.getTemplate(templateId)
  if (template.archived === true) {
    throw new SopError(
      `sop template "${templateId}" is already archived; nothing to do`,
      'SOP_TEMPLATE_INVALID',
      { violations: [`template_id: "${templateId}" is already archived`] },
    )
  }
  const outcome = await reviewDraft(ctx.get('userQuestions') as UserQuestions | undefined, 'archive', {
    markdown: renderArchiveMarkdown(template),
    name: template.name,
    target: 'sop template',
    agent: caller,
    ...signal === undefined ? {} : { signal },
  })
  if (!outcome.approved) throw declinedError(outcome.feedback)
  return ctx.sops.archiveTemplate(templateId)
}
