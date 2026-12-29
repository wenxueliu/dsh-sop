/**
 * The bundled `sop` skill: its parsed identity, its provider registration, and
 * the preflight it must teach the model.
 *
 * The skill is what the agent reads before calling `sop_template` or `sop_run`,
 * so these tests pin the file's packaging and the host-configuration section
 * that turns "check the parameters" into real values instead of guesses.
 */
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { apply, hostSection, parseSkill } from '../src/skill.ts'
import { currentUserName } from '../src/owners.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const skillFile = join(root, 'skills/sop/SKILL.md')
const raw = readFileSync(skillFile, 'utf8')
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'))

/** The provider shape the registry receives, kept local so the test needs no service. */
interface Provider {
  readonly name: string
  list(options: { readonly signal?: AbortSignal }): Promise<{
    readonly name: string
    readonly description: string
    readonly invocation: { readonly modelInvocable: boolean; readonly userInvocable: boolean }
    readonly provider: string
    readonly source: string
    readonly rank: number
    readonly resourceBase: { readonly kind: string; readonly path: string }
    readonly locator: unknown
  }[]>
  get(
    candidate: Awaited<ReturnType<Provider['list']>>[number],
    options: { readonly signal?: AbortSignal },
  ): Promise<{ readonly content: string }>
}

/** Resolved defaults the host section renders. */
const defaults = {
  defaultProvider: 'spawn',
  maxConcurrentTasks: 4,
  taskTimeoutMs: 7_200_000,
  maxTaskAttempts: 5,
  maxRetryBackoffMs: 30_000,
  maxNestedDepth: 3,
  maxExpandedTasks: 128,
  allowScriptChecks: false,
  maxCheckRepairs: 3,
  maxParallelChecks: 4,
  maxCheckTimeoutMs: 600_000,
}

/**
 * Register the provider against a recording fake registry.
 * @param sops - the SOP service double, or undefined to model a host without it.
 * @returns the provider `apply` registered.
 */
function providerOf(sops?: { runtimeDefaults: () => typeof defaults }): Provider {
  let factory: (() => Provider) | undefined
  const ctx = {
    skills: {
      registerProvider: (registered: () => Provider) => {
        factory = registered
        return () => undefined
      },
    },
    logger: { warn: () => undefined },
    get: (name: string) => (name === 'sops' ? sops : undefined),
  } as unknown as Context
  apply(ctx)
  if (factory === undefined) throw new Error('apply did not register a skill provider')
  return factory()
}

describe('the bundled sop skill', () => {
  it('parses name, description, and body from the SKILL.md frontmatter', () => {
    const skill = parseSkill(raw)
    expect(skill.name).toBe('sop')
    expect(skill.description).toContain('sop_template')
    expect(skill.description).toContain('sop_run')
    expect(skill.content).not.toContain('---\nname:')
    expect(skill.content).toContain('## Preflight')
  })

  it('teaches the preflight and the ask-the-user rule', () => {
    const { content } = parseSkill(raw)
    expect(content).toContain('ask_user_question')
    expect(content).toContain('preview')
    expect(content).toContain('SOP_PROVIDER_UNAVAILABLE')
    expect(content).toContain('SOP_CAPABILITY_UNAVAILABLE')
    expect(content).toContain('Do not guess')
    expect(content).toContain('sop-graph/v2')
    expect(content).toContain('Node Report')
  })

  it('registers one bundled model-invocable candidate named sop', async () => {
    const provider = providerOf()
    expect(provider.name).toBe('dsh-sop')
    const candidates = await provider.list({})
    expect(candidates).toHaveLength(1)
    const [candidate] = candidates
    expect(candidate?.name).toBe('sop')
    expect(candidate?.source).toBe('bundled')
    expect(candidate?.provider).toBe('dsh-sop')
    expect(candidate?.rank).toBe(600)
    expect(candidate?.invocation).toEqual({ modelInvocable: true, userInvocable: true })
    expect(candidate?.resourceBase.kind).toBe('directory')
    expect(candidate?.resourceBase.path).toBe(join(root, 'skills/sop').split(sep).join('/'))
    expect(typeof candidate?.description).toBe('string')
  })

  it('appends the resolved host configuration to every load', async () => {
    const provider = providerOf({ runtimeDefaults: () => defaults })
    const [candidate] = await provider.list({})
    if (candidate === undefined) throw new Error('no candidate')
    const definition = await provider.get(candidate, {})
    expect(definition.content).toContain('`spawn`')
    expect(definition.content).toContain('Script checks are disabled')
    expect(definition.content).toContain('max attempts per task: 5')
    expect(definition.content).toContain('Parallel tasks: up to 4')
    expect(definition.content).toContain(`Default task owner for any node a run's \`owners\` map leaves out: \`${currentUserName()}\``)
  })

  it('omits the host section instead of inventing defaults when the service is absent', () => {
    expect(hostSection({ get: () => undefined } as unknown as Context)).toBe('')
  })

  it('ships the skill in the bundle patch, exports, files, and row locales', () => {
    const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
    expect(patch).toContain('id: sop-skill')
    expect(patch).toContain('name: dsh-sop/skill')

    const manifest = readJson(join(root, 'package.json')) as {
      exports: Record<string, unknown>
      files: string[]
      peerDependencies: Record<string, string>
      devDependencies: Record<string, string>
    }
    expect(manifest.exports['./skill']).toEqual({ types: './lib/skill.d.ts', default: './lib/skill.js' })
    expect(manifest.exports['./skill/locale/*.json']).toBe('./locale/skill/*.json')
    expect(manifest.files).toContain('skills')
    expect(manifest.files).toContain('locale/skill/*.json')
    expect(manifest.peerDependencies['@deepseek-ai/dsh-skill']).toBeTypeOf('string')
    expect(manifest.devDependencies['@deepseek-ai/dsh-skill']).toBeTypeOf('string')

    for (const language of ['en', 'zh']) {
      const path = join(root, 'locale/skill', `${language}.json`)
      expect(existsSync(path), `${path} must exist`).toBe(true)
      const meta = (readJson(path) as { meta?: { title?: string; description?: string } }).meta
      expect(meta?.title?.trim()).toBeTruthy()
      expect(meta?.description?.trim()).toBeTruthy()
    }
  })
})
