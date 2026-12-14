/**
 * Browser harness for the SOPs page.
 *
 * It mounts the real page component inside a frame that reproduces the Host's
 * own: a fixed-height box that clips its overflow. The page therefore has to
 * scroll itself, which is the contract `scripts/ui-check.mjs` measures.
 * @module dsh-sop/tests/ui/harness
 */

import { createRoot } from 'react-dom/client'
import { en } from '../../src/client/locales.ts'
import type { SopKey } from '../../src/client/locales.ts'
import { SopsPage } from '../../src/client/SopsPage.tsx'
import styles from '../../src/client/styles.css'

const sheet = document.createElement('style')
sheet.dataset.plugin = 'dsh-sop'
sheet.textContent = styles
document.head.append(sheet)

const t = (key: SopKey): string => en[key]

const mount = document.getElementById('app')
if (mount === null) throw new Error('harness: #app is missing')
createRoot(mount).render(<SopsPage t={t} openSession={() => undefined} />)
