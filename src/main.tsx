import { render } from 'preact'
import { lazy, Suspense } from 'preact/compat'
import './styles/tokens.css'
import './styles/global.css'
import { App } from './app.tsx'
import { isStageWindow } from './features/present/stageSync'
import { writeAppManifest } from '@tik-choco/mistseed/manifest'
import { BUS_VERSION } from '@tik-choco/mistseed/bus'

// The stage window (`?window=stage`) is a separate, unrelated-family popup
// (see features/present/stageSync.ts) — lazy so its chunk (and SlideView/
// vrm deps) never loads as part of the normal app-shell bundle.
const StageWindow = lazy(() => import('./features/present/StageWindow'))

if (isStageWindow()) {
  render(
    <Suspense fallback={null}>
      <StageWindow />
    </Suspense>,
    document.getElementById('app')!,
  )
} else {
  render(<App />, document.getElementById('app')!)

  // The stage window doesn't advertise itself to the app family — it's a
  // private renderer for one presenter window, not a participant in
  // the shared bus.
  writeAppManifest({
    app: 'tc-presenter',
    busVersion: BUS_VERSION,
    publishes: [],
    // Subscribes to the News, Note and Papers `note-article` topic (see
    // features/sources/newsArticleAdapter.ts) and tc-note's `note-doc-index`
    // topic (see lib/noteDocIndex.ts) to ingest articles/notes as
    // SourceMaterial.
    consumes: ['note-article', 'note-doc-index'],
    reads: [],
  })
}
