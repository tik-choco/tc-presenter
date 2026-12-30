import { useLlmConfig, useRoomProviders } from '@tik-choco/mistai/preact'
import { useAiSettings } from './lib/aiSettings'
import { needsGenerationModel } from './lib/llmConfig'
import { rooms } from './lib/aiNetwork'
import { useEffect, useState } from 'preact/hooks'
import { lazy, Suspense } from 'preact/compat'
import { Moon, Sun } from 'lucide-preact'
import { useTheme } from './hooks/useTheme'
import { getLocale, subscribeLocale, t } from './i18n'
import GenerateQueueToast from './components/GenerateQueueToast'
import { Onboarding } from './components/Onboarding'
import { createBlankDeck } from './lib/blankDeck'
import { deckFailure, loadDeck, loadDeckToResume, rememberActiveDeck, saveDeck, subscribeDecks } from './lib/kv'
import { markOnboardingDone, shouldShowOnboarding, subscribeOnboardingRequests } from './lib/onboarding'
import type {
  Deck,
  SourceMaterial,
  SourcesTabProps,
  EditorTabProps,
  PresentTabProps,
  SettingsTabProps,
} from './types'
import type { ComponentType } from 'preact/compat'

type TabId = 'sources' | 'editor' | 'present' | 'chat' | 'settings'

const TABS: TabId[] = ['sources', 'editor', 'present', 'chat', 'settings']

function isTabId(value: unknown): value is TabId {
  return typeof value === 'string' && (TABS as string[]).includes(value)
}

// Contract (see types.ts's "App shell / tab contracts" section): each
// features/<name>/index.tsx exports a default Preact component accepting
// the matching *TabProps type. This file only owns the tab shell, lazy
// loading, and the top-level sources/deck state that features read/write
// through those props — Wave2 owners (A: generate, B: present, C: sources/
// editor/settings) implement the actual feature bodies. Until then each
// features/<name>/index.tsx here is a typed placeholder so `tsc --noEmit`
// stays green; replace the file's contents in place, keep the default
// export's prop type identical (or update types.ts first and tell the
// other workers).
const SourcesTab = lazy(() => import('./features/sources')) as ComponentType<SourcesTabProps>
const EditorTab = lazy(() => import('./features/editor')) as ComponentType<EditorTabProps>
const PresentTab = lazy(() => import('./features/present')) as ComponentType<PresentTabProps>
const AgentApproval = lazy(() => import('./components/AgentApproval'))
const ChatTab = lazy(() => import('./features/chat'))
const SamplePresentation = lazy(() => import('./features/present/SamplePresentation'))
const SettingsTab = lazy(() => import('./features/settings')) as ComponentType<SettingsTabProps>

// A MistVault device link asks for confirmation in the settings panel, which
// also removes the code from the address bar.
const openedByVaultLink = window.location.hash.includes('tc-vault=')

export function App() {
  const { theme, toggleTheme } = useTheme()
  const [, setUiLocale] = useState(getLocale)
  useEffect(() => subscribeLocale(setUiLocale), [])
  const [tab, setTab] = useState<TabId>(() => (openedByVaultLink ? 'settings' : 'sources'))
  const { config } = useLlmConfig()
  const aiSettings = useAiSettings()
  useRoomProviders({ config, roomProvide: aiSettings.roomProvide, consumers: rooms, taskRefs: Object.values(aiSettings.tasks).map(task => task.ref), settingsOpen: tab === 'settings' })
  const [sources, setSources] = useState<SourceMaterial[]>([])
  const [creating, setCreating] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [deck, setDeck] = useState<Deck | null>(null)
  const [saveFailure, setSaveFailure] = useState('')
  // MistVault, AI agents and other tabs change decks too.
  useEffect(() => subscribeDecks(() => {
    setSaveFailure(deckFailure())
    setDeck((current) => current && loadDeck(current.id))
  }), [])
  // Bumped whenever a navigate event asks Present to auto-start (see below);
  // PresentTab uses this as a one-shot token so only that explicit request
  // starts playback immediately, not every visit to the tab.
  const [presentAutoStartToken, setPresentAutoStartToken] = useState(0)
  // Same one-shot idea for the queue toast's Open: an already-mounted
  // EditorTab has to be told to leave its library view.
  const [editorOpenToken, setEditorOpenToken] = useState(0)

  // First-run wizard: shown once on a fresh install, and re-openable from the
  // settings screen. Closing it (any path) marks onboarding done.
  const [playingSample, setPlayingSample] = useState(false)
  const [showOnboarding, setShowOnboarding] = useState(() => !openedByVaultLink && shouldShowOnboarding())
  useEffect(() => subscribeOnboardingRequests(() => setShowOnboarding(true)), [])

  function closeOnboarding() {
    markOnboardingDone()
    setShowOnboarding(false)
  }

  // Decoupled cross-tab navigation hook: features (e.g. editor's "Present"
  // button) dispatch this instead of taking a prop-based callback, since
  // *TabProps contracts don't expose one. See features/editor/index.tsx's
  // handlePresent for the dispatch side.
  useEffect(() => {
    function handleNavigate(event: Event) {
      const detail = (event as CustomEvent<{ tab?: string; autoStart?: boolean; selectSourceIds?: unknown }>).detail
      if (detail && isTabId(detail.tab)) {
        setTab(detail.tab)
        // The sample covers the tabs.
        setPlayingSample(false)
        if (detail.autoStart) setPresentAutoStartToken((n) => n + 1)
        // Sources' "Continue to Editor" hands over the just-saved source:
        // pre-select it and open the new-deck form so it's ready to generate.
        if (detail.tab === 'editor' && Array.isArray(detail.selectSourceIds)) {
          const ids = detail.selectSourceIds.filter((id): id is string => typeof id === 'string')
          if (ids.length > 0) {
            setSelectedIds(new Set(ids))
            setCreating(true)
          }
        }
      }
    }
    window.addEventListener('tc-presenter:navigate', handleNavigate)
    return () => window.removeEventListener('tc-presenter:navigate', handleNavigate)
  }, [])

  function activateDeck(next: Deck | null) {
    if (next && next.id !== deck?.id) rememberActiveDeck(next.id)
    setDeck(next)
  }

  function openNewDeck(next: Deck) {
    saveDeck(next)
    activateDeck(next)
    setCreating(false)
    setTab('editor')
  }

  function startBlankDeck() {
    openNewDeck(createBlankDeck())
  }

  function continueEditing() {
    const saved = loadDeckToResume()
    if (saved) {
      activateDeck(saved)
      setCreating(false)
      setTab('editor')
    }
  }

  // Opens a just-generated deck from the queue toast: loads it from
  // lib/kv.ts (falling back to a no-op if it's since been deleted) and
  // switches to the Editor tab.
  function handleOpenGeneratedDeck(deckId: string) {
    const loaded = loadDeck(deckId)
    if (loaded) {
      activateDeck(loaded)
      setCreating(false)
      setEditorOpenToken((n) => n + 1)
      setTab('editor')
    }
  }

  function playSample() {
    closeOnboarding()
    setPlayingSample(true)
  }

  if (playingSample) {
    return (
      <Suspense fallback={<div class="app-loading">{t('common.loading')}</div>}>
        <SamplePresentation
          onExit={() => setPlayingSample(false)}
          onEditCopy={(copy) => {
            openNewDeck(copy)
            setPlayingSample(false)
          }}
        />
      </Suspense>
    )
  }

  return (
    <div class="app-shell">
      <header class="app-header">
        <h1 class="app-title">{t('app.title')}</h1>
        <nav class="tab-bar" aria-label="Main">
          {TABS.map((id) => (
            <button
              key={id}
              type="button"
              class={`tab-bar__item${tab === id ? ' is-active' : ''}`}
              onClick={() => setTab(id)}
              aria-current={tab === id ? 'page' : undefined}
            >
              {t(`tabs.${id}`)}
            </button>
          ))}
        </nav>
        <button
          type="button"
          class="theme-toggle"
          onClick={toggleTheme}
          title={t('theme.toggle')}
          aria-label={t('theme.toggle')}
        >
          {theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
        </button>
      </header>

      {saveFailure && <p class="app-alert" role="alert">{t('editor.saveFailed', { reason: saveFailure })}</p>}

      <main class="app-main">
        <Suspense fallback={<div class="app-loading">{t('common.loading')}</div>}>
          {tab === 'sources' && (
            <SourcesTab
              sources={sources}
              onSourcesChange={setSources}
              onCreateBlankDeck={startBlankDeck}
              needsModel={needsGenerationModel(config, aiSettings.tasks.orchestrator?.ref, aiSettings.tasks.worker?.ref)}
              onPlaySample={playSample}
              onContinueEditing={loadDeckToResume() ? continueEditing : undefined}
            />
          )}
          {tab === 'editor' && (
            <EditorTab
              deck={deck} onDeckChange={activateDeck} sources={sources}
              creating={creating} setCreating={setCreating}
              selectedIds={selectedIds} setSelectedIds={setSelectedIds}
              onPlaySample={playSample}
              openToken={editorOpenToken}
            />
          )}
          {tab === 'present' && <PresentTab deck={deck} autoStartToken={presentAutoStartToken} />}
          {tab === 'chat' && <ChatTab />}
          {tab === 'settings' && <SettingsTab />}
        </Suspense>
      </main>

      <Suspense fallback={null}><AgentApproval /></Suspense>
      <GenerateQueueToast onOpenDeck={handleOpenGeneratedDeck} />
      {showOnboarding && <Onboarding onClose={closeOnboarding} onPlaySample={playSample} />}
    </div>
  )
}
