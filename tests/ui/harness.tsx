/**
 * Browser harness for the Pipelines page.
 *
 * It mounts the real page component inside a frame that reproduces the Host's
 * own: a fixed-height box that clips its overflow. The page therefore has to
 * scroll itself, which is the contract `scripts/ui-check.mjs` measures.
 * @module dsh-pipeline/tests/ui/harness
 */

import { createRoot } from 'react-dom/client'
import { en } from '../../src/client/locales.ts'
import type { PipelineKey } from '../../src/client/locales.ts'
import { WorkflowsPage } from '../../src/client/WorkflowsPage.tsx'
import styles from '../../src/client/styles.css'

const sheet = document.createElement('style')
sheet.dataset.plugin = 'dsh-pipeline'
sheet.textContent = styles
document.head.append(sheet)

const t = (key: PipelineKey): string => en[key]

const mount = document.getElementById('app')
if (mount === null) throw new Error('harness: #app is missing')
createRoot(mount).render(<WorkflowsPage t={t} openSession={() => undefined} />)
