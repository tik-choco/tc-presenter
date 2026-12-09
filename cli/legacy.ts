// Decks from before presentations of slides were stored like any other one:
// in libraries of version 2 and in files made by "deck export".
import { fromDeck } from '../src/features/chat/deck'
import { assetRef } from '../src/features/chat/model'
import type { Talk } from '../src/features/chat/model'
import { collectImageAssetIds } from '../src/lib/imageStore'
import type { Deck } from '../src/types'

/** Their blocks name only the bytes, so the type is read from them. */
function imageType(bytes: Uint8Array): string {
  const head = Buffer.from(bytes.subarray(0, 16)).toString('latin1')
  return head.startsWith('\x89PNG') ? 'image/png' : head.startsWith('GIF8') ? 'image/gif' : /^RIFF....WEBP/s.test(head) ? 'image/webp' : /^....ftypavi/s.test(head) ? 'image/avif' : 'image/jpeg'
}

export function upgradeDeck(deck: Deck, getBytes: (id: string) => Uint8Array | undefined): Talk {
  const refs = new Map(collectImageAssetIds(deck).map((id) => {
    const bytes = getBytes(id)
    return [id, bytes && assetRef({ id, mime: imageType(bytes), size: bytes.length })]
  }))
  return fromDeck({
    ...deck,
    slides: deck.slides.map((slide) => ({
      ...slide, ...(slide.blocks ? { blocks: slide.blocks.map((block) => (block.kind === 'imageRef' && block.assetId ? { ...block, assetId: refs.get(block.assetId) } : block)) } : {}),
    })),
  })
}
