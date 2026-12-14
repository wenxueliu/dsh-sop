/**
 * Global SOPs page: the host-wide catalog, as three tabs.
 *
 * Templates are versioned task graphs; instances are the runs started from them;
 * sessions are the child Sessions those runs produced, grouped by Workspace so
 * a run's conversations stay reachable even though the workspace sidebar hides
 * subagent Sessions. All three are read-only here — creating, starting, and
 * aborting stay on the agent tools — so the page is a browser over the Host
 * catalog, not a control surface. The sheet head carries the page's name, its
 * one line and the tab strip; each tab then draws its own sheet below it.
 * @module dsh-sop/client/SopsPage
 */

import { useState } from 'react'
import type { SopsPageProps } from './contract.ts'
import { RunsView } from './RunsView.tsx'
import { SessionsView } from './SessionsView.tsx'
import { TemplatesView } from './TemplatesView.tsx'

/** Tabs of the page. */
type PageTab = 'templates' | 'runs' | 'sessions'

/**
 * The page body.
 * @param props - translator and the Session opener.
 * @returns the tab strip and the active view.
 */
export function SopsPage({ t, openSession, sessionList, workspaceList }: SopsPageProps) {
  const [tab, setTab] = useState<PageTab>('templates')
  const [pinnedRun, setPinnedRun] = useState<string | undefined>(undefined)
  const [pinnedTemplate, setPinnedTemplate] = useState<string | undefined>(undefined)
  const locale = typeof navigator === 'undefined' ? undefined : navigator.language

  const openRun = (runId: string) => {
    setPinnedRun(runId)
    setTab('runs')
  }

  // A run names the template it came from; following that link has to land on the
  // template's own detail view, not merely on the list.
  const openTemplate = (templateId: string) => {
    setPinnedTemplate(templateId)
    setTab('templates')
  }

  return (
    <div className="dsh-sop-pageWrap">
      <header className="dsh-sop-pageHead dsh-sop-pageHead--page">
        <div className="dsh-sop-pageHeadMain">
          <h1 className="dsh-sop-pageTitle">{t('sops.title')}</h1>
          <p className="dsh-sop-pageSubtitle">{t('sops.subtitle')}</p>
        </div>
        <nav className="dsh-sop-tabs" aria-label={t('sops.title')} role="tablist">
          <button
            type="button"
            className="dsh-sop-tab"
            role="tab"
            aria-selected={tab === 'templates'}
            onClick={() => {
              setTab('templates')
              setPinnedTemplate(undefined)
            }}
          >
            {t('sops.tabTemplates')}
          </button>
          <button
            type="button"
            className="dsh-sop-tab"
            role="tab"
            aria-selected={tab === 'runs'}
            onClick={() => {
              setTab('runs')
              setPinnedRun(undefined)
            }}
          >
            {t('sops.tabRuns')}
          </button>
          <button
            type="button"
            className="dsh-sop-tab"
            role="tab"
            aria-selected={tab === 'sessions'}
            onClick={() => { setTab('sessions') }}
          >
            {t('sops.tabSessions')}
          </button>
        </nav>
      </header>
      {tab === 'templates'
        ? (
          <TemplatesView
            t={t}
            locale={locale}
            openRun={openRun}
            openSession={openSession}
            initialTemplateId={pinnedTemplate}
          />
        )
        : tab === 'runs'
          ? (
            <RunsView
              t={t}
              locale={locale}
              openSession={openSession}
              openRun={openRun}
              openTemplate={openTemplate}
              initialRunId={pinnedRun}
            />
          )
          : (
            <SessionsView
              t={t}
              locale={locale}
              openSession={openSession}
              sessionList={sessionList}
              workspaceList={workspaceList}
            />
          )}
    </div>
  )
}
