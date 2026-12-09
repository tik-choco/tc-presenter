import { getLocale, t } from '../i18n'
import { DEFAULT_DECK_THEME } from '../features/generate/theme'
import type { Deck, PositionedBlock, Slide } from '../types'

function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {
    // fall through
  }
  return `slide-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export function createBlankSlide(index: number): Slide {
  return {
    id: newId(),
    index,
    type: 'content',
    layout: 'single_column',
    title: { text: '' },
    body: { bullets: [], paragraphs: [] },
    visual: { kind: 'none', elements: [] },
    speakerNotes: '',
    buildStage: { isBuildSlide: false, groupId: null, stageIndex: null },
  }
}

export function createBlankDeck(): Deck {
  const now = new Date().toISOString()
  return {
    id: newId(),
    title: t('editor.decks.untitled'),
    lang: getLocale(),
    theme: DEFAULT_DECK_THEME,
    slides: [createBlankSlide(1)],
    createdAt: now,
    updatedAt: now,
  }
}

/** A slide with `blocks` empty renders exclusively from `body`/`visual` (see
 * types.ts's Slide.blocks doc) — adding the first image block would silently
 * switch that slide to block-rendering and drop its existing bullets/visual.
 * Carries them over as equivalent blocks so the switch is lossless. */
export function bodyToBlocks(slide: Pick<Slide, 'body' | 'visual'>): PositionedBlock[] {
  const blocks: PositionedBlock[] = []
  for (const paragraph of slide.body.paragraphs) blocks.push({ kind: 'paragraph', text: paragraph })
  if (slide.body.bullets.length > 0) blocks.push({ kind: 'bulletList', bullets: slide.body.bullets })
  if (slide.visual.kind !== 'none') blocks.push({ kind: 'visual', visual: slide.visual })
  return blocks
}
