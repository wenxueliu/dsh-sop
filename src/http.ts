/**
 * HTTP surface for the browser half of the SOPs page: template/run catalogs,
 * template file open/reveal, online YAML append, and the Session's staged draft.
 * Browser routes never start, cancel, or settle a run; those stay on tools
 * carrying the calling Agent.
 * @module dsh-sop/http
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { SopService } from './service.ts'
import { SopError } from './errors.ts'
import { parseTemplateAuthoringDocument } from './template-authoring.ts'

/** Every route owned by this plugin lives below this prefix. */
export const API_PREFIX = '/api/dsh-sop'
/** Run catalog. */
export const RUNS_ROUTE = `${API_PREFIX}/runs`
/** Template catalog. */
export const TEMPLATES_ROUTE = `${API_PREFIX}/templates`
/** The draft one Session's confirmation is showing. */
export const PREVIEW_ROUTE = `${API_PREFIX}/preview`

/** One run view as the browser reads it. */
export type BrowserRun = Record<string, unknown>
/** One template document as the browser reads it. */
export type BrowserTemplate = Record<string, unknown>

/** Everything one template detail view needs. */
export interface TemplateDetailPayload {
  template: BrowserTemplate
  runs: BrowserRun[]
  defaults: {
    defaultProvider: string
    maxTaskAttempts: number
    maxRetryBackoffMs: number
    maxConcurrentTasks: number
    maxCheckRepairs: number
    canOpenFile: boolean
  }
}

/** The draft under review by one Session's blocking confirmation. */
export interface PreviewPayload {
  preview: Record<string, unknown> | null
}

const NO_STORE: Readonly<Record<string, string>> = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: NO_STORE })
}

function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function limitOf(url: URL, fallback: number): number {
  const raw = url.searchParams.get('limit')
  const parsed = raw === null ? Number.NaN : Number(raw)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback
}

function segmentsBelow(pathname: string): string[] {
  const rest = pathname.slice(API_PREFIX.length).replace(/^\/+|\/+$/gu, '')
  return rest === '' ? [] : rest.split('/').map(decodeSegment)
}

/** Answer one catalog request. Exported so the route test can drive it directly. */
export async function handleCatalogRequest(sops: SopService, request: Request): Promise<Response> {
  const url = new URL(request.url)
  const [collection, id, action, ...extra] = segmentsBelow(url.pathname)
  if (extra.length > 0) return json({ error: 'not found' }, 404)
  if (collection === 'templates' && id !== undefined && (action === 'open' || action === 'reveal')) {
    if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405)
    try {
      await sops.openTemplateFile(id, action === 'reveal' ? 'reveal' : 'edit')
      return json({ ok: true })
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      const status = error instanceof SopError && error.code === 'SOP_TEMPLATE_NOT_FOUND' ? 404 : 409
      return json({ error: message }, status)
    }
  }
  if (collection === 'templates' && id !== undefined && action === 'versions') {
    if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405)
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return json({ error: 'request body must be JSON' }, 400)
    }
    const document = typeof body === 'object' && body !== null && 'document' in body
      ? (body as { document?: unknown }).document
      : undefined
    if (typeof document !== 'string' || document.trim() === '') {
      return json({ error: 'document: provide the template YAML document as a non-empty string' }, 400)
    }
    const parsed = parseTemplateAuthoringDocument(document)
    if (!parsed.ok) return json({ error: parsed.violations.join('; '), violations: parsed.violations }, 422)
    const { templateId, ...input } = parsed.input
    if (templateId !== undefined && templateId !== id) {
      const violations = [`template_id: the document names template "${templateId}", not "${id}"`]
      return json({ error: violations.join('; '), violations }, 422)
    }
    try {
      await sops.saveTemplateDocument(id, { ...input, templateId: id })
      const template = await sops.templateCard(id)
      return json({ template })
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      const code = error instanceof SopError ? error.code : undefined
      const violations = error instanceof SopError ? [...error.violations] : undefined
      const status = code === 'SOP_TEMPLATE_NOT_FOUND'
        ? 404
        : code === 'SOP_TEMPLATE_ARCHIVED'
          ? 409
          : code === 'SOP_TEMPLATE_INVALID' || code === 'SOP_PROVIDER_UNAVAILABLE'
            || code === 'SOP_CAPABILITY_UNAVAILABLE' || code === 'SOP_REFERENCE_INVALID'
            ? 422
            : 500
      return json({ error: message, ...violations === undefined ? {} : { violations } }, status)
    }
  }
  if (action !== undefined) return json({ error: 'not found' }, 404)
  if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'method not allowed' }, 405)

  if (collection === 'runs') {
    if (id === undefined) return json({ runs: sops.listRunCards(limitOf(url, 500)) })
    const run = sops.runCard(id)
    if (run === undefined) return json({ error: `unknown sop run "${id}"` }, 404)
    return json({ run })
  }

  if (collection === 'templates') {
    if (id === undefined) {
      const query = url.searchParams.get('q')
      const includeArchived = url.searchParams.get('archived')
      const templates = await sops.listTemplateCards({
        ...query === null || query.trim() === '' ? {} : { query },
        ...includeArchived === null ? {} : { includeArchived: includeArchived === 'true' || includeArchived === '1' },
      })
      return json({ templates })
    }
    const template = await sops.templateCard(id)
    if (template === undefined) return json({ error: `unknown sop template "${id}"` }, 404)
    const defaults = sops.runtimeDefaults()
    return json({
      template,
      runs: sops.listRunCards().filter(run => run.templateId === id),
      defaults: {
        defaultProvider: defaults.defaultProvider,
        maxTaskAttempts: defaults.maxTaskAttempts,
        maxRetryBackoffMs: defaults.maxRetryBackoffMs,
        maxConcurrentTasks: defaults.maxConcurrentTasks,
        maxCheckRepairs: defaults.maxCheckRepairs,
        canOpenFile: sops.canOpenTemplateFile(),
      },
    } satisfies TemplateDetailPayload)
  }

  if (collection === 'preview') {
    if (id === undefined) return json({ error: 'not found' }, 404)
    const preview = await sops.previewCard(id)
    return json({ preview: preview ?? null } satisfies PreviewPayload)
  }

  return json({ error: 'not found' }, 404)
}

/** Register the catalog and template-file routes for the lifetime of the calling fiber. */
export function registerRoutes(ctx: Context, sops: SopService): void {
  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => scope.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      resource: (request: Request) => handleCatalogRequest(sops, request),
    }), 'dsh-sop.http')
  })
}
