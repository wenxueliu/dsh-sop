/**
 * Stand-in for the Host's icon package inside the browser harness.
 *
 * The real package imports its own CSS modules and peer packages, which only
 * exist inside the Host; the page uses it for icons alone, so a glyph keeps the
 * harness buildable without dragging the Host in.
 */

const icon = (glyph: string) => () => <span aria-hidden>{glyph}</span>

export const IconChevronDownOutlineRegular = icon('▾')
export const IconChevronUpOutlineRegular = icon('▴')
export const IconDownloadOutlineRegular = icon('⤓')
export const IconFullscreenOutlineRegular = icon('⛶')
export const IconRefreshOutlineRegular = icon('↻')
export const IconSearchOutlineRegular = icon('⌕')
export const IconChecklistOutlineRegular = icon('☑')
export const IconCompareSplitOutlineRegular = icon('⧉')
