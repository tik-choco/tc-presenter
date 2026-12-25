import { render } from 'preact'
import { lazy, Suspense } from 'preact/compat'
import './styles/tokens.css'
import './styles/global.css'
import { App } from './app.tsx'
import { parseLinkHash } from './features/chat/model'
import { isStageWindow } from './features/present/stageSync'
import { initDecks } from './lib/kv'
import { claimWindowNodeId } from './lib/mistNode'
import { writeAppManifest } from '@tik-choco/mistseed/manifest'
import { BUS_VERSION } from '@tik-choco/mistseed/bus'
import { PRESENTATION_SCRIPT_TOPIC } from './lib/practiceHandoff'

// The stage window (`?window=stage`) is a separate, unrelated-family popup
// (see features/present/stageSync.ts) — lazy so its chunk (and SlideView/
// vrm deps) never loads as part of the normal app-shell bundle.
const StageWindow = lazy(() => import('./features/present/StageWindow'))

const AudienceView = lazy(() => import('./features/chat/AudienceView'))

// Audience links: `#talk=...` (shared over the network) and `#talk-view=<id>`
// (a second window in the presenter's own browser).
const audienceSource = parseLinkHash(window.location.hash) ?? /^#talk-view=([\w-]+)$/.exec(window.location.hash)?.[1]

// Pasting a talk or MistVault device link into an open tab only changes the hash.
window.addEventListener('hashchange', () => {
  if (audienceSource || /^#(talk|talk-view|tc-vault)=/.test(window.location.hash)) window.location.reload()
})

if (isStageWindow()) {
  render(
    <Suspense fallback={null}>
      <StageWindow />
    </Suspense>,
    document.getElementById('app')!,
  )
} else if (audienceSource) {
  claimWindowNodeId()
  render(
    <Suspense fallback={null}>
      <AudienceView source={audienceSource} />
    </Suspense>,
    document.getElementById('app')!,
  )
} else {
  // The tabs need the decks at once.
  void initDecks().catch((error) => console.error('tc-presenter: the decks could not be loaded', error))
    .then(() => render(<App />, document.getElementById('app')!))

  // Vault sync and shared talks keep running whichever tab is open.
  void import('./lib/vault').catch((error) => console.error('tc-presenter: MistVault failed to start', error))
  void import('./features/chat/share').then(({ startShareHost }) => startShareHost())
    .catch((error) => console.error('tc-presenter: talk sharing failed to start', error))

  // The stage window doesn't advertise itself to the app family — it's a
  // private renderer for one presenter window, not a participant in
  // the shared bus.
  writeAppManifest({
    app: 'tc-presenter',
    busVersion: BUS_VERSION,
    publishes: [PRESENTATION_SCRIPT_TOPIC],
    // Subscribes to the News, Note and Papers `note-article` topic (see
    // features/sources/newsArticleAdapter.ts) and tc-note's `note-doc-index`
    // topic (see lib/noteDocIndex.ts) to ingest articles/notes as
    // SourceMaterial.
    consumes: ['note-article', 'note-doc-index'],
    reads: [],
  })
}
