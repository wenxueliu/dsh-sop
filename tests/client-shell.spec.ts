/**
 * The client shell's layout contract, without a browser.
 *
 * The page lives inside a Host frame that clips its overflow, so the page has to
 * own its scroll; a phone has to restack its tables; and a coarse pointer has to
 * get a target it can hit. `scripts/ui-check.mjs` proves those in a real browser —
 * this spec keeps the rules themselves from being deleted in a refactor, which is
 * how the scroll regression got in the first place.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const sheet = readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8')

/** Every declaration block for one selector, in source order. */
function blocks(selector: string): string {
  const needle = `\n${selector} {`
  const found: string[] = []
  let at = 0
  while ((at = sheet.indexOf(needle, at)) !== -1) {
    const open = sheet.indexOf('{', at)
    const close = sheet.indexOf('}', open)
    found.push(sheet.slice(open + 1, close))
    at = close
  }
  if (found.length === 0) throw new Error(`styles.css has no rule for ${selector}`)
  return found.join('\n')
}

describe('the page owns its scroll', () => {
  it('fills the host frame instead of overflowing it', () => {
    const page = blocks('.dsh-pipeline-pageWrap')
    expect(page).toMatch(/height:\s*100%/)
    expect(page).toMatch(/min-height:\s*0/)
    expect(page).toMatch(/overflow-y:\s*auto/)
    // A wheel or a swipe at the end must not chain into the shell behind it.
    expect(page).toMatch(/overscroll-behavior:\s*contain/)
  })
})

describe('a phone gets a restacked table', () => {
  it('hides the head and gives every cell its column name', () => {
    expect(sheet).toContain('@media (max-width: 40rem)')
    expect(sheet).toMatch(/\.dsh-pipeline-table:not\(\.dsh-pipeline-index\) thead\s*\{\s*display:\s*none/)
    expect(sheet).toMatch(/content:\s*attr\(data-label\)/)
    expect(sheet).toMatch(/grid-column:\s*2/)
  })

  it('keeps the index a table, because it fits', () => {
    expect(sheet).toMatch(/:not\(\.dsh-pipeline-index\)/)
  })
})

describe('a coarse pointer gets a target it can hit', () => {
  it('grows controls to 40px on a 48px target', () => {
    expect(sheet).toContain('@media (pointer: coarse)')
    const coarse = sheet.slice(sheet.indexOf('@media (pointer: coarse)'))
    expect(coarse).toMatch(/height:\s*40px/)
    expect(coarse).toMatch(/inset:\s*-4px/)
    expect(coarse).toMatch(/font-size:\s*16px/)
  })
})
