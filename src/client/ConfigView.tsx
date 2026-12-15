/**
 * The template configuration view: what the template *is*, as an artifact.
 *
 * A SOP's configuration is data — a versioned task graph with runtime
 * defaults — so the page shows it the way an operator reads a config file: the
 * raw YAML (copyable, the same shape `sop_template` accepts) next to the
 * effective per-node configuration after all layers resolve.
 *
 * The raw view is the authored source of truth; the resolved table answers the
 * question the raw view cannot: "what model will this node actually run on?"
 * @module dsh-sop/client/ConfigView
 */

import { useMemo, useState } from 'react'
import { stringify as stringifyYaml } from 'yaml'
import type { Translate } from './contract.ts'
import { fill } from './locales.ts'
import type { TemplateSummaryView, TemplateVersionView } from './wire.ts'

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
}

/** Where one resolved value came from. */
export type ConfigLayer = 'plugin' | 'template' | 'task'

/** One resolved field of a node's configuration. */
export interface ResolvedField {
  value: string | number
  layer: ConfigLayer
}

/** The runtime fields a node can configure. */
const FIELDS = ['provider', 'model', 'reasoningEffort', 'maxTokens', 'agentPreset'] as const
/** One configurable field. */
type Field = typeof FIELDS[number]

/** Localized field labels. */
const FIELD_LABEL: Record<Field, string> = {
  provider: 'provider',
  model: 'model',
  reasoningEffort: 'reasoningEffort',
  maxTokens: 'maxTokens',
  agentPreset: 'agentPreset',
}

/**
 * Resolve one node's effective configuration against the template defaults and
 * the plugin default.
 *
 * This mirrors the Host's resolver; the page recomputes it so the view works for
 * a template version that has never run (and so a run's stored config is only
 * needed for the run detail).
 * @param task - the version's task.
 * @param defaults - the version's defaults.
 * @param defaultProvider - the plugin's default provider.
 * @returns field → resolved value and layer, for the fields that resolve.
 */
export function resolveNode(
  task: TemplateVersionView['tasks'][number],
  defaults: TemplateVersionView['defaults'],
  defaultProvider: string,
): Partial<Record<Field, ResolvedField>> {
  const pick = (
    fromTask: string | number | undefined,
    fromTemplate: string | number | undefined,
    fallback?: string | number,
  ): ResolvedField | undefined => {
    if (fromTask !== undefined) return { value: fromTask, layer: 'task' }
    if (fromTemplate !== undefined) return { value: fromTemplate, layer: 'template' }
    return fallback === undefined ? undefined : { value: fallback, layer: 'plugin' }
  }
  return {
    provider: pick(task.agent, defaults?.provider, defaultProvider) as ResolvedField,
    ...collapse('model', pick(task.model, defaults?.model)),
    ...collapse('reasoningEffort', pick(task.reasoningEffort, defaults?.reasoningEffort)),
    ...collapse('maxTokens', pick(task.maxTokens, defaults?.maxTokens)),
    ...collapse('agentPreset', pick(task.agentPreset, defaults?.agentPreset)),
  }
}

/** The fields a retry policy carries. */
const RETRY_FIELDS = ['maxAttempts', 'backoffMs', 'maxBackoffMs'] as const
/** One retry field. */
type RetryField = typeof RETRY_FIELDS[number]

/** A resolved retry field and the layer that supplied it. */
interface ResolvedRetryField {
  value: number
  layer: 'task' | 'template'
}

/**
 * Resolve one node's retry policy against the version's defaults.
 *
 * Mirrors the Host's resolver but stops at the authored layers: the host's
 * ceiling is shown separately, because it is the operator's decision rather than
 * the template's. `null` means the node is tried once.
 * @param task - the version's task.
 * @param defaults - the version's defaults.
 * @returns the resolved fields, empty when nothing authored a retry.
 */
export function resolveNodeRetry(
  task: TemplateVersionView['tasks'][number],
  defaults: TemplateVersionView['defaults'],
): Partial<Record<RetryField, ResolvedRetryField>> {
  const fromTask = task.retry
  const fromTemplate = defaults?.retry
  const pick = (field: RetryField): ResolvedRetryField | undefined => {
    const taskValue = fromTask?.[field]
    if (taskValue !== undefined) return { value: taskValue, layer: 'task' }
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

/**
 * Render the configuration view.
 * @param props - the template, the selected version, and the plugin default.
 * @returns the raw JSON and the resolved per-node table.
 */
export function ConfigView({ t, template, version, defaultProvider, maxTaskAttempts, maxRetryBackoffMs }: ConfigViewProps) {
  const [copied, setCopied] = useState(false)
  const raw = useMemo(
    () => stringifyYaml(configDocument(template, version), { lineWidth: 0 }),
    [template, version],
  )
  const nodes = version?.tasks.map(task => ({
    task,
    resolved: resolveNode(task, version.defaults, defaultProvider),
  })) ?? []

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
          <button type="button" className="dsh-sop-refresh" onClick={copy}>
            {copied ? t('config.copied') : t('config.copy')}
          </button>
        </header>
        <figure className="dsh-sop-figure">
          <figcaption className="dsh-sop-figureHead">
            <span className="dsh-sop-mono">{template.id}</span>
            <span>{fill(t('templates.version'), { version: version?.version ?? template.currentVersion })}</span>
          </figcaption>
          <pre className="dsh-sop-pre dsh-sop-configRaw">{raw}</pre>
        </figure>
      </section>

      <section className="dsh-sop-section">
        <header className="dsh-sop-sectionHead">
          <h2 className="dsh-sop-sectionTitle">{t('config.resolvedTitle')}</h2>
          <p className="dsh-sop-sectionHint">{t('config.resolvedHint')}</p>
        </header>
        {nodes.length === 0
          ? <p className="dsh-sop-pageNote">{t('config.noTasks')}</p>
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
                  {nodes.map(({ task, resolved }) => (
                    <tr key={task.id}>
                      <td className="dsh-sop-mono" data-label="ID">{task.id}</td>
                      {task.subSop === undefined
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
                          <td colSpan={FIELDS.length} data-label={t('task.subSop')}>
                            <span className="dsh-sop-configUnset">
                              {t('task.subSop')}: <span className="dsh-sop-mono">{task.subSop.templateId}</span>
                              {' '}
                              {task.subSop.version === undefined
                                ? t('task.subSopCurrent')
                                : fill(t('task.subSopVersion'), { version: task.subSop.version })}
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
          {nodes.filter(({ task }) => task.subSop === undefined).map(({ task }) => {
            const retry = resolveNodeRetry(task, version?.defaults)
            const attempts = retry.maxAttempts
            const backoff = retry.backoffMs
            return (
              <li key={task.id} className="dsh-sop-mono">
                {task.id}: {attempts === undefined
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
          <li>{t('config.layerOrder.task')}</li>
          <li>{t('config.layerOrder.run')}</li>
        </ol>
      </section>
    </div>
  )
}

/**
 * Build the copyable configuration document for one template version.
 *
 * It is the same shape `sop_template` accepts, so an operator can take the
 * YAML, edit it, and append it as a new version — the view is a config file,
 * not a description of one. The stored template itself is YAML too; the path
 * in the template header opens that file, where editing the current version in
 * place does not bump its number.
 * @param template - the template.
 * @param version - the selected version, or the current one.
 * @returns the document to show and copy.
 */
export function configDocument(template: TemplateSummaryView, version: TemplateVersionView | undefined): unknown {
  return {
    template_id: template.id,
    name: template.name,
    ...template.description === undefined ? {} : { description: template.description },
    ...version === undefined || version.defaults === undefined ? {} : { defaults: defaultsDocument(version.defaults) },
    tasks: (version?.tasks ?? []).map(task => ({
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
      // The document is what `sop_template` accepts, so it carries the gate
      // flag too: an author can copy a gated version and change one node.
      ...task.human === true ? { human: true } : {},
      ...task.checks === undefined ? {} : { checks: task.checks.map(checkDocument) },
      ...task.maxReturns === undefined ? {} : { max_returns: task.maxReturns },
    })),
  }
}

/** Write one retry policy with the tool's field names. */
function retryDocument(retry: NonNullable<TemplateVersionView['tasks'][number]['retry']>): unknown {
  return {
    ...retry.maxAttempts === undefined ? {} : { max_attempts: retry.maxAttempts },
    ...retry.backoffMs === undefined ? {} : { backoff_ms: retry.backoffMs },
    ...retry.maxBackoffMs === undefined ? {} : { max_backoff_ms: retry.maxBackoffMs },
  }
}

/** Write a version's shared defaults with the tool's field names. */
function defaultsDocument(defaults: NonNullable<TemplateVersionView['defaults']>): unknown {
  return {
    ...defaults.provider === undefined ? {} : { provider: defaults.provider },
    ...defaults.model === undefined ? {} : { model: defaults.model },
    ...defaults.reasoningEffort === undefined ? {} : { reasoning_effort: defaults.reasoningEffort },
    ...defaults.maxTokens === undefined ? {} : { max_tokens: defaults.maxTokens },
    ...defaults.agentPreset === undefined ? {} : { agent_preset: defaults.agentPreset },
    ...defaults.retry === undefined ? {} : { retry: retryDocument(defaults.retry) },
  }
}

/** Write one verifier with the tool's field names. */
function checkDocument(check: NonNullable<TemplateVersionView['tasks'][number]['checks']>[number]): unknown {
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
