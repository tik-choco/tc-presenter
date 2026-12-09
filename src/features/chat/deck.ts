// A presentation of slides as the `Deck` that the editor, the player, the
// generator and the exporters work with.
import type { Deck, Slide } from '../../types'
import { allItems, createTalk, editSlide, isLanguage, lastChange, normalizeContent, removeItem, reorder, setMeta, slideItem } from './model'
import type { PublicTalk, Talk } from './model'

export function toDeck(talk: Talk): Deck {
  return {
    id: talk.id, title: talk.meta.title, ...talk.meta.deck!, ...(talk.meta.name ? { author: talk.meta.name } : {}),
    slides: allItems(talk).map((item, index) => ({ id: item.id, index: index + 1, ...item.slide! })),
    createdAt: new Date(talk.createdAt).toISOString(), updatedAt: new Date(lastChange(talk)).toISOString(),
  }
}

/** The slides an audience received. */
export function publicDeck(talk: PublicTalk): Deck {
  const { lang, theme } = talk.deck!
  const now = new Date().toISOString()
  return { id: 'received', title: talk.title, lang, theme, slides: talk.items.map((item, index) => ({ id: item.id, index: index + 1, ...item.slide! })), createdAt: now, updatedAt: now }
}

const contentOf = ({ id: _, index: __, ...content }: Slide) => normalizeContent(content)

export function fromDeck(deck: Deck): Talk {
  const time = (iso: string) => Math.max(0, Date.parse(iso)) || Date.now()
  const updatedAt = time(deck.updatedAt)
  return {
    ...createTalk(deck.title.slice(0, 300), { name: (deck.author ?? '').slice(0, 64), deck: { lang: isLanguage(deck.lang) ? deck.lang : 'en', theme: deck.theme } }, updatedAt),
    id: deck.id, createdAt: time(deck.createdAt),
    items: deck.slides.map((slide, index) => ({ ...slideItem(contentOf(slide)), id: slide.id, order: index + 1, publishedAt: null, updatedAt })),
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Whether both show the same, whatever the editor has not cleaned up yet. */
export function sameDeck(a: Deck, b: Deck): boolean {
  // A half-typed language is not stored.
  const typed = isLanguage(a.lang) && isLanguage(b.lang)
  const key = (deck: Deck) => [deck.title.slice(0, 300), typed && deck.lang, deck.author ?? '', deck.theme, deck.slides.map((slide) => [slide.id, contentOf(slide)])]
  return same(key(a), key(b))
}

/** Makes the changes between two versions of a deck in the stored talk, which others may have edited since. */
export function applyDeck(talk: Talk, before: Deck, after: Deck): Talk {
  let next = talk
  if (before.title !== after.title || before.lang !== after.lang || before.author !== after.author || !same(before.theme, after.theme)) {
    next = setMeta(next, { title: after.title.slice(0, 300), name: (after.author ?? '').slice(0, 64), deck: { lang: isLanguage(after.lang) ? after.lang : talk.meta.deck!.lang, theme: after.theme } })
  }
  const old = new Map(before.slides.map((slide) => [slide.id, slide]))
  const kept = new Set(after.slides.map(({ id }) => id))
  for (const { id } of before.slides) if (!kept.has(id)) next = removeItem(next, id)
  const added = after.slides.filter(({ id }) => !old.has(id))
  if (added.length) {
    next = { ...next, items: [...next.items, ...added.map((slide) => ({ ...slideItem(contentOf(slide)), id: slide.id, order: next.items.length + 1, publishedAt: null, updatedAt: Date.now() }))] }
  }
  for (const slide of after.slides) {
    const previous = old.get(slide.id)
    if (previous && !same(contentOf(previous), contentOf(slide))) next = editSlide(next, slide.id, contentOf(slide))
  }
  const order = after.slides.map(({ id }) => id)
  if (added.length || !same(before.slides.map(({ id }) => id).filter((id) => kept.has(id)), order)) {
    next = reorder(next, order)
  }
  return next
}
