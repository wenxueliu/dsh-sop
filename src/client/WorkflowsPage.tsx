/**
 * Global Pipelines page: the host-wide catalog, as three tabs.
 *
 * Templates are versioned task graphs; instances are the runs started from them;
 * sessions are the child Sessions those runs produced, grouped by Workspace so
 * a run's conversations stay reachable even though the workspace sidebar hides
 * subagent Sessions. All three are read-only here — creating, starting, and
 * aborting stay on the agent tools — so the page is a browser over the Host
 * catalog, not a control surface. The sheet head carries the page's name, its
 * one line and the tab strip; each tab then draws its own sheet below it.
 * @module dsh-pipeline/client/WorkflowsPage
 */

import { useState } from 'react'
import type { WorkflowsPageProps } from './contract.ts'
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
export function WorkflowsPage({ t, openSession, sessionList, workspaceList }: WorkflowsPageProps) {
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
    <div className="dsh-pipeline-pageWrap">
      <header className="dsh-pipeline-pageHead dsh-pipeline-pageHead--page">
        <div className="dsh-pipeline-pageHeadMain">
          <h1 className="dsh-pipeline-pageTitle">{t('workflows.title')}</h1>
          <p className="dsh-pipeline-pageSubtitle">{t('workflows.subtitle')}</p>
        </div>
        <nav className="dsh-pipeline-tabs" aria-label={t('workflows.title')} role="tablist">
          <button
            type="button"
            className="dsh-pipeline-tab"
            role="tab"
            aria-selected={tab === 'templates'}
            onClick={() => {
              setTab('templates')
              setPinnedTemplate(undefined)
            }}
          >
            {t('workflows.tabTemplates')}
          </button>
          <button
            type="button"
            className="dsh-pipeline-tab"
            role="tab"
            aria-selected={tab === 'runs'}
            onClick={() => {
              setTab('runs')
              setPinnedRun(undefined)
            }}
          >
            {t('workflows.tabRuns')}
          </button>
          <button
            type="button"
            className="dsh-pipeline-tab"
            role="tab"
            aria-selected={tab === 'sessions'}
            onClick={() => { setTab('sessions') }}
          >
            {t('workflows.tabSessions')}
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
