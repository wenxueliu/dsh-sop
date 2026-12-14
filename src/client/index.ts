/**
 * Browser half of dsh-sop: registers the `sop` right-sidebar page type,
 * its panel body, the Session-header entry that opens it, and the host-wide
 * SOPs page with its sidebar entry. Session run state comes from the
 * `sop` Session projection; the page reads the host catalog over HTTP.
 * @module dsh-sop/client
 */

import type {
  ClientContext,
  ObservableSnapshotLike,
  SessionListLike,
  SessionTarget,
  WorkspaceSnapshotLike,
} from './contract.ts'
import { subagentChatAddress } from './contract.ts'
import { en, NS, zh } from './locales.ts'
import { SopButton } from './SopButton.tsx'
import { SopPanel } from './SopPanel.tsx'
import { PreviewPanel } from './PreviewPanel.tsx'
import { ReviewAction } from './ReviewAction.tsx'
import styles from './styles.css'
import { SopsIcon } from './SopsIcon.tsx'
import { SopsPage } from './SopsPage.tsx'

/** Services whose registries and seats this bundle contributes to. */
export const inject = ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight']

/** Page kind: what `openTab` names and what the tab chips show. */
const KIND = 'sop'
/** This implementation's identity; also the key of the panel body registration. */
const ID = 'dsh-sop'
/** Position of the panel's guide entry among every provider's entries. */
const GUIDE_ORDER = 50
/** Global panel id: the sidebar entry and the `main` seat share this key. */
const SOPS_PANEL = 'sops'
/** Sidebar order for the SOPs entry, beside the host's own global panels. */
const SOPS_ORDER = 20
/** Page kind of the pending-confirmation graph: opened from the review card. */
const PREVIEW_KIND = 'sopPreview'
/** Identity of the preview page type; also its body and title registration key. */
const PREVIEW_ID = 'dsh-sop/preview'

/**
 * Register the panel, its tab type, the header entry, and the SOPs page.
 * @param ctx - browser context carrying slots, locale, and the right sidebar.
 */
export function apply(ctx: ClientContext): void {
  // The module loader ignores `meta().stylesheets`, so the sheet this bundle
  // carries is injected here and removed when the plugin unloads.
  ctx.effect(() => {
    const tag = document.createElement('style')
    tag.dataset.plugin = NS
    tag.textContent = styles
    document.head.appendChild(tag)
    return () => { tag.remove() }
  }, 'dsh-sop: stylesheet')
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-sop: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: ID,
    kind: KIND,
    title: () => t('panel.title'),
    guide: [{
      id: KIND,
      order: GUIDE_ORDER,
      title: () => t('panel.title'),
      description: () => t('panel.guide'),
    }],
  }), 'dsh-sop: tab type')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: ID,
    locale: NS,
    inject: () => ({
      // The panel is a tab of one Session's right sidebar, so opening a
      // `subagentchat` resource here lands beside the graph the user is reading
      // instead of replacing it. The child's own address is preferred over an
      // assumed parent: a task of a multi-task run hangs off the container, not
      // off the Session whose panel is open.
      openAside: (childSessionId: string, parentSessionId: string) => {
        const address = ctx.get('sessions')?.subagentAddress?.(childSessionId)
          ?? { parentSessionId, childSessionId, mode: 'unknown' as const }
        try {
          ctx.sidebarRight.openResource(subagentChatAddress(address), { kind: 'subagentchat', preferNewPane: true })
        } catch {
          // No Session surface is mounted (the column shows a global panel), or
          // nothing claims the address: fall back to the main column rather than
          // making the click a no-op.
          ctx.get('uiWorkspace')?.openSession?.(address)
        }
      },
    }),
  }, SopPanel)), 'dsh-sop: panel body')
  ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities',
    id: ID,
    // Left of the overflow menu (order 0), right of the leading utilities (order -10).
    order: -4,
    locale: NS,
    inject: () => ({
      openPanel: () => { ctx.sidebarRight.openTab(KIND) },
      openCatalog: () => { ctx.get('layout')?.selectPanel?.(SOPS_PANEL) },
    }),
  }, SopButton)), 'dsh-sop: header entry')

  // Pending-confirmation graph: a page type rather than a resource, because the
  // draft it draws is staged per Session and named by no address.
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: PREVIEW_ID,
    kind: PREVIEW_KIND,
    priority: 'extension',
    title: () => t('preview.title'),
  }), 'dsh-sop: preview tab type')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: PREVIEW_ID,
    locale: NS,
  }, PreviewPanel)), 'dsh-sop: preview body')
  // The review card's extra action: opens the graph of the draft being approved.
  ctx.effect(() => ctx.slots.inject('conversation.plan-review.actions', () => ctx.slots.register({
    name: 'conversation.plan-review.actions',
    id: PREVIEW_ID,
    order: 20,
    locale: NS,
    inject: () => ({
      // A page open takes no parameters, so the body reads which Session's draft
      // to draw from its own Session scope.
      openPreview: () => { ctx.sidebarRight.openTab(PREVIEW_KIND) },
    }),
  }, ReviewAction)), 'dsh-sop: preview action')

  // SOPs page: a first-class sidebar panel, not a Session surface.
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: SOPS_PANEL,
    locale: NS,
    inject: () => ({
      // Resolved per click, so a profile without the workspace UI still renders
      // the page and simply cannot navigate. The bare id is the right target: the
      // workspace UI resolves it against the client catalog, which supplies the
      // child's parent and mode, and falls back to a read-only address when the
      // child is only known from its list summary.
      openSession: (target: SessionTarget) => {
        ctx.get('uiWorkspace')?.openSession?.(target)
      },
      // The Session and Workspace models publish their projections as
      // getSnapshot/subscribe; the Sessions tab subscribes to them directly so
      // grouping by directory survives a composition without those slot scopes.
      sessionList: () => ctx.get('sessions')?.list as ObservableSnapshotLike<SessionListLike> | undefined,
      workspaceList: () => ctx.get('workspaces')?.list as ObservableSnapshotLike<WorkspaceSnapshotLike> | undefined,
    }),
  }, SopsPage)), 'dsh-sop: sops page')
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: SOPS_PANEL,
    order: SOPS_ORDER,
    locale: NS,
    label: () => t('sops.title'),
  }, SopsIcon)), 'dsh-sop: sops entry')
}
