/**
 * The template configuration view: what the template *is*, as an artifact.
 *
 * A SOP's configuration is data — a versioned node graph with runtime defaults
 * — so the page shows it the way an operator reads a config file: the raw YAML
 * (copyable, the same shape `sop_template` accepts) next to the effective
 * per-node configuration after all layers resolve.
 *
 * The authored graph is the source of truth. A version that has no readable
 * graph still falls back to its old task rows, so an older Host payload keeps
 * rendering. The raw view can also be edited here: saving validates the
 * document and appends it as the next version, so an edit never rewrites a
 * stored version.
 * @module dsh-sop/client/ConfigView
 */

import { useMemo, useState } from 'react'
import { stringify as stringifyYaml } from 'yaml'
import type { Translate } from './contract.ts'
import { fill } from './locales.ts'
import { definitionKey, definitionMapOf } from './template-graph.ts'
import type {
  DefinitionRefView,
  FailureRouteView,
  NodeDefinitionView,
  NodeSpecView,
  RetryPolicyView,
  TemplateGraphEdgeView,
  TemplateGraphNodeView,
  TemplateNodeConfigView,
  TemplateSummaryView,
  TemplateVersionView,
  TaskDefinitionView,
} from './wire.ts'

/** Props of the config view. */
export interface ConfigViewProps {
  t: Translate
  template: TemplateSummaryView
  version: TemplateVersionView | undefined
  /** The plugin default provider, as reported by the Host. */
  defaultProvider: string
  /** The host's ceiling on a template's retry policy. */
  maxTaskAttempts: number
  /** The host's cap on a single backoff, in milliseconds. */
  maxRetryBackoffMs: number
  /**
   * Save an edited YAML document as a new version of this template.
   * Resolves with the template after the append.
   */
  onSave: (document: string) => Promise<TemplateSummaryView>
}

/** Where one resolved value came from. */
export type ConfigLayer = 'plugin' | 'template' | 'node'

/** One resolved field of a node's configuration. */
export interface ResolvedField {
  value: string | number
  layer: ConfigLayer
}

/** The runtime fields a node can configure. */
const FIELDS = ['provider', 'agent', 'model', 'reasoningEffort', 'maxTokens', 'agentPreset'] as const
/** One configurable field. */
type Field = typeof FIELDS[number]

/** Localized field labels. */
const FIELD_LABEL: Record<Field, string> = {
  provider: 'provider',
  agent: 'agent',
  model: 'model',
  reasoningEffort: 'reasoningEffort',
  maxTokens: 'maxTokens',
  agentPreset: 'agentPreset',
}

/**
 * Resolve one node's effective configuration against the template defaults and
 * the plugin default.
 *
 * This mirrors the Host's resolver: the plugin default supplies both the LLM
 * provider and the subagent backend when neither the template nor the node
 * names one, and a node's own config overrides the template's defaults. The
 * page recomputes it so the view works for a version that has never run.
 * @param config - the graph node's configuration.
 * @param defaults - the version's defaults.
 * @param defaultProvider - the plugin's default provider/agent backend.
 * @returns field → resolved value and layer, for the fields that resolve.
 */
export function resolveNode(
  config: TemplateNodeConfigView | undefined,
  defaults: TemplateVersionView['defaults'],
  defaultProvider: string,
): Partial<Record<Field, ResolvedField>> {
  const pick = (
    fromNode: string | number | undefined,
    fromTemplate: string | number | undefined,
    fallback?: string | number,
  ): ResolvedField | undefined => {
    if (fromNode !== undefined) return { value: fromNode, layer: 'node' }
    if (fromTemplate !== undefined) return { value: fromTemplate, layer: 'template' }
    return fallback === undefined ? undefined : { value: fallback, layer: 'plugin' }
  }
  return {
    provider: pick(config?.provider, defaults?.provider, defaultProvider) as ResolvedField,
    agent: pick(config?.agent, defaults?.agent, defaultProvider) as ResolvedField,
    ...collapse('model', pick(config?.model, defaults?.model)),
    ...collapse('reasoningEffort', pick(config?.reasoningEffort, defaults?.reasoningEffort)),
    ...collapse('maxTokens', pick(config?.maxTokens, defaults?.maxTokens)),
    ...collapse('agentPreset', pick(config?.agentPreset, defaults?.agentPreset)),
  }
}

/** The fields a retry policy carries. */
const RETRY_FIELDS = ['maxAttempts', 'backoffMs', 'maxBackoffMs'] as const
/** One retry field. */
type RetryField = typeof RETRY_FIELDS[number]

/** A resolved retry field and the layer that supplied it. */
interface ResolvedRetryField {
  value: number
  layer: 'node' | 'template'
}

/**
 * Resolve one node's retry policy against the version's defaults.
 *
 * Mirrors the Host's resolver but stops at the authored layers: the host's
 * ceiling is shown separately, because it is the operator's decision rather than
 * the template's. An unset policy means the node is tried once.
 * @param config - the graph node's configuration.
 * @param defaults - the version's defaults.
 * @returns the resolved fields, empty when nothing authored a retry.
 */
export function resolveNodeRetry(
  config: TemplateNodeConfigView | undefined,
  defaults: TemplateVersionView['defaults'],
): Partial<Record<RetryField, ResolvedRetryField>> {
  const fromNode = config?.retry
  const fromTemplate = defaults?.retry
  const pick = (field: RetryField): ResolvedRetryField | undefined => {
    const nodeValue = fromNode?.[field]
    if (nodeValue !== undefined) return { value: nodeValue, layer: 'node' }
    const templateValue = fromTemplate?.[field]
    return templateValue === undefined ? undefined : { value: templateValue, layer: 'template' }
  }
  const resolved: Partial<Record<RetryField, ResolvedRetryField>> = {}
  for (const field of RETRY_FIELDS) {
    const entry = pick(field)
    if (entry !== undefined) resolved[field] = entry
  }
  return resolved
}

/**
 * Keep one optional entry, so an unset field stays absent from the record.
 * @param field - the field name.
 * @param resolved - the resolved field, or undefined.
 * @returns `{}` or a one-entry record.
 */
function collapse(field: Field, resolved: ResolvedField | undefined): Partial<Record<Field, ResolvedField>> {
  return resolved === undefined ? {} : { [field]: resolved }
}

/** One row of the effective-configuration table. */
interface ConfigRow {
  id: string
  /** The definition reference, when the row came from a graph node. */
  definition?: DefinitionRefView
  kind?: NodeSpecView['kind']
  /** Set on a graph node whose definition is not available in the version. */
  missing: boolean
  reference?: ConfigTemplateReference
  config: TemplateNodeConfigView | undefined
}

/** A node that points at another template instead of running runtime fields itself. */
interface ConfigTemplateReference {
  kind: 'template' | 'foreach'
  templateId: string
  version?: number
  from?: string
}

/**
 * Convert a legacy task row into the node-config shape the resolver takes.
 * @param task - the old task row.
 * @returns its runtime fields, with `agent` read as the subagent backend.
 */
function legacyTaskConfig(task: TaskDefinitionView): TemplateNodeConfigView {
  return {
    ...task.agent === undefined ? {} : { agent: task.agent },
    ...task.model === undefined ? {} : { model: task.model },
    ...task.reasoningEffort === undefined ? {} : { reasoningEffort: task.reasoningEffort },
    ...task.maxTokens === undefined ? {} : { maxTokens: task.maxTokens },
    ...task.agentPreset === undefined ? {} : { agentPreset: task.agentPreset },
    ...task.retry === undefined ? {} : { retry: task.retry },
    ...task.human === true ? { human: true } : {},
  }
}

/**
 * Build the rows the per-node tables render.
 *
 * A graph version reads its nodes and exact definitions; only a version with no
 * graph falls back to the old task rows. A node whose definition is missing
 * stays visible with its authored config and a missing marker, never as a
 * normal node.
 * @param version - the selected version.
 * @returns the node rows in authored order.
 */
function configRows(version: TemplateVersionView | undefined): ConfigRow[] {
  if (version === undefined) return []
  if (version.graph !== undefined) {
    const definitions = definitionMapOf(version)
    return version.graph.nodes.map(node => {
      const definition: NodeDefinitionView | undefined = definitions.get(definitionKey(node.definition))
      const spec = definition?.spec
      const reference = spec?.kind === 'template' || spec?.kind === 'foreach'
        ? {
          kind: spec.kind,
          templateId: spec.templateId ?? '',
          ...spec.from === undefined ? {} : { from: spec.from },
          ...spec.version === undefined ? {} : { version: spec.version },
        } satisfies ConfigTemplateReference
        : undefined
      return {
        id: node.id,
        definition: node.definition,
        ...spec === undefined ? {} : { kind: spec.kind },
        missing: definition === undefined,
        ...reference === undefined ? {} : { reference },
        config: node.config,
      }
    })
  }
  return version.tasks.map(task => {
    if (task.subSop !== undefined) {
      return {
        id: task.id,
        kind: 'template',
        missing: false,
        reference: {
          kind: 'template',
          templateId: task.subSop.templateId,
          ...task.subSop.version === undefined ? {} : { version: task.subSop.version },
        },
        config: undefined,
      }
    }
    return {
      id: task.id,
      kind: task.checks === undefined ? 'agent' : 'check',
      missing: false,
      config: legacyTaskConfig(task),
    }
  })
}

/**
 * Render the configuration view.
 * @param props - the template, the selected version, and the plugin default.
 * @returns the raw YAML and the effective per-node table.
 */
export function ConfigView({ t, template, version, defaultProvider, maxTaskAttempts, maxRetryBackoffMs, onSave }: ConfigViewProps) {
  const [copied, setCopied] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | undefined>(undefined)
  const [savedVersion, setSavedVersion] = useState<number | undefined>(undefined)
  const raw = useMemo(
    () => template.documents?.[version?.version ?? template.currentVersion] ?? stringifyYaml(configDocument(template, version), { lineWidth: 0 }),
    [template, version],
  )
  const save = async () => {
    setSaving(true)
    setSaveError(undefined)
    setSavedVersion(undefined)
    try {
      const saved = await onSave(draft)
      setEditing(false)
      setSavedVersion(saved.currentVersion)
    } catch (error: unknown) {
      setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }
  const rows = useMemo(() => configRows(version), [version])
  const nodes = useMemo(
    () => rows.map(row => ({ row, resolved: resolveNode(row.config, version?.defaults, defaultProvider) })),
    [rows, version, defaultProvider],
  )

  const copy = () => {
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
    if (clipboard === undefined) return
    void clipboard.writeText(raw).then(() => {
      setCopied(true)
      setTimeout(() => { setCopied(false) }, 1500)
    }).catch(() => undefined)
  }

  return (
    <div className="dsh-sop-config">
      <section className="dsh-sop-section">
        <header className="dsh-sop-sectionHead">
          <h2 className="dsh-sop-sectionTitle">{t('config.rawTitle')}</h2>
          <p className="dsh-sop-sectionHint">{t('config.rawHint')}</p>
          <span className="dsh-sop-configActions">
            {editing
              ? (
                <>
                  <button type="button" className="dsh-sop-refresh" disabled={saving} onClick={() => { void save() }}>
                    {saving ? t('config.saving') : t('config.save')}
                  </button>
                  <button type="button" className="dsh-sop-refresh" disabled={saving} onClick={() => {
                    setEditing(false)
                    setSaveError(undefined)
                  }}>
                    {t('config.cancel')}
                  </button>
                </>
              )
              : (
                <>
                  <button type="button" className="dsh-sop-refresh" onClick={copy}>
                    {copied ? t('config.copied') : t('config.copy')}
                  </button>
                  {template.archived === true
                    ? null
                    : (
                      <button type="button" className="dsh-sop-refresh" onClick={() => {
                        setDraft(raw)
                        setSaveError(undefined)
                        setSavedVersion(undefined)
                        setEditing(true)
                      }}>
                        {t('config.edit')}
                      </button>
                    )}
                </>
              )}
          </span>
        </header>
        <figure className="dsh-sop-figure">
          <figcaption className="dsh-sop-figureHead">
            <span className="dsh-sop-mono">{template.id}</span>
            <span>{fill(t('templates.version'), { version: version?.version ?? template.currentVersion })}</span>
          </figcaption>
          {editing
            ? (
              <textarea
                className="dsh-sop-configEditor"
                aria-label={t('config.editLabel')}
                spellCheck={false}
                value={draft}
                onChange={event => { setDraft(event.target.value) }}
              />
            )
            : <pre className="dsh-sop-pre dsh-sop-configRaw">{raw}</pre>}
        </figure>
        {saveError === undefined
          ? null
          : <p className="dsh-sop-error" role="alert">{t('config.saveFailed')} {saveError}</p>}
        {savedVersion === undefined
          ? null
          : <p className="dsh-sop-configSaveNote" role="status">{fill(t('config.savedVersion'), { version: savedVersion })}</p>}
      </section>

      <section className="dsh-sop-section">
        <header className="dsh-sop-sectionHead">
          <h2 className="dsh-sop-sectionTitle">{t('config.resolvedTitle')}</h2>
          <p className="dsh-sop-sectionHint">{t('config.resolvedHint')}</p>
        </header>
        {nodes.length === 0
          ? <p className="dsh-sop-pageNote">{t('config.noNodes')}</p>
          : (
            <div className="dsh-sop-tableWrap">
              <table className="dsh-sop-table">
                <thead>
                  <tr>
                    <th scope="col">ID</th>
                    {FIELDS.map(field => <th key={field} scope="col">{FIELD_LABEL[field]}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {nodes.map(({ row, resolved }) => (
                    <tr key={row.id} data-missing={row.missing ? 'true' : undefined}>
                      <td className="dsh-sop-mono" data-label="ID">
                        {row.id}
                        {row.missing && row.definition !== undefined
                          ? (
                            <span className="dsh-sop-tag" data-missing="true">
                              {fill(t('config.missingDefinition'), {
                                id: row.definition.id,
                                version: row.definition.version,
                              })}
                            </span>
                          )
                          : null}
                      </td>
                      {row.reference === undefined
                        ? FIELDS.map(field => {
                          const entry = resolved[field]
                          return (
                            <td key={field} data-label={FIELD_LABEL[field]}>
                              {entry === undefined
                                ? <span className="dsh-sop-configUnset">∅</span>
                                : (
                                  <span className="dsh-sop-configValue" data-layer={entry.layer}>
                                    <span className="dsh-sop-mono">{String(entry.value)}</span>
                                    <span className="dsh-sop-configLayer">{t(`config.layer.${entry.layer}`)}</span>
                                  </span>
                                )}
                            </td>
                          )
                        })
                        : (
                          <td colSpan={FIELDS.length} data-label={t('config.templateRef')}>
                            <span className="dsh-sop-configUnset">
                              {row.reference.kind === 'foreach'
                                ? fill(t('config.foreachRef'), {
                                  from: row.reference.from ?? '',
                                  template: row.reference.templateId,
                                })
                                : fill(t('config.templateRef'), { template: row.reference.templateId })}
                              {' '}
                              {row.reference.version === undefined
                                ? t('config.templateRefCurrent')
                                : fill(t('config.templateRefVersion'), { version: row.reference.version })}
                            </span>
                          </td>
                        )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </section>

      <section className="dsh-sop-section">
        <header className="dsh-sop-sectionHead">
          <h2 className="dsh-sop-sectionTitle">{t('config.retryTitle')}</h2>
          <p className="dsh-sop-sectionHint">{t('config.retryHint')}</p>
        </header>
        <ul className="dsh-sop-configLayers dsh-sop-retryList">
          {rows.filter(row => row.reference === undefined).map(row => {
            const retry = resolveNodeRetry(row.config, version?.defaults)
            const attempts = retry.maxAttempts
            const backoff = retry.backoffMs
            return (
              <li key={row.id} className="dsh-sop-mono">
                {row.id}: {attempts === undefined
                  ? t('config.retryNone')
                  : fill(t('config.retrySummary'), {
                    n: attempts.value,
                    backoff: `${String(backoff?.value ?? 0)}ms`,
                  })}
                {attempts === undefined ? null : <span className="dsh-sop-configLayer"> {fill(t('config.retryLayer'), { layer: t(`config.layer.${attempts.layer}`) })}</span>}
              </li>
            )
          })}
        </ul>
        <p className="dsh-sop-pageFoot">
          {fill(t('config.retryCeiling'), { n: maxTaskAttempts, backoff: `${String(maxRetryBackoffMs)}ms` })}
        </p>
      </section>

      <section className="dsh-sop-section">
        <header className="dsh-sop-sectionHead">
          <h2 className="dsh-sop-sectionTitle">{t('config.layersTitle')}</h2>
        </header>
        <ol className="dsh-sop-configLayers dsh-sop-layerList">
          <li>{fill(t('config.layerOrder.plugin'), { provider: defaultProvider })}</li>
          <li>{t('config.layerOrder.template')}</li>
          <li>{t('config.layerOrder.node')}</li>
          <li>{t('config.layerOrder.run')}</li>
        </ol>
      </section>
    </div>
  )
}

/**
 * Build the copyable configuration document for one template version.
 *
 * A graph version renders a real `sop-graph/v2` authoring document — the same
 * shape `sop_template` accepts, with node config and edge activation in the
 * model's snake_case fields and no task rows. Only a version with no graph
 * falls back to the old task document. Node definitions are separate immutable
 * documents and are not embedded here.
 * @param template - the template.
 * @param version - the selected version, or the current one.
 * @returns the document to show and copy.
 */
export function configDocument(template: TemplateSummaryView, version: TemplateVersionView | undefined): unknown {
  if (version?.graph !== undefined) {
    return {
      template_id: template.id,
      name: template.name,
      ...template.description === undefined ? {} : { description: template.description },
      ...version.defaults === undefined ? {} : { defaults: defaultsDocument(version.defaults) },
      graph: graphDocument(version.graph),
    }
  }
  return {
    template_id: template.id,
    name: template.name,
    ...template.description === undefined ? {} : { description: template.description },
    ...version === undefined || version.defaults === undefined ? {} : { defaults: defaultsDocument(version.defaults) },
    tasks: (version?.tasks ?? []).map(taskDocument),
  }
}

/** Write one retry policy with the tool's field names. */
function retryDocument(retry: RetryPolicyView): unknown {
  return {
    ...retry.maxAttempts === undefined ? {} : { max_attempts: retry.maxAttempts },
    ...retry.backoffMs === undefined ? {} : { backoff_ms: retry.backoffMs },
    ...retry.maxBackoffMs === undefined ? {} : { max_backoff_ms: retry.maxBackoffMs },
  }
}

/** Write one failure target in the model's snake_case shape. */
function failureTargetDocument(target: FailureRouteView['targets'][number]): unknown {
  if (target.kind === 'node') return { node: target.node }
  if (target.kind === 'definition') {
    return { definition: { id: target.definition.id, version: target.definition.version } }
  }
  return {
    template: {
      template_id: target.templateId,
      ...target.version === undefined ? {} : { version: target.version },
    },
  }
}

/** Write one node's failure routes with the tool's field names. */
function failureRoutesDocument(routes: readonly FailureRouteView[]): unknown {
  return routes.map(route => ({
    id: route.id,
    targets: route.targets.map(failureTargetDocument),
  }))
}

/** Write one graph node's config with the tool's field names. */
function nodeConfigDocument(config: TemplateNodeConfigView): unknown {
  return {
    ...config.provider === undefined ? {} : { provider: config.provider },
    ...config.agent === undefined ? {} : { agent: config.agent },
    ...config.model === undefined ? {} : { model: config.model },
    ...config.reasoningEffort === undefined ? {} : { reasoning_effort: config.reasoningEffort },
    ...config.maxTokens === undefined ? {} : { max_tokens: config.maxTokens },
    ...config.agentPreset === undefined ? {} : { agent_preset: config.agentPreset },
    ...config.retry === undefined ? {} : { retry: retryDocument(config.retry) },
    ...config.human === true ? { human: true } : {},
    ...config.repairBudget === undefined ? {} : { repair_budget: config.repairBudget },
    ...config.checkParallelism === undefined ? {} : { check_parallelism: config.checkParallelism },
    ...config.checkTimeoutMs === undefined ? {} : { check_timeout_ms: config.checkTimeoutMs },
    ...config.failureRoutes === undefined ? {} : { failure_routes: failureRoutesDocument(config.failureRoutes) },
  }
}

/** Write one graph node. */
function graphNodeDocument(node: TemplateGraphNodeView): unknown {
  return {
    id: node.id,
    definition: { id: node.definition.id, version: node.definition.version },
    ...node.config === undefined ? {} : { config: nodeConfigDocument(node.config) },
  }
}

/** Write one edge's activation rule. */
function activationDocument(activation: NonNullable<TemplateGraphEdgeView['activation']>): unknown {
  return {
    ...activation.outcomes === undefined || activation.outcomes.length === 0 ? {} : { outcomes: activation.outcomes },
    ...activation.routes === undefined || activation.routes.length === 0 ? {} : { routes: activation.routes },
  }
}

/** Write one graph edge. */
function graphEdgeDocument(edge: TemplateGraphEdgeView): unknown {
  return {
    from: edge.from,
    to: edge.to,
    ...edge.activation === undefined ? {} : { activation: activationDocument(edge.activation) },
    ...edge.bindings === undefined || edge.bindings.length === 0
      ? {}
      : { bindings: edge.bindings.map(binding => ({ output: binding.output, input: binding.input })) },
  }
}

/** Write a version's authored graph. */
function graphDocument(graph: NonNullable<TemplateVersionView['graph']>): unknown {
  return {
    protocol: graph.protocol,
    kind: graph.kind,
    nodes: graph.nodes.map(graphNodeDocument),
    edges: graph.edges.map(graphEdgeDocument),
  }
}

/** Write one legacy task in the tool's old field names. */
function taskDocument(task: TaskDefinitionView): unknown {
  return {
    id: task.id,
    ...task.do === undefined ? {} : { do: task.do },
    ...task.subSop === undefined ? {} : {
      sub_sop: {
        template_id: task.subSop.templateId,
        ...task.subSop.version === undefined ? {} : { version: task.subSop.version },
      },
    },
    ...task.dependsOn.length === 0 ? {} : { depends_on: task.dependsOn },
    ...task.agent === undefined ? {} : { agent: task.agent },
    ...task.model === undefined ? {} : { model: task.model },
    ...task.reasoningEffort === undefined ? {} : { reasoning_effort: task.reasoningEffort },
    ...task.maxTokens === undefined ? {} : { max_tokens: task.maxTokens },
    ...task.agentPreset === undefined ? {} : { agent_preset: task.agentPreset },
    ...task.output === undefined ? {} : { output: task.output },
    ...task.retry === undefined ? {} : { retry: retryDocument(task.retry) },
    // The document is what `sop_template` accepted, so it carries the gate flag
    // too: an author can copy a gated version and change one node.
    ...task.human === true ? { human: true } : {},
    ...task.checks === undefined ? {} : { checks: task.checks.map(checkDocument) },
    ...task.maxReturns === undefined ? {} : { max_returns: task.maxReturns },
  }
}

/** Write a version's shared defaults with the tool's field names. */
function defaultsDocument(defaults: NonNullable<TemplateVersionView['defaults']>): unknown {
  return {
    ...defaults.provider === undefined ? {} : { provider: defaults.provider },
    ...defaults.agent === undefined ? {} : { agent: defaults.agent },
    ...defaults.model === undefined ? {} : { model: defaults.model },
    ...defaults.reasoningEffort === undefined ? {} : { reasoning_effort: defaults.reasoningEffort },
    ...defaults.maxTokens === undefined ? {} : { max_tokens: defaults.maxTokens },
    ...defaults.agentPreset === undefined ? {} : { agent_preset: defaults.agentPreset },
    ...defaults.retry === undefined ? {} : { retry: retryDocument(defaults.retry) },
    ...defaults.repairBudget === undefined ? {} : { repair_budget: defaults.repairBudget },
    ...defaults.checkParallelism === undefined ? {} : { check_parallelism: defaults.checkParallelism },
    ...defaults.checkTimeoutMs === undefined ? {} : { check_timeout_ms: defaults.checkTimeoutMs },
  }
}

/** Write one legacy verifier with the tool's field names. */
function checkDocument(check: NonNullable<TaskDefinitionView['checks']>[number]): unknown {
  if (check.kind === 'script') {
    return {
      kind: 'script',
      run: check.run,
      ...check.workdir === undefined ? {} : { workdir: check.workdir },
      ...check.timeoutMs === undefined ? {} : { timeout_ms: check.timeoutMs },
      on_fail: {
        target: check.onFail.target,
        ...check.onFail.reason === undefined ? {} : { reason: check.onFail.reason },
      },
    }
  }
  return {
    kind: 'model',
    rubric: check.rubric,
    causes: check.causes.map(cause => ({
      id: cause.id,
      when: cause.when,
      target: cause.target === undefined ? null : cause.target,
    })),
    ...check.agent === undefined ? {} : { agent: check.agent },
    ...check.model === undefined ? {} : { model: check.model },
    ...check.reasoningEffort === undefined ? {} : { reasoning_effort: check.reasoningEffort },
    ...check.maxTokens === undefined ? {} : { max_tokens: check.maxTokens },
    ...check.agentPreset === undefined ? {} : { agent_preset: check.agentPreset },
  }
}
