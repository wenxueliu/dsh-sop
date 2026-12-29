/**
 * The authoring YAML document for one template version.
 *
 * A draft is `template_id` (append target), `name`, `description`, `defaults`,
 * `graph`, and optionally `node_definitions` to publish alongside the version.
 * A full document returned by `get` carries `current_version` and `versions`;
 * feeding it back to preview/create is a no-op. Everything is snake_case and
 * maps directly to the model schemas.
 * @module dsh-sop/template-authoring
 */

import { parse, stringify } from 'yaml'
import { z } from 'zod'
import { defaultsSchema, graphSchema, nodeDefinitionSchema, templateVersionSchema } from './model.ts'
import type { NodeDefinition, SopGraph, TemplateDefaults, TemplateRecord, TemplateVersion } from './model.ts'

/** A structured authoring input, independent of YAML serialization. */
export interface TemplateDraftInput {
  templateId?: string | undefined
  name: string
  description?: string | undefined
  defaults?: TemplateDefaults | undefined
  graph: SopGraph
  /** Definitions to publish before validating the graph (new versions only). */
  nodeDefinitions?: NodeDefinition[] | undefined
}

/** One validated authoring document. */
export type ParsedAuthoringDocument =
  | { ok: true; input: TemplateDraftInput }
  | { ok: false; violations: string[] }

const draftDocumentSchema = z.object({
  template_id: z.string().trim().min(1).max(80).optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(320).optional(),
  defaults: defaultsSchema.optional(),
  graph: graphSchema.optional(),
  node_definitions: z.array(nodeDefinitionSchema).min(1).max(64).optional(),
  current_version: z.number().int().positive().optional(),
  archived: z.boolean().optional(),
  updated_at: z.number().int().nonnegative().optional(),
  file: z.string().optional(),
  versions: z.array(templateVersionSchema).min(1).optional(),
}).strict()

/** Format zod issues as path-qualified violation messages. */
function messagesOf(error: z.ZodError, prefix: string): string[] {
  return error.issues.slice(0, 40).map(issue => {
    let path = prefix
    for (const part of issue.path) path += typeof part === 'number' ? `[${String(part)}]` : `.${String(part)}`
    return `${path}: ${issue.message}`
  })
}

/**
 * Parse one YAML authoring document.
 * @param text - YAML in flat draft or full stored form.
 * @returns the validated input, or every violation.
 */
export function parseTemplateAuthoringDocument(text: string): ParsedAuthoringDocument {
  let raw: unknown
  try {
    raw = parse(text)
  } catch (error: unknown) {
    return { ok: false, violations: [`invalid YAML: ${error instanceof Error ? error.message : String(error)}`] }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, violations: ['template: a template document must be a YAML mapping'] }
  }
  const parsed = draftDocumentSchema.safeParse(raw)
  if (!parsed.success) return { ok: false, violations: messagesOf(parsed.error, 'template') }
  const doc = parsed.data
  if (doc.versions !== undefined && doc.graph !== undefined) {
    return { ok: false, violations: ['template: declare a graph either at the top level or inside `versions`, not both'] }
  }
  let graph = doc.graph
  let defaults = doc.defaults
  if (graph === undefined && doc.versions !== undefined) {
    const ordered = [...doc.versions].sort((left, right) => left.version - right.version)
    const selected = doc.current_version === undefined
      ? ordered[ordered.length - 1]
      : ordered.find(version => version.version === doc.current_version)
    if (selected === undefined) {
      return { ok: false, violations: [`current_version: ${String(doc.current_version)} is not one of the declared versions`] }
    }
    graph = selected.graph
    defaults = selected.defaults
  }
  if (graph === undefined) {
    return { ok: false, violations: ['graph: a template document needs a `graph`, or `versions` whose current version supplies it'] }
  }
  return {
    ok: true,
    input: {
      ...doc.template_id === undefined ? {} : { templateId: doc.template_id },
      name: doc.name,
      ...doc.description === undefined ? {} : { description: doc.description },
      ...defaults === undefined ? {} : { defaults },
      graph,
      ...doc.node_definitions === undefined ? {} : { nodeDefinitions: doc.node_definitions },
    },
  }
}

/**
 * Render the flat authoring document for one draft input.
 * @param input - the draft input.
 * @returns a plain YAML-serializable document.
 */
export function templateDraftDocument(input: TemplateDraftInput): unknown {
  return {
    ...input.templateId === undefined ? {} : { template_id: input.templateId },
    name: input.name,
    ...input.description === undefined ? {} : { description: input.description },
    ...input.defaults === undefined ? {} : { defaults: input.defaults },
    graph: input.graph,
    ...input.nodeDefinitions === undefined ? {} : { node_definitions: input.nodeDefinitions },
  }
}

/**
 * Render one stored template as the full document `get` returns.
 * @param record - the stored template.
 * @returns a plain YAML-serializable document.
 */
export function templateDocumentOf(record: TemplateRecord): unknown {
  return {
    template_id: record.template_id,
    name: record.name,
    ...record.description === undefined ? {} : { description: record.description },
    current_version: record.current_version,
    ...record.archived === true ? { archived: true } : {},
    ...record.updated_at === undefined ? {} : { updated_at: record.updated_at },
    ...record.file === undefined ? {} : { file: record.file },
    versions: record.versions.map(version => ({
      version: version.version,
      created_at: version.created_at,
      ...version.defaults === undefined ? {} : { defaults: version.defaults },
      graph: version.graph,
    })),
  }
}

/** Render one stored template as YAML text for the model-facing tool. */
export function renderTemplateDocument(record: TemplateRecord): string {
  return stringify(templateDocumentOf(record), { lineWidth: 0 })
}

/** Build the stored record for a draft before it is committed. */
export function buildTemplateVersion(
  input: TemplateDraftInput,
  version: number,
  now: number,
): TemplateVersion {
  return {
    version,
    created_at: now,
    ...input.defaults === undefined ? {} : { defaults: input.defaults },
    graph: input.graph,
  }
}

/** What a preview's draft target is: new template or append to an existing one. */
export interface DraftTarget {
  templateId?: string | undefined
  version: number
  currentVersion?: number | undefined
}

/** Describe where a draft will land using the document's field names. */
export function templateTargetDocument(target: DraftTarget): Record<string, unknown> {
  return {
    ...target.templateId === undefined ? {} : { template_id: target.templateId },
    version: target.version,
    ...target.currentVersion === undefined ? {} : { current_version: target.currentVersion },
  }
}
