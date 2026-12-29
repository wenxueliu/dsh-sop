/**
 * The bundled `sop` skill: one instruction set for authoring and executing SOPs.
 *
 * The file is read on discovery and again on every load, so the host-configuration
 * section appended to the body always reflects the resolved `dsh-sop` config.
 * @module dsh-sop/skill
 */

import { readFile } from 'node:fs/promises'
import { dirname, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { BUNDLED_SKILL_RANK } from '@deepseek-ai/dsh-skill'
import type { SkillCandidate, SkillDefinition } from '@deepseek-ai/dsh-skill'
import { currentUserName } from './owners.ts'

/** Cordis plugin name. */
export const name = 'sop-skill'
/** Services required by the skill provider. */
export const inject = ['skills']

const PROVIDER_NAME = 'dsh-sop'
const SKILL_URL = new URL('../skills/sop/SKILL.md', import.meta.url)
const RESOURCE_BASE = {
  kind: 'directory',
  path: dirname(fileURLToPath(SKILL_URL)).split(sep).join('/'),
} as const
const INVOCATION = { modelInvocable: true, userInvocable: true } as const

/** Parsed frontmatter plus the body the model receives. */
export interface ParsedSkill {
  /** Kebab-case skill name from the frontmatter. */
  readonly name: string
  /** Routing description from the frontmatter. */
  readonly description: string
  /** Instruction body after the closing frontmatter fence. */
  readonly content: string
}

/**
 * Parse the skill file's YAML frontmatter.
 *
 * Only the two fields the skill registry needs are read. `description` is
 * authored as a JSON string so this parser needs no YAML dependency.
 * @param raw - the complete SKILL.md text.
 * @returns the parsed identity and the body after the closing `---`.
 * @throws when the frontmatter is missing, the name is not kebab-case, or the
 *   description is absent.
 */
export function parseSkill(raw: string): ParsedSkill {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (match === null) throw new Error('dsh-sop: skills/sop/SKILL.md has no YAML frontmatter')
  const frontmatter = match[1] ?? ''
  const field = (key: string): string | undefined => {
    const line = new RegExp(`^${key}:[ \\t]*(.*)$`, 'mu').exec(frontmatter)?.[1]
    return line?.trim()
  }
  const skillName = field('name')
  if (skillName === undefined || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(skillName)) {
    throw new Error('dsh-sop: skills/sop/SKILL.md has an invalid "name"')
  }
  const rawDescription = field('description')
  if (rawDescription === undefined || rawDescription === '') {
    throw new Error('dsh-sop: skills/sop/SKILL.md has no "description"')
  }
  let description: unknown = rawDescription
  if (rawDescription.startsWith('"')) {
    try {
      description = JSON.parse(rawDescription)
    } catch {
      description = rawDescription
    }
  }
  if (typeof description !== 'string' || description.trim() === '') {
    throw new Error('dsh-sop: skills/sop/SKILL.md has an invalid "description"')
  }
  return {
    name: skillName,
    description,
    content: raw.slice(match[0].length).trim(),
  }
}

/**
 * Read and parse the packaged skill.
 * @param signal - cancellation for the read.
 * @returns the parsed skill.
 */
async function readSkill(signal: AbortSignal | undefined): Promise<ParsedSkill> {
  return parseSkill(await readFile(SKILL_URL, { encoding: 'utf8', signal }))
}

/**
 * Describe the resolved host configuration the model should respect.
 *
 * A skill is static text, so the host's live defaults are injected on every load
 * instead of being baked into the file. Without the SOP service (the skill
 * loaded alone) the section is omitted rather than invented.
 * @param ctx - context that may carry the SOP service.
 * @returns a markdown section, or an empty string when the service is absent.
 */
export function hostSection(ctx: Context): string {
  const sops = ctx.get('sops')
  if (sops === undefined) return ''
  const defaults = sops.runtimeDefaults()
  return [
    '',
    '## Host configuration',
    '',
    'This host resolves `dsh-sop` as follows. Use these values when choosing',
    'defaults and when telling the user what the host accepts; do not invent a',
    'provider or model.',
    '',
    `- Default provider when neither the template, the task, nor the run names one: \`${defaults.defaultProvider}\`.`,
    `- Default task owner for any node a run's \`owners\` map leaves out: \`${currentUserName()}\`.`,
    `- Parallel tasks: up to ${String(defaults.maxConcurrentTasks)}; per-attempt timeout: ${String(defaults.taskTimeoutMs)} ms; max attempts per task: ${String(defaults.maxTaskAttempts)}; retry backoff cap: ${String(defaults.maxRetryBackoffMs)} ms.`,
    `- Template references nest at most ${String(defaults.maxNestedDepth)} deep; template references and fan-out expansions together produce at most ${String(defaults.maxExpandedTasks)} tasks per run.`,
    `- Script checks are ${defaults.allowScriptChecks ? 'enabled' : 'disabled'}; a check node sends work back at most ${String(defaults.maxCheckRepairs)} times automatically, runs up to ${String(defaults.maxParallelChecks)} checks at once, and each script check times out after ${String(defaults.maxCheckTimeoutMs)} ms.`,
    '',
  ].join('\n')
}

/**
 * Build the model-facing definition for a discovered skill.
 * @param candidate - the candidate discovery returned.
 * @param ctx - context that may carry the SOP service.
 * @param skill - the freshly read skill.
 * @returns the complete definition, with the host section appended.
 */
function definitionOf(candidate: SkillCandidate, ctx: Context, skill: ParsedSkill): SkillDefinition {
  const { rank: _rank, locator: _locator, ...summary } = candidate
  return { ...summary, content: skill.content + hostSection(ctx) }
}

/**
 * @param error - any thrown value.
 * @returns its message, never an empty string.
 */
function messageOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.trim() === '' ? 'no reason was reported' : message.trim()
}

/**
 * Register the bundled `sop` skill provider on `ctx.skills`.
 * @param ctx - context carrying the skill registry.
 */
export function apply(ctx: Context): void {
  ctx.skills.registerProvider(() => ({
    name: PROVIDER_NAME,
    async list(options) {
      try {
        const skill = await readSkill(options.signal)
        return [{
          name: skill.name,
          description: skill.description,
          invocation: INVOCATION,
          provider: PROVIDER_NAME,
          source: 'bundled',
          rank: BUNDLED_SKILL_RANK,
          resourceBase: RESOURCE_BASE,
          locator: SKILL_URL,
        }]
      } catch (error) {
        if (options.signal?.aborted === true) throw error
        ctx.logger.warn(`dsh-sop: skill "${SKILL_URL.pathname}" is unavailable: ${messageOf(error)}`)
        return []
      }
    },
    async get(candidate, options) {
      const skill = await readSkill(options.signal)
      return definitionOf(candidate, ctx, skill)
    },
  }))
}
