/**
 * Catalog fixtures for the browser harness: enough templates and runs that the
 * page is taller than the viewport, which is the condition every check needs.
 * @module dsh-pipeline/tests/ui/fixtures
 */

/** One template with a twelve-node chain: the plan the sheet must keep legible. */
const chain = {
  id: 'tpl-long',
  name: 'sw-controller',
  description: 'Twelve nodes in one chain, the plan that used to compress into a strip.',
  currentVersion: 2,
  versions: [{
    version: 2,
    tasks: Array.from({ length: 12 }, (_, index) => ({
      id: `node-${String(index + 1).padStart(2, '0')}`,
      do: `Step ${String(index + 1)} of the plan.`,
      output: `artifact-${String(index + 1)}`,
      dependsOn: index === 0 ? [] : [`node-${String(index).padStart(2, '0')}`],
      owner: index % 2 === 0 ? '设计组' : '评审人',
    })),
  }],
}

/** Two short templates beside it, so the index is a list rather than a row. */
const short = ['article', 'quickstart'].map((name, index) => ({
  id: `tpl-${String(index + 2)}`,
  name,
  description: `${name} keeps the index readable.`,
  currentVersion: 1,
  versions: [{ version: 1, tasks: [{ id: 'research', do: 'Research', dependsOn: [] }] }],
}))

/** Thirty runs: more rows than a phone shows, which is what has to scroll. */
const runs = Array.from({ length: 30 }, (_, index) => ({
  runId: `run-${String(index + 1).padStart(4, '0')}`,
  sessionId: `session-0000-0000-0000-${String(index + 1).padStart(6, '0')}`,
  templateId: 'tpl-long',
  templateName: 'sw-controller',
  templateVersion: 2,
  status: index % 7 === 0 ? 'failed' : index % 5 === 0 ? 'running' : 'succeeded',
  startedAt: Date.now() - index * 60_000,
  ...index % 5 === 0 ? {} : { endedAt: Date.now() - index * 60_000 + 42_000 },
  tasks: [
    { id: 'design', status: 'done', title: 'Design the sheet', dependsOn: [], output: 'a plan' },
    { id: 'build', status: index % 7 === 0 ? 'failed' : 'done', title: 'Build it', dependsOn: ['design'], owner: '张三' },
  ],
}))

/** One run's sheet, with a plan and a node table. */
const runDetail = {
  run: {
    ...runs[1],
    runId: 'run-0002',
    status: 'succeeded',
    tasks: Array.from({ length: 12 }, (_, index) => ({
      id: `node-${String(index + 1).padStart(2, '0')}`,
      status: index < 6 ? 'done' : 'pending',
      title: `Step ${String(index + 1)}`,
      dependsOn: index === 0 ? [] : [`node-${String(index).padStart(2, '0')}`],
      output: index === 0 ? 'the first artifact' : undefined,
    })),
  },
}

/** The template's own sheet payload. */
const templateDetail = {
  template: chain,
  runs: runs.slice(0, 3),
  defaults: { defaultProvider: 'acp', maxTaskAttempts: 4, maxRetryBackoffMs: 30_000 },
}

/**
 * The route table the harness answers.
 * @param path - the request pathname.
 * @returns the payload, or undefined for an unknown route.
 */
export function fixtureFor(path: string): unknown {
  if (path.endsWith('/templates')) return { templates: [chain, ...short] }
  if (path.endsWith('/runs')) return { runs }
  if (path.includes('/templates/')) return templateDetail
  if (path.includes('/runs/')) return runDetail
  return undefined
}
