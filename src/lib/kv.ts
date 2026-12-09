// The slide decks of the app. They are presentations like the chat-style ones
// (features/chat/store.ts), so MistVault, sharing, AI agents and the CLI work
// with them too. This module keeps them in memory as `Deck`s for the editor and
// the player, which need them at once, and writes changes in the background.
import { applyDeck, fromDeck, sameDeck, toDeck } from '../features/chat/deck'
import { addTalk, deleteTalk, getTalk, listTalks, subscribe, updateTalk } from '../features/chat/store'
import { parseAssetRef, parseState } from '../features/chat/model'
import { collectImageAssetIds, getImageAsset, newImageFiles, putImageAsset } from './imageStore'
import { safeSetItem } from './safeStorage'
import type { Deck, DeckSummary } from '../types'

const LAST_ACTIVE_KEY = 'tc-presenter:last-active-deck'

const decks = new Map<string, Deck>()
/** What is stored of them. Edits are the difference to it, so others' edits survive. */
const saved = new Map<string, Deck>()
const listeners = new Set<() => void>()
let failure = ''

const emit = () => { for (const listener of [...listeners]) listener() }

/** Decks that appeared, changed or went away without `saveDeck` and `deleteDeck`, and failures to save. */
export function subscribeDecks(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Why the last change could not be saved, or ''. */
export const deckFailure = () => failure

// ---- Reading --------------------------------------------------------------

/** Must be called once before the app starts. */
export async function initDecks(): Promise<void> {
  subscribe(() => void refresh())
  await importLegacyDecks()
  await refresh()
  void moveLegacyImages()
}

let turn = 0
async function refresh(): Promise<void> {
  const mine = ++turn
  const talks = await listTalks().catch((error) => { report(error); return null })
  if (!talks || mine !== turn) return
  let changed = false
  const stored = new Map(talks.filter((talk) => talk.meta.deck).map((talk) => [talk.id, talk]))
  for (const id of [...decks.keys()]) if (!stored.has(id) && !writes.has(id)) { decks.delete(id); saved.delete(id); changed = true }
  for (const [id, talk] of stored) {
    if (writes.has(id)) continue
    const deck = toDeck(talk)
    saved.set(id, deck)
    const current = decks.get(id)
    if (current && sameDeck(current, deck)) continue
    decks.set(id, deck)
    changed = true
  }
  if (changed) emit()
}

/** Lightweight listing for pickers, sorted most-recently-updated first. */
export function listDecks(): DeckSummary[] {
  return [...decks.values()].map(({ id, title, lang, slides, updatedAt }) => ({ id, title, lang, slideCount: slides.length, updatedAt })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export const loadDeck = (id: string): Deck | null => decks.get(id) ?? null

export function rememberActiveDeck(id: string): void {
  safeSetItem(LAST_ACTIVE_KEY, id)
}

export function loadDeckToResume(): Deck | null {
  let lastActiveId: string | null = null
  try {
    lastActiveId = localStorage.getItem(LAST_ACTIVE_KEY)
  } catch {
    // Fall back to the newest one.
  }
  return loadDeck(lastActiveId ?? '') ?? loadDeck(listDecks()[0]?.id ?? '')
}

// ---- Writing --------------------------------------------------------------

/** Decks being written. `next` is what the user has made of it since; null deletes it. `failed`: to be tried again with the next edit. */
const writes = new Map<string, { next?: Deck | null; failed?: boolean }>()

function report(error: unknown): void {
  console.error('tc-presenter: a deck could not be saved', error)
  failure = error instanceof Error ? error.message : String(error)
  emit()
}

async function write(id: string, before: Deck | undefined, after: Deck | null): Promise<void> {
  if (!after) {
    // Loaded when it is needed, as it brings the network with it.
    await (await import('../features/chat/share')).stopSharing(id)
    await deleteTalk(id)
    return
  }
  const files = await newImageFiles(after, before)
  if (before) await updateTalk(id, (talk) => applyDeck(talk, before, after), files)
  else await addTalk(fromDeck(after), files)
}

function queue(id: string, after: Deck | null): void {
  const running = writes.get(id)
  if (running && !running.failed) { running.next = after; return }
  const entry: { next?: Deck | null; failed?: boolean } = { next: after }
  writes.set(id, entry)
  void (async () => {
    while (entry.next !== undefined) {
      const next = entry.next
      entry.next = undefined
      try {
        await write(id, saved.get(id), next)
        if (next) saved.set(id, next)
        else saved.delete(id)
        entry.failed = false
      } catch (error) {
        entry.failed = true
        if (entry.next === undefined) { report(error); return }
      }
    }
    writes.delete(id)
    if (failure) { failure = ''; emit() }
    await refresh()
  })()
}

/** Callers are responsible for setting `updatedAt`. */
export function saveDeck(deck: Deck): void {
  decks.set(deck.id, deck)
  queue(deck.id, deck)
}

export function deleteDeck(id: string): void {
  decks.delete(id)
  queue(id, null)
}

// ---- Decks of earlier versions ----------------------------------------------

/** They were in localStorage: one record per deck and an index of them. */
async function importLegacyDecks(): Promise<void> {
  const PREFIX = 'tc-presenter:deck:'
  let keys: string[] = []
  try {
    keys = Object.keys(localStorage).filter((key) => key.startsWith(PREFIX))
  } catch {
    return
  }
  for (const key of keys) {
    try {
      const deck = JSON.parse(localStorage.getItem(key)!) as Deck
      // Validated like a deck from elsewhere, because it will be sent elsewhere.
      const [talk] = parseState({ talks: [fromDeck(deck)], deleted: [] }).talks
      if (!(await getTalk(talk.id))) await addTalk(talk)
      localStorage.removeItem(key)
    } catch (error) {
      console.error('tc-presenter: an older deck could not be taken over and stays where it was', key, error)
    }
  }
  if (keys.length) localStorage.removeItem('tc-presenter:decks')
}

async function moveLegacyImages(): Promise<void> {
  for (const { id } of listDecks()) {
    const moved = new Map<string, string>()
    for (const old of collectImageAssetIds(decks.get(id) ?? { slides: [] })) {
      const uri = parseAssetRef(old) ? null : await getImageAsset(old)
      const ref = uri && await putImageAsset(uri)
      if (ref) moved.set(old, ref)
    }
    const deck = decks.get(id)
    if (!moved.size || !deck) continue
    saveDeck({
      ...deck,
      slides: deck.slides.map((slide) => (slide.blocks ? { ...slide, blocks: slide.blocks.map((block) => (block.kind === 'imageRef' && moved.has(block.assetId ?? '') ? { ...block, assetId: moved.get(block.assetId!) } : block)) } : slide)),
    })
    emit()
  }
}
