import { createBlankDeck } from '../../lib/blankDeck'
import type { Deck } from '../../types'
import { DEFAULT_DECK_THEME } from '../generate/theme'
import { PresentPlayer } from './PresentPlayer'

const sampleDeck: Deck = {
  id: 'presenter-sample',
  title: 'Meet TC Presenter',
  lang: 'en',
  theme: DEFAULT_DECK_THEME,
  createdAt: '',
  updatedAt: '',
  slides: [
    {
      id: 'welcome',
      index: 1,
      type: 'title',
      layout: 'single_column',
      title: { text: 'Meet TC Presenter' },
      body: { bullets: [], paragraphs: ['A short narrated sample'] },
      visual: { kind: 'none', elements: [] },
      speakerNotes: 'Welcome to TC Presenter. This sample advances automatically as the narration finishes.',
      buildStage: { isBuildSlide: false, groupId: null, stageIndex: null },
    },
    {
      id: 'controls',
      index: 2,
      type: 'content',
      layout: 'single_column',
      title: { text: 'Present at your own pace' },
      body: {
        bullets: [
          { text: 'Pause or resume narration', level: 0 },
          { text: 'Use the arrow keys to move between slides', level: 0 },
        ],
        paragraphs: [],
      },
      visual: { kind: 'none', elements: [] },
      speakerNotes: 'You can pause at any time or use the arrow keys to move between slides.',
      buildStage: { isBuildSlide: false, groupId: null, stageIndex: null },
    },
  ],
}

export default function SamplePresentation({ onExit, onEditCopy }: { onExit: () => void; onEditCopy: (deck: Deck) => void }) {
  function editCopy() {
    const { id, createdAt, updatedAt } = createBlankDeck()
    onEditCopy({ ...structuredClone(sampleDeck), id, createdAt, updatedAt })
  }

  return <PresentPlayer deck={sampleDeck} onExit={onExit} onEditCopy={editCopy} browserNarrationOnly />
}
