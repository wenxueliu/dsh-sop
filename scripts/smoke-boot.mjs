#!/usr/bin/env node
/**
 * Boot this checkout through the real DSH loader in a throwaway profile.
 *
 * The unit tests import the source module directly, so they cannot catch a
 * regression in the plugin entry contract: a missing default export, a broken
 * `Config` schema, an unresolved `inject` service, or a `Service.init` throw.
 * This check builds on the installed `dsh` CLI, a temporary `DSH_HOME`, and a
 * minimal profile that links this checkout as `dsh-sop`, then asserts the
 * loader sees working entries and the real host starts without warnings.
 *
 * Run from the repository root with `pnpm smoke` (which builds first). Set
 * `DSH_BIN` when the `dsh` executable is not on `PATH`.
 */
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
const bin = process.env.DSH_BIN ?? 'dsh'
const profile = 'smoke'
const timeoutMs = 30_000
const delay = ms => new Promise(resolveTimer => setTimeout(resolveTimer, ms))
const ansi = /\x1b\[[0-9;?]*[A-Za-z]/g
const token = /([?&]token=)[^&\s]+/g

/** Remove terminal styling and the web token before any output is shown. */
const clean = text => text.replace(ansi, '').replace(token, '$1<redacted>')

/** Keep only the useful tail of a failed command's output. */
const tail = (text, limit = 6_000) => {
  const trimmed = clean(text).trim()
  return trimmed.length <= limit ? trimmed : `…${trimmed.slice(-limit)}`
}

/** Describe the missing executable the same way for every spawn site. */
function spawnFailure(error) {
  if (error.code === 'ENOENT') return new Error(`cannot run "${bin}"; put dsh on PATH or set DSH_BIN (${error.message})`)
  return error
}

/**
 * Run one short DSH command and collect both streams.
 * @param args - arguments passed to the `dsh` executable.
 * @param env - child environment, including the isolated `DSH_HOME`.
 * @returns exit code, signal, stdout, and stderr.
 */
function capture(args, env) {
  const child = spawn(bin, args, { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  return new Promise((resolveRun, rejectRun) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      rejectRun(new Error(`dsh ${args.join(' ')} timed out after ${timeoutMs} ms\n${tail(stderr || stdout)}`))
    }, timeoutMs)
    child.once('error', (error) => {
      clearTimeout(timer)
      rejectRun(spawnFailure(error))
    })
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      resolveRun({ code, signal, stdout, stderr })
    })
  })
}

/** Stop a child that may already have exited, without leaving a stray host. */
async function stopChild(child) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  const exited = new Promise(resolveExit => child.once('exit', resolveExit))
  await Promise.race([exited, delay(3_000)])
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL')
    await Promise.race([exited, delay(2_000)])
  }
}

/**
 * Boot the web host and fail when any entry stays inactive.
 * @param env - child environment, including the isolated `DSH_HOME`.
 * @returns the startup output, with the web token redacted.
 */
async function bootWebHost(env) {
  const child = spawn(bin, ['--profile', profile, '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    cwd: repo,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  let output = ''
  let spawnError
  let exitInfo
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  child.once('error', error => { spawnError = error })
  child.once('exit', (code, signal) => { exitInfo = { code, signal } })
  try {
    const deadline = Date.now() + timeoutMs
    while (!/dsh web: https?:\/\//.test(output)) {
      if (spawnError !== undefined) throw spawnFailure(spawnError)
      if (exitInfo !== undefined) {
        throw new Error(`dsh exited before the web host was ready (exit ${exitInfo.code ?? exitInfo.signal})\n${tail(output)}`)
      }
      if (Date.now() >= deadline) throw new Error(`dsh did not start the web host within ${timeoutMs} ms\n${tail(output)}`)
      await delay(50)
    }
    // Let any trailing startup diagnostic reach the stream before we stop it.
    await delay(400)
    if (exitInfo !== undefined) {
      throw new Error(`dsh exited right after the web host started (exit ${exitInfo.code ?? exitInfo.signal})\n${tail(output)}`)
    }
  } finally {
    await stopChild(child)
  }
  const text = clean(output)
  if (/did not activate|failed to import|pending \(waiting for service/i.test(text)) {
    throw new Error(`the host reported an inactive plugin at startup:\n${tail(text)}`)
  }
  return text
}

/** Check that the loader resolved the service and tool entries to schemas. */
function verifyEntries(schema) {
  const entries = schema?.['x-cordis']?.entries
  if (!Array.isArray(entries)) throw new Error('the schema dump has no x-cordis.entries')
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const expected = {
    sop: 'dsh-sop',
    'sop-tools': 'dsh-sop/tools',
  }
  for (const [id, name] of Object.entries(expected)) {
    const entry = byId.get(id)
    if (entry === undefined) throw new Error(`missing entry "${id}" in the composed profile`)
    if (entry.name !== name) throw new Error(`entry "${id}" resolves to ${String(entry.name)}; expected ${name}`)
    if (entry.status !== 'schema') throw new Error(`entry "${id}" (${entry.name}) has status ${String(entry.status)}; expected schema`)
  }
  const skill = byId.get('sop-skill')
  if (skill === undefined) throw new Error('missing entry "sop-skill" in the composed profile')
  if (skill.name !== 'dsh-sop/skill') throw new Error(`entry "sop-skill" resolves to ${String(skill.name)}; expected dsh-sop/skill`)
  if (skill.status === 'error' || skill.status === 'unsupported') {
    throw new Error(`entry "sop-skill" (${skill.name}) has status ${String(skill.status)}`)
  }
}

/** Write a minimal web profile that links this checkout as the only plugin. */
async function createProfile(home) {
  const profileDir = join(home, 'profiles', profile)
  await mkdir(join(profileDir, 'node_modules'), { recursive: true })
  await writeFile(join(profileDir, 'package.json'), `${JSON.stringify({
    name: 'dsh-profile-smoke',
    private: true,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-sop'] } },
    dependencies: { 'dsh-sop': `link:${repo}` },
  }, null, 2)}\n`)
  await writeFile(join(profileDir, 'cordis.yml'), '[]\n')
  await writeFile(join(profileDir, 'cordis.patch.yml'), '[]\n')
  await symlink(repo, join(profileDir, 'node_modules', 'dsh-sop'), process.platform === 'win32' ? 'junction' : 'dir')
  return profileDir
}

async function main() {
  const mainEntry = manifest.main ?? 'lib/index.js'
  try {
    await access(join(repo, mainEntry))
  } catch {
    throw new Error(`missing built entry ${mainEntry}; run "pnpm build" before the smoke check`)
  }
  const home = await mkdtemp(join(tmpdir(), 'dsh-sop-smoke-'))
  try {
    await createProfile(home)
    const env = { ...process.env, DSH_HOME: home, CI: '1' }
    const schemaRun = await capture(['--profile', profile, '--dump-config-schema'], env)
    let schema
    try {
      schema = JSON.parse(schemaRun.stdout)
    } catch {
      throw new Error(
        `dsh --dump-config-schema returned no JSON (exit ${schemaRun.code ?? schemaRun.signal})\n${tail(schemaRun.stderr || schemaRun.stdout)}`,
      )
    }
    verifyEntries(schema)
    await bootWebHost(env)
    console.log('dsh-sop smoke: OK')
    console.log('  sop (dsh-sop) and sop-tools (dsh-sop/tools) resolve as schema entries')
    console.log('  a real DSH boot started the web host without an inactive-plugin warning')
  } finally {
    try {
      await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    } catch (error) {
      console.error(`dsh-sop smoke: could not clean ${home}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`dsh-sop smoke: FAILED\n${message}`)
  process.exitCode = 1
})
