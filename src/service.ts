/**
 * The `ctx.sops` service: template catalog, node definition catalog, and the
 * final-design runtime coordinator.
 *
 * Templates are stored as editable YAML files and node definitions as immutable
 * YAML versions. Runs are authoritative host records driven by Node Sessions.
 * @module dsh-sop/service
 */

import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { canOpenNativePath, openNativeTextFile, revealNativePath } from '@deepseek-ai/dsh-native-command'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { SopError } from './errors.ts'
import { createProjection } from './projection-v2.ts'
import { resolveTemplatesDir } from './paths.ts'
import { TemplateCatalog } from './template-catalog.ts'
import { NodeDefinitionStore } from './definitions.ts'
import { RunStore } from './run-store.ts'
import { SopRuntime, runViewOf } from './runtime.ts'
import type { ResumeRunInput, StartRunInput } from './runtime.ts'
import type { NotificationEvent, TemplateRecord } from './model.ts'
import { legacyPreviewCard, legacyRunCard, legacyTemplateCard } from './legacy-view.ts'
import type { DraftTarget, TemplateDraftInput } from './template-authoring.ts'
import type { GateDecisionRequest } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    sops: SopService
  }
}

/** Plugin configuration. */
export interface Config {
  /** Subagent backend used by verifier children and capability calls. */
  defaultProvider: string
  maxConcurrentTasks: number
  taskTimeoutMs: number
  maxTaskAttempts: number
  maxRetryBackoffMs: number
  maxNestedDepth: number
  maxExpandedTasks: number
  allowScriptChecks: boolean
  /** Automatic repair invocations one check group may spend below the host ceiling. */
  maxCheckRepairs: number
  maxParallelChecks: number
  maxCheckTimeoutMs: number
  /** Directory of template YAML files; defaults to `$DSH_HOME/sops`. */
  templatesDir?: string
  /** Directory of node definition versions; defaults to `<templatesDir>/definitions`. */
  definitionsDir?: string
  /** Directory of run directories; defaults to `<templatesDir>/runs`. */
  runsDir?: string
}

/** One staged preview, handed from the tool to the browser's review card. */
export interface StagedPreview<Draft = TemplateDraftInput, Target = DraftTarget> {
  draft: Draft
  target: Target
}

/** What a preview returns to the model. */
export interface TemplateInspection {
  violations: string[]
  warnings: string[]
  draft?: TemplateDraftInput | undefined
  target?: DraftTarget | undefined
  markdown: string
}

/** The SOP service. */
export class SopService extends Service {
  static inject = ['agents', 'sessionProjections', 'sessions', 'subagents', 'llm', 'storageDomain']

  /** Loader schema; defaults match the constructor's fallbacks. */
  static Config: z<Config> = z.object({
    defaultProvider: z.string().default('spawn'),
    maxConcurrentTasks: z.number().default(4),
    taskTimeoutMs: z.number().default(7_200_000),
    maxTaskAttempts: z.number().default(5),
    maxRetryBackoffMs: z.number().default(30_000),
    maxNestedDepth: z.number().default(3),
    maxExpandedTasks: z.number().default(128),
    allowScriptChecks: z.boolean().default(false),
    maxCheckRepairs: z.number().default(3),
    maxParallelChecks: z.number().default(4),
    maxCheckTimeoutMs: z.number().default(600_000),
    templatesDir: z.string().default(''),
    definitionsDir: z.string().default(''),
    runsDir: z.string().default(''),
  })

  private readonly templatesDir: string
  private readonly definitionsDir: string
  private readonly runsDir: string
  private readonly options: Config
  private catalog!: TemplateCatalog
  private definitions!: NodeDefinitionStore
  private store!: RunStore
  private runtime!: SopRuntime
  private readonly staged = new Map<string, StagedPreview>()
  private readonly notificationHandlers = new Set<(event: NotificationEvent) => void>()

  /**
   * @param ctx - owning plugin context.
   * @param config - validated or partial plugin config.
   */
  constructor(ctx: Context, config: Partial<Config> = {}) {
    super(ctx, 'sops')
    const templatesDir = resolveTemplatesDir(config.templatesDir)
    const configuredDefinitions = config.definitionsDir?.trim() ?? ''
    const configuredRuns = config.runsDir?.trim() ?? ''
    this.templatesDir = templatesDir
    this.definitionsDir = configuredDefinitions === '' ? join(templatesDir, 'definitions') : configuredDefinitions
    this.runsDir = configuredRuns === '' ? join(templatesDir, 'runs') : configuredRuns
    this.options = {
      defaultProvider: config.defaultProvider ?? 'spawn',
      maxConcurrentTasks: config.maxConcurrentTasks ?? 4,
      taskTimeoutMs: config.taskTimeoutMs ?? 7_200_000,
      maxTaskAttempts: config.maxTaskAttempts ?? 5,
      maxRetryBackoffMs: config.maxRetryBackoffMs ?? 30_000,
      maxNestedDepth: config.maxNestedDepth ?? 3,
      maxExpandedTasks: config.maxExpandedTasks ?? 128,
      allowScriptChecks: config.allowScriptChecks ?? false,
      maxCheckRepairs: config.maxCheckRepairs ?? 3,
      maxParallelChecks: config.maxParallelChecks ?? 4,
      maxCheckTimeoutMs: config.maxCheckTimeoutMs ?? 600_000,
      templatesDir: this.templatesDir,
      definitionsDir: this.definitionsDir,
      runsDir: this.runsDir,
    }
  }

  /** Open the catalogs and run store, then register HTTP routes. */
  protected async [Service.init](): Promise<void> {
    this.catalog = new TemplateCatalog(this.templatesDir)
    const catalogOpened = await this.catalog.init()
    for (const problem of catalogOpened.problems) {
      this.ctx.logger.warn(`dsh-sop: cannot read template file ${problem.path}: ${problem.messages.join('; ')}`)
    }
    this.definitions = new NodeDefinitionStore(this.definitionsDir)
    await this.definitions.init()
    this.store = new RunStore(this.ctx as never)
    await this.store.init()
    await this.ctx.sessionProjections.register(createProjection())
    this.runtime = new SopRuntime(this.ctx, this.catalog, this.definitions, this.store, {
      runsDir: this.runsDir,
      defaultProvider: this.options.defaultProvider,
      maxConcurrentTasks: this.options.maxConcurrentTasks,
      maxExpandedTasks: this.options.maxExpandedTasks,
      maxNestedDepth: this.options.maxNestedDepth,
      taskTimeoutMs: this.options.taskTimeoutMs,
      maxTaskAttempts: this.options.maxTaskAttempts,
      maxRetryBackoffMs: this.options.maxRetryBackoffMs,
      repairBudget: this.options.maxCheckRepairs,
      maxParallelChecks: this.options.maxParallelChecks,
      maxCheckTimeoutMs: this.options.maxCheckTimeoutMs,
      allowScriptChecks: this.options.allowScriptChecks,
      onNotification: event => {
        for (const handler of this.notificationHandlers) {
          try { handler(event) } catch (error: unknown) {
            this.ctx.logger.warn(`dsh-sop: notification handler failed: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      },
    })
    this.ctx.effect(() => () => this.runtime.dispose(), 'dsh-sop.runtime')
    const { registerRoutes } = await import('./http.ts')
    registerRoutes(this.ctx, this)
  }

  /**
   * Inspect one draft without writing anything.
   * @param input - parsed template draft.
   * @returns violations, warnings, normalized draft, target, and rendered summary.
   */
  async inspectTemplate(input: TemplateDraftInput, options: { reviewers?: boolean } = {}): Promise<TemplateInspection> {
    const inspected = await this.runtime.inspectTemplate(input)
    const markdown = renderPreviewMarkdown(input, inspected.violations, inspected.warnings)
    void options
    return {
      violations: inspected.violations,
      warnings: inspected.warnings,
      draft: input,
      ...inspected.target === undefined ? {} : { target: inspected.target },
      markdown,
    }
  }

  /** Create a template or append a version. */
  async createTemplate(input: TemplateDraftInput): Promise<TemplateRecord> {
    return this.runtime.createTemplate(input)
  }

  /** List templates, newest first. */
  async listTemplates(filter: { includeArchived?: boolean | undefined; query?: string | undefined } = {}) {
    const entries = await this.catalog.list({ includeArchived: filter.includeArchived ?? false, query: filter.query })
    for (const problem of this.catalog.getProblems()) {
      this.ctx.logger.warn(`dsh-sop: cannot read template file ${problem.path}: ${problem.messages.join('; ')}`)
    }
    return entries.map(entry => entry.record)
  }

  /** Read one template and every version. */
  async getTemplate(id: string) {
    const entry = await this.catalog.get(id)
    if (entry === undefined) throw new SopError(`unknown sop template "${id}"`, 'SOP_TEMPLATE_NOT_FOUND')
    return entry.record
  }

  /** Find one template without throwing. */
  async findTemplate(id: string) {
    return (await this.catalog.get(id))?.record
  }

  /** Update a template's metadata (never its graph). */
  async updateTemplate(id: string, patch: { name?: string | undefined; description?: string | undefined }) {
    const record = await this.getTemplate(id)
    if (patch.name === undefined && patch.description === undefined) return record
    const name = patch.name === undefined ? record.name : patch.name.trim()
    if (name === '') throw new SopError('a template name cannot be blank', 'SOP_TEMPLATE_INVALID', { violations: ['name: a template name cannot be blank'] })
    const next = {
      ...record,
      name,
      ...patch.description === undefined
        ? record.description === undefined ? {} : { description: record.description }
        : { description: patch.description },
      updated_at: Date.now(),
    }
    return this.catalog.save(next)
  }

  /** Archive one template. */
  async archiveTemplate(id: string) {
    const record = await this.getTemplate(id)
    return this.catalog.save({ ...record, archived: true, updated_at: Date.now() })
  }

  /** Restore one archived template. */
  async unarchiveTemplate(id: string) {
    const record = await this.getTemplate(id)
    return this.catalog.save({ ...record, archived: false, updated_at: Date.now() })
  }

  /** Start a run and return its initial view. */
  async startRun(agent: Agent, request: StartRunInput): Promise<Record<string, unknown>> {
    const record = await this.runtime.startRun(agent, request)
    return runViewOf(record, this.runtime.isLive(record.run_id))
  }

  /** Resume a terminal run as a new run. */
  async resumeRun(agent: Agent, request: ResumeRunInput): Promise<Record<string, unknown>> {
    const record = await this.runtime.resumeRun(agent, request)
    return runViewOf(record, this.runtime.isLive(record.run_id))
  }

  /** Read one run of the calling Session. */
  getRun(agent: Agent, runId: string): Record<string, unknown> {
    const record = this.runtime.getRunRecord(runId)
    if (record === undefined || record.session_id !== agent.session.id) {
      throw new SopError(`unknown sop run "${runId}"`, 'SOP_RUN_NOT_FOUND')
    }
    return runViewOf(record, this.runtime.isLive(runId))
  }

  /** List the calling Session's runs, newest first. */
  listRuns(agent: Agent): Records[] {
    return this.runtime.listRunRecords()
      .filter(record => record.session_id === agent.session.id)
      .map(record => runViewOf(record, this.runtime.isLive(record.run_id)))
  }

  /** Host-wide run detail for the SOP pages. */
  getIndexedRun(runId: string): Record<string, unknown> | undefined {
    const record = this.runtime.getRunRecord(runId)
    return record === undefined ? undefined : runViewOf(record, this.runtime.isLive(runId))
  }

  /** Host-wide run catalog for the SOP pages. */
  listIndexedRuns(limit = 500): Records[] {
    return this.runtime.listRunRecords()
      .slice(0, limit)
      .map(record => runViewOf(record, this.runtime.isLive(record.run_id)))
  }

  /** Abort one run of the calling Session. */
  async abortRun(agent: Agent, runId: string): Promise<void> {
    const record = this.runtime.getRunRecord(runId)
    if (record === undefined || record.session_id !== agent.session.id) throw new SopError(`unknown sop run "${runId}"`, 'SOP_RUN_NOT_FOUND')
    await this.runtime.abortRun(runId)
  }

  /** Delete one run of the calling Session and archive its node Sessions. */
  async deleteRun(agent: Agent, runId: string): Promise<number> {
    const record = this.runtime.getRunRecord(runId)
    if (record === undefined || record.session_id !== agent.session.id) throw new SopError(`unknown sop run "${runId}"`, 'SOP_RUN_NOT_FOUND')
    return this.runtime.deleteRun(runId)
  }

  /** Approve the open gate of one run (one node, or the only open gate). */
  async approveGate(agent: Agent, request: GateDecisionRequest): Promise<Record<string, unknown>> {
    const record = this.runtime.getRunRecord(request.runId)
    if (record === undefined || record.session_id !== agent.session.id) throw new SopError(`unknown sop run "${request.runId}"`, 'SOP_RUN_NOT_FOUND')
    const decided = await this.runtime.decideGate(request.runId, request.taskId, 'approve')
    return runViewOf(decided, this.runtime.isLive(decided.run_id))
  }

  /** Return the open gate of one run to a new Attempt of that same node. */
  async reworkTask(agent: Agent, request: GateDecisionRequest): Promise<Record<string, unknown>> {
    const record = this.runtime.getRunRecord(request.runId)
    if (record === undefined || record.session_id !== agent.session.id) throw new SopError(`unknown sop run "${request.runId}"`, 'SOP_RUN_NOT_FOUND')
    const open = record.gates.filter(gate => gate.status === 'open' && (request.taskId === undefined || gate.node_id === request.taskId))
    if (open.length !== 1) throw new SopError(`run "${request.runId}" has no single open gate to return`, 'SOP_GATE_NOT_OPEN')
    const gate = open[0]!
    if (request.target !== undefined && request.target !== gate.node_id) {
      throw new SopError('a gate return applies only to the gated node and creates its new Attempt', 'SOP_GATE_TARGET_INVALID')
    }
    if (request.feedback === undefined || request.feedback.trim() === '') {
      throw new SopError('a gate return needs owner feedback', 'SOP_GATE_TARGET_INVALID')
    }
    const decided = await this.runtime.decideGate(request.runId, gate.node_id, 'return', request.feedback)
    return runViewOf(decided, this.runtime.isLive(decided.run_id))
  }

  /**
   * Register an observer for new Coordinator notification-outbox events.
   * The event is already persisted in the run record; a handler only routes
   * attention and never becomes the state truth.
   * @param handler - receives each newly appended event.
   * @returns a disposer that removes the handler.
   */
  registerNotificationHandler(handler: (event: NotificationEvent) => void): () => void {
    this.notificationHandlers.add(handler)
    return () => { this.notificationHandlers.delete(handler) }
  }

  /** Runtime limits and defaults for skill text and the page. */
  runtimeDefaults(): {
    defaultProvider: string
    maxConcurrentTasks: number
    taskTimeoutMs: number
    maxTaskAttempts: number
    maxRetryBackoffMs: number
    maxNestedDepth: number
    maxExpandedTasks: number
    allowScriptChecks: boolean
    maxCheckRepairs: number
    maxParallelChecks: number
    maxCheckTimeoutMs: number
  } {
    return {
      defaultProvider: this.options.defaultProvider,
      maxConcurrentTasks: this.options.maxConcurrentTasks,
      taskTimeoutMs: this.options.taskTimeoutMs,
      maxTaskAttempts: this.options.maxTaskAttempts,
      maxRetryBackoffMs: this.options.maxRetryBackoffMs,
      maxNestedDepth: this.options.maxNestedDepth,
      maxExpandedTasks: this.options.maxExpandedTasks,
      allowScriptChecks: this.options.allowScriptChecks,
      maxCheckRepairs: this.options.maxCheckRepairs,
      maxParallelChecks: this.options.maxParallelChecks,
      maxCheckTimeoutMs: this.options.maxCheckTimeoutMs,
    }
  }

  /** A node definition lookup for the existing browser views. */
  private definitionLookup() {
    return async (id: string, version: number) => {
      const resolved = await this.definitions.resolve(id, version)
      return resolved.status === 'available' ? resolved.definition : undefined
    }
  }

  /** Existing browser template cards for the catalog page. */
  async listTemplateCards(filter: { includeArchived?: boolean | undefined; query?: string | undefined } = {}): Promise<Record<string, unknown>[]> {
    const templates = await this.listTemplates(filter)
    return Promise.all(templates.map(template => legacyTemplateCard(template, this.definitionLookup())))
  }

  /** One existing browser template card, or undefined. */
  async templateCard(id: string): Promise<Record<string, unknown> | undefined> {
    const template = await this.findTemplate(id)
    return template === undefined ? undefined : legacyTemplateCard(template, this.definitionLookup())
  }

  /** Existing browser run rows for the pages. */
  listRunCards(limit = 500): Record<string, unknown>[] {
    return this.listIndexedRuns(limit).map(view => legacyRunCard(view))
  }

  /** One existing browser run row. */
  runCard(runId: string): Record<string, unknown> | undefined {
    const view = this.getIndexedRun(runId)
    return view === undefined ? undefined : legacyRunCard(view)
  }

  /** Existing browser preview card for one Session. */
  async previewCard(sessionId: string): Promise<Record<string, unknown> | undefined> {
    const staged = this.staged.get(sessionId)
    return staged === undefined ? undefined : legacyPreviewCard(sessionId, staged, this.definitionLookup())
  }

  /** Stage a draft for the Session's review card. */
  stagePreview(sessionId: string, draft: TemplateDraftInput, target: DraftTarget): StagedPreview {
    const staged = { draft, target }
    this.staged.set(sessionId, staged)
    return staged
  }

  /** Drop the staged preview. */
  clearPreview(sessionId: string): void {
    this.staged.delete(sessionId)
  }

  /** Read the staged preview. */
  getStagedPreview(sessionId: string): StagedPreview | undefined {
    return this.staged.get(sessionId)
  }

  /** Whether the host can open a template's YAML file natively. */
  canOpenTemplateFile(): boolean {
    return canOpenNativePath()
  }

  /** Open one template's YAML file, or reveal it in the file manager. */
  async openTemplateFile(id: string, mode: 'edit' | 'reveal' = 'edit'): Promise<void> {
    const entry = await this.catalog.get(id)
    if (entry === undefined) throw new SopError(`unknown sop template "${id}"`, 'SOP_TEMPLATE_NOT_FOUND')
    if (!canOpenNativePath()) {
      throw new SopError('this host has no native file opener; copy the template file path instead', 'SOP_FILE_OPEN_FAILED')
    }
    try {
      const signal = AbortSignal.timeout(5000)
      if (mode === 'reveal') await revealNativePath(entry.file, signal)
      else await openNativeTextFile(entry.file, signal)
    } catch (error: unknown) {
      throw new SopError(
        `could not open template file ${entry.file}: ${error instanceof Error ? error.message : String(error)}`,
        'SOP_FILE_OPEN_FAILED',
        { cause: error instanceof Error ? error : undefined },
      )
    }
  }

  /** Direct access for the HTTP route that appends an online YAML edit. */
  async saveTemplateDocument(templateId: string, input: TemplateDraftInput) {
    return this.runtime.createTemplate({ ...input, templateId })
  }
}

/** Run views are plain records crossing the tool and page boundary. */
type Records = Record<string, unknown>

/** Render a preview as compact markdown for the review card. */
function renderPreviewMarkdown(input: TemplateDraftInput, violations: string[], warnings: string[]): string {
  const lines: string[] = [
    `# ${input.templateId === undefined ? 'New sop template' : `Version of ${input.templateId}`}: ${input.name}`,
    '',
    `${String(input.graph.nodes.length)} node${input.graph.nodes.length === 1 ? '' : 's'}, ${String(input.graph.edges.length)} edge${input.graph.edges.length === 1 ? '' : 's'}.`,
  ]
  const definitions = input.nodeDefinitions ?? []
  if (definitions.length > 0) {
    lines.push('', 'Node definitions published with this version:')
    for (const definition of definitions) lines.push(`- \`${definition.id}@${String(definition.version)}\` (${definition.spec.kind})`)
  }
  lines.push('', 'Nodes:')
  for (const node of input.graph.nodes) {
    lines.push(`- \`${node.id}\` uses \`${node.definition.id}@${String(node.definition.version)}\``)
  }
  if (input.graph.edges.length > 0) {
    lines.push('', 'Edges:')
    for (const edge of input.graph.edges) lines.push(`- \`${edge.from}\` → \`${edge.to}\``)
  }
  if (violations.length > 0) {
    lines.push('', 'Violations:')
    for (const violation of violations) lines.push(`- ${violation}`)
  }
  if (warnings.length > 0) {
    lines.push('', 'Warnings:')
    for (const warning of warnings) lines.push(`- ${warning}`)
  }
  return lines.join('\n')
}

/** Tools still read the document's snake_case field names. */
export { templateDraftDocument, templateTargetDocument } from './template-authoring.ts'
export type { JsonValue, TemplateDraftInput, DraftTarget }
