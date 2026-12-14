/**
 * Session-header entry: shows the newest run's step count, opens the panel, and
 * offers a jump to the host-wide catalog.
 *
 * Renders nothing for a Session that never started a SOP, so the header
 * stays quiet where the plugin is unused.
 * @module dsh-sop/client/SopButton
 */

import { IconChecklistOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Translate } from './contract.ts'
import { fill } from './locales.ts'
import { readSopView } from './wire.ts'

/** Props of the header entry. */
export interface SopButtonProps {
  /** Host-computed projection values addressed by key. */
  useProjection: (key: 'sop') => unknown
  t: Translate
  /** Open the right-sidebar panel. */
  openPanel: () => void
  /** Select the global SOPs page, when the layout service is available. */
  openCatalog?: (() => void) | undefined
}

/**
 * The header button.
 * @param props - Session projection seat, translator, and the panel opener.
 * @returns the entry, or `null` when the Session has no runs.
 */
export function SopButton({ useProjection, t, openPanel, openCatalog }: SopButtonProps) {
  const view = readSopView(useProjection('sop'))
  const latest = view?.runs[view.runs.length - 1]
  if (latest === undefined) return null
  const done = latest.tasks.filter(task => task.status === 'done').length
  const progress = fill(t('run.progress'), { done, total: latest.tasks.length })
  return (
    <span className="dsh-sop-buttonGroup">
      <button
        type="button"
        className="dsh-sop-button"
        data-active={latest.status === 'running' ? 'true' : 'false'}
        aria-label={t('button.open')}
        title={fill(t('run.label'), { template: latest.templateId, status: t(`run.status.${latest.status}`) })}
        onClick={openPanel}
      >
        <IconChecklistOutlineRegular size={16} aria-hidden />
        <span>{progress}</span>
      </button>
      {openCatalog === undefined
        ? null
        : (
          <button
            type="button"
            className="dsh-sop-button dsh-sop-buttonMore"
            aria-label={t('panel.seeAll')}
            title={t('panel.seeAll')}
            onClick={openCatalog}
          >
            ↗
          </button>
        )}
    </span>
  )
}
