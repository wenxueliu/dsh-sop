#!/usr/bin/env node
/**
 * UI check for the Pipelines page, in a real browser.
 *
 * It builds `tests/ui/harness.tsx`, mounts the page inside a frame that copies
 * the Host's own (fixed height, `overflow: clip`), and measures the contracts a
 * unit test cannot: the page scrolls inside that frame, a phone restacks its
 * tables instead of scrolling them sideways, and touch targets grow on a coarse
 * pointer.
 *
 * It needs `puppeteer-core` and a local Chrome. Without either, it says so and
 * exits 0 — the CI environment decides whether that is acceptable, and this
 * script never pretends to have run.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(join(root, 'package.json'))

const CHROMES = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean)

/** Load puppeteer-core from this package, the global root, or an explicit path. */
async function loadPuppeteer() {
  // `undefined` means "this package"; the env entries are extra roots to try.
  const roots = [undefined]
  for (const extra of [process.env.PIPELINE_PUPPETEER, process.env.HALLMARK_PUPPETEER]) {
    if (typeof extra === 'string' && extra !== '') roots.push(extra)
  }
  for (const root of roots) {
    for (const id of ['puppeteer-core', 'puppeteer']) {
      try {
        const resolved = root === undefined ? require.resolve(id) : require.resolve(id, { paths: [root] })
        return (await import(pathToFileURL(resolved).href)).default
      } catch { /* try the next root or package */ }
    }
  }
  return null
}

const failures = []
const check = (name, ok, detail) => {
  if (ok) {
    console.log(`  PASS  ${name}`)
    return
  }
  failures.push(name)
  console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

const puppeteer = await loadPuppeteer()
if (puppeteer === null) {
  console.log('ui-check: puppeteer-core is not installed; skipping the browser check')
  process.exit(0)
}
const chrome = CHROMES.find(path => {
  try { return require('node:fs').existsSync(path) } catch { return false }
})
if (chrome === undefined) {
  console.log('ui-check: no Chrome found (set CHROME_PATH); skipping the browser check')
  process.exit(0)
}

// Build the harness: React bundled, the icon package stubbed, CSS inlined as text.
const { build } = await import('esbuild')
const work = mkdtempSync(join(tmpdir(), 'dsh-pipeline-ui-'))
const bundle = await build({
  entryPoints: [join(root, 'tests/ui/harness.tsx')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  loader: { '.css': 'text' },
  alias: {
    '@deepseek-ai/dsh-client-ui-primitives': join(root, 'tests/ui/primitives-stub.tsx'),
  },
  write: false,
  logLevel: 'warning',
})
writeFileSync(join(work, 'harness.js'), bundle.outputFiles[0].text)

// The frame and the Host's tokens, so the sheet resolves its palette as it does
// inside the shell. The frame is the whole point: it clips, exactly like the Host.
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root, body {
    --dsw-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    --dsw-alias-bg-base: #ffffff; --dsw-alias-bg-layer-2: #f5f5f4; --dsw-alias-bg-layer-3: #efefee;
    --dsw-alias-label-primary: #0f1115; --dsw-alias-label-secondary: #61666b;
    --dsw-alias-label-tertiary: #81858c; --dsw-alias-label-quaternary: #9aa0a6;
    --dsw-alias-border-l1: #0000000a; --dsw-alias-border-l2: #0000001a;
    --dsw-alias-state-success-primary: #22c55e; --dsw-alias-state-error-primary: #ec1313;
    --dsw-alias-state-warn-primary: #f59e0b; --dsw-alias-state-business-primary: #4176e6;
    --dsw-alias-scrollbar-bg-l2: #d4d4d8; --dsw-alias-scrollbar-hover-l2: #a1a1aa;
  }
  html, body { margin: 0; height: 100%; }
  body { font-family: var(--dsw-font-family); background: #f7f7f6; }
  /* The Host's frame: a fixed height that clips whatever overflows it. */
  #frame { height: 100dvh; overflow: clip; display: grid; grid-template-rows: 1fr; }
  #app { min-height: 0; display: grid; grid-template-rows: 1fr; }
</style>
</head>
<body>
<div id="frame"><div id="app"></div></div>
<script src="./fixtures.js"></script>
<script>
  // Answer the catalog routes without a server, so the page's real client runs.
  window.fetch = async (input) => {
    const url = String(input);
    const payload = window.fixtures.fixtureFor(new URL(url, document.baseURI).pathname);
    if (payload === undefined) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  };
</script>
<script src="./harness.js"></script>
</body>
</html>`
// The fixtures are TypeScript in the repo; bundle them as the page's backend.
const fixtureBundle = await build({
  entryPoints: [join(root, 'tests/ui/fixtures.ts')],
  bundle: true,
  format: 'iife',
  globalName: 'fixtures',
  platform: 'browser',
  target: 'es2022',
  write: false,
  logLevel: 'warning',
})
writeFileSync(join(work, 'fixtures.js'), fixtureBundle.outputFiles[0].text)
writeFileSync(join(work, 'index.html'), html)

const browser = await puppeteer.launch({ executablePath: chrome, headless: 'new' })
const wait = (ms) => new Promise(r => setTimeout(r, ms))

/** Open the page at one viewport and wait for its first catalog read. */
async function open(width, height, touch) {
  const page = await browser.newPage()
  await page.setViewport({ width, height, isMobile: touch, hasTouch: touch })
  if (touch) {
    const session = await page.createCDPSession()
    await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'pointer', value: 'coarse' }] })
  }
  page.on('pageerror', error => failures.push(`page error: ${error.message}`))
  await page.goto(pathToFileURL(join(work, 'index.html')).href, { waitUntil: 'load', timeout: 30_000 })
  await page.waitForSelector('.dsh-pipeline-pageWrap', { timeout: 15_000 })
  await wait(400)
  return page
}

/** Click one tab of the page by its label. */
async function openTab(page, label) {
  await page.evaluate((label) => {
    const tab = [...document.querySelectorAll('.dsh-pipeline-tab')].find(el => (el.textContent ?? '').trim() === label)
    if (tab instanceof HTMLElement) tab.click()
  }, label)
  await wait(500)
}

console.log('ui-check: 390x844, coarse pointer')
{
  const page = await open(390, 844, true)
  // The instances tab carries thirty rows: long enough that the page has to scroll.
  await openTab(page, 'Instances')
  const frame = await page.evaluate(() => {
    const wrap = document.querySelector('.dsh-pipeline-pageWrap')
    const style = getComputedStyle(wrap)
    return { scrollHeight: wrap.scrollHeight, clientHeight: wrap.clientHeight, overflowY: style.overflowY }
  })
  check('the page is taller than the frame', frame.scrollHeight > frame.clientHeight, JSON.stringify(frame))
  check('the page is the scroll container', frame.overflowY === 'auto', frame.overflowY)
  const scrolled = await page.evaluate(() => {
    const wrap = document.querySelector('.dsh-pipeline-pageWrap')
    wrap.scrollTop = 400
    return wrap.scrollTop
  })
  check('the page scrolls', scrolled > 0, String(scrolled))

  // A real touch drag, which is how the failure was reported.
  const session = await page.createCDPSession()
  await page.evaluate(() => { document.querySelector('.dsh-pipeline-pageWrap').scrollTop = 0 })
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 600 }] })
  for (let step = 1; step <= 6; step += 1) {
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: 600 - step * 45 }] })
    await wait(40)
  }
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await wait(400)
  const dragged = await page.evaluate(() => document.querySelector('.dsh-pipeline-pageWrap').scrollTop)
  check('a swipe scrolls the page', dragged > 0, String(dragged))

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  check('no horizontal page overflow', overflow <= 0, String(overflow))

  const control = await page.evaluate(() => {
    const button = document.querySelector('.dsh-pipeline-refresh')
    const hit = getComputedStyle(button, '::after')
    return { height: Math.round(button.getBoundingClientRect().height), inset: hit.inset }
  })
  check('touch controls are 40px tall', control.height >= 40, String(control.height))
  check('touch targets reach 48px', control.inset === '-4px', control.inset)

  const stack = await page.evaluate(() => {
    const head = document.querySelector('.dsh-pipeline-table:not(.dsh-pipeline-index) thead')
    const rows = [...document.querySelectorAll('.dsh-pipeline-table:not(.dsh-pipeline-index) tbody tr')]
    const cells = [...document.querySelectorAll('.dsh-pipeline-table:not(.dsh-pipeline-index) tbody td')]
    return {
      headHidden: head === null ? true : getComputedStyle(head).display === 'none',
      cells: cells.length,
      labelled: cells.filter(cell => (cell.getAttribute('data-label') ?? '') !== '').length,
      firstRowWidth: rows[0]?.getBoundingClientRect().width ?? 0,
      tableWidth: document.querySelector('.dsh-pipeline-table:not(.dsh-pipeline-index)')?.getBoundingClientRect().width ?? 0,
    }
  })
  check('the phone hides the table head', stack.headHidden)
  check('every stacked cell carries its label', stack.cells > 0 && stack.labelled === stack.cells, `${stack.labelled}/${stack.cells}`)
  check('a stacked row fits the page', Math.round(stack.firstRowWidth) <= Math.round(stack.tableWidth), `${stack.firstRowWidth} > ${stack.tableWidth}`)
  const deep = await page.evaluate(() => {
    const wrap = document.querySelector('.dsh-pipeline-pageWrap')
    wrap.scrollTop = wrap.scrollHeight
    return wrap.scrollTop
  })
  check('the instances table scrolls to its last row', deep > 400, String(deep))
  await page.close()
}

console.log('ui-check: 1440x900, fine pointer')
{
  const page = await open(1440, 900, false)
  await openTab(page, 'Instances')
  const scrolled = await page.evaluate(() => {
    const wrap = document.querySelector('.dsh-pipeline-pageWrap')
    wrap.scrollTop = 600
    return { top: wrap.scrollTop, overflowY: getComputedStyle(wrap).overflowY }
  })
  check('the desktop page scrolls inside the frame', scrolled.top > 0, JSON.stringify(scrolled))
  const table = await page.evaluate(() => {
    const head = document.querySelector('.dsh-pipeline-table thead')
    const control = document.querySelector('.dsh-pipeline-refresh')
    return { head: head === null ? 'none' : getComputedStyle(head).display, height: Math.round(control.getBoundingClientRect().height) }
  })
  check('the desktop keeps a real table head', table.head !== 'none', table.head)
  check('the desktop keeps its compact controls', table.height < 40, String(table.height))
  await page.close()
}

await browser.close()
if (failures.length > 0) {
  console.error(`\nui-check: ${failures.length} failed`)
  process.exit(1)
}
console.log('\nui-check: all checks passed')
