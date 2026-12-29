/**
 * HTTP client for the Host's SOP catalog and template files.
 *
 * The page is a browser half with no Host services of its own, so everything it
 * shows arrives over two routes: the list endpoints (`/runs`, `/templates`) and
 * the detail endpoints (`/runs/{id}`, `/templates/{id}`). Opening or revealing a
 * template's YAML file and saving an edited document as a new version are the
 * POSTs; the Host derives the path from the id.
 * @module dsh-sop/client/catalog
 */

import type {
  IndexedRunView,
  RunDetailView,
  TemplateDetailView,
  TemplateSummaryView,
} from './wire.ts'
import {
  readRunCatalog,
  readRunDetail,
  readTemplate,
  readTemplateCatalog,
  readTemplateDetail,
} from './wire.ts'

/** Base path of every route this plugin owns. */
const BASE = 'api/dsh-sop'

/** A read failure the UI can show without a stack trace. */
export class CatalogError extends Error {
  /** HTTP status, or 0 for a transport failure. */
  readonly status: number

  /**
   * @param message - human-readable failure text.
   * @param status - HTTP status, or 0 when the request never completed.
   */
  constructor(message: string, status: number) {
    super(message)
    this.name = 'CatalogError'
    this.status = status
  }
}

/**
 * GET one catalog route relative to the application base.
 * @param path - path below `/api/dsh-sop`.
 * @param signal - abort signal for a superseded read.
 * @returns the parsed JSON body.
 * @throws {@link CatalogError} when the request fails or the body is not JSON.
 */
async function getJson(path: string, signal?: AbortSignal): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(new URL(`${BASE}/${path}`, document.baseURI), {
      signal: signal ?? null,
      headers: { accept: 'application/json' },
    })
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new CatalogError(error instanceof Error ? error.message : 'request failed', 0)
  }
  if (!response.ok) {
    throw new CatalogError(await failureText(response), response.status)
  }
  try {
    return await response.json() as unknown
  } catch {
    throw new CatalogError('response was not valid JSON', response.status)
  }
}

/**
 * @param response - a non-OK response.
 * @returns the Host's error message when it sent one, else the status line.
 */
async function failureText(response: Response): Promise<string> {
  try {
    const body = await response.json() as unknown
    if (typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string') {
      return body.error
    }
  } catch {
    // Fall through to the status line.
  }
  return `HTTP ${String(response.status)}`
}

/**
 * @param signal - abort signal.
 * @returns every indexed run, newest first.
 * @throws {@link CatalogError} when the payload is not a run catalog.
 */
export async function fetchRuns(signal?: AbortSignal): Promise<IndexedRunView[]> {
  const runs = readRunCatalog(await getJson('runs', signal))
  if (runs === undefined) throw new CatalogError('run catalog had an unexpected shape', 0)
  return runs
}

/**
 * @param options - a search term and whether to include archived templates.
 * @param signal - abort signal.
 * @returns the matching templates with all of their versions, newest change first.
 * @throws {@link CatalogError} when the payload is not a template catalog.
 */
export async function fetchTemplates(
  options: { query?: string | undefined; includeArchived?: boolean | undefined } = {},
  signal?: AbortSignal,
): Promise<TemplateSummaryView[]> {
  const params = new URLSearchParams()
  if (options.query !== undefined && options.query.trim() !== '') params.set('q', options.query.trim())
  if (options.includeArchived === true) params.set('archived', 'true')
  const suffix = params.size === 0 ? '' : `?${params.toString()}`
  const templates = readTemplateCatalog(await getJson(`templates${suffix}`, signal))
  if (templates === undefined) throw new CatalogError('template catalog had an unexpected shape', 0)
  return templates
}

/**
 * @param id - template id.
 * @param signal - abort signal.
 * @returns the template and its runs.
 * @throws {@link CatalogError} when the template is unknown or malformed.
 */
export async function fetchTemplateDetail(id: string, signal?: AbortSignal): Promise<TemplateDetailView> {
  const detail = readTemplateDetail(await getJson(`templates/${encodeURIComponent(id)}`, signal))
  if (detail === undefined) throw new CatalogError(`template "${id}" could not be read`, 0)
  return detail
}

/**
 * Ask the Host to open or reveal one template's YAML file.
 * @param id - template id.
 * @param mode - `edit` opens it in the default text editor; `reveal` shows it in the file manager.
 * @throws {@link CatalogError} when the Host cannot open the file.
 */
export async function openTemplateFile(id: string, mode: 'edit' | 'reveal'): Promise<void> {
  let response: Response
  try {
    response = await fetch(new URL(`${BASE}/templates/${encodeURIComponent(id)}/${mode === 'reveal' ? 'reveal' : 'open'}`, document.baseURI), {
      method: 'POST',
      headers: { accept: 'application/json' },
    })
  } catch (error: unknown) {
    throw new CatalogError(error instanceof Error ? error.message : 'request failed', 0)
  }
  if (!response.ok) throw new CatalogError(await failureText(response), response.status)
}

/**
 * Save an edited template YAML document as a new version.
 *
 * The Host validates the document and appends it; the previous version is kept
 * and the returned template's `currentVersion` is the new number.
 * @param id - template id the document belongs to.
 * @param text - the flat YAML document shown in the Config tab.
 * @returns the template after the append.
 * @throws {@link CatalogError} when the document is invalid or the save fails.
 */
export async function saveTemplateVersion(id: string, text: string): Promise<TemplateSummaryView> {
  let response: Response
  try {
    response = await fetch(new URL(`${BASE}/templates/${encodeURIComponent(id)}/versions`, document.baseURI), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ document: text }),
    })
  } catch (error: unknown) {
    throw new CatalogError(error instanceof Error ? error.message : 'request failed', 0)
  }
  if (!response.ok) throw new CatalogError(await failureText(response), response.status)
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new CatalogError('response was not valid JSON', response.status)
  }
  const template = typeof payload === 'object' && payload !== null && 'template' in payload
    ? readTemplate((payload as { template: unknown }).template)
    : undefined
  if (template === undefined) throw new CatalogError('saved template had an unexpected shape', 0)
  return template
}

/**
 * @param id - run id.
 * @param signal - abort signal.
 * @returns the run and, when it still exists, its template.
 * @throws {@link CatalogError} when the run is unknown or malformed.
 */
export async function fetchRunDetail(id: string, signal?: AbortSignal): Promise<RunDetailView> {
  const detail = readRunDetail(await getJson(`runs/${encodeURIComponent(id)}`, signal))
  if (detail === undefined) throw new CatalogError(`run "${id}" could not be read`, 0)
  return detail
}
