// Images on slides. `ImageRefBlock.assetId` (src/types.ts) names a file that is
// stored with the presentations (features/chat/store.ts), so that it is backed
// up and shared with them. A new image is only kept in memory until the deck
// that uses it is saved (lib/kv.ts).
//
// Older decks refer to mistlib's CID store or to an IndexedDB database of this
// module instead. Those images can still be read, and kv.ts moves them over.
//
// Never throws: an image that cannot be loaded shows its placeholder.
import { assetId, assetRef, parseAssetRef } from '../features/chat/model'
import { assetSource, dataUri } from '../features/chat/assets'
import type { AssetData } from '../features/chat/store'
import type { Deck } from '../types'

/** Lets the (synchronous) renderer paint loaded images without waiting. */
const memoryCache = new Map<string, string>()

/** Returns the image's `assetId`, or null if it cannot be used. */
export async function putImageAsset(uri: string): Promise<string | null> {
  try {
    const { asset } = await readDataUri(uri)
    const ref = assetRef(asset)
    if (!parseAssetRef(ref)) return null
    memoryCache.set(ref, uri)
    return ref
  } catch {
    return null
  }
}

async function readDataUri(uri: string): Promise<AssetData> {
  const blob = await (await fetch(uri)).blob()
  const bytes = new Uint8Array(await blob.arrayBuffer())
  return { asset: { id: await assetId(bytes), mime: blob.type, size: bytes.length }, blob }
}

/** The images of `deck` that this session added, to be stored with it. */
export async function newImageFiles(deck: Deck, before?: Deck): Promise<AssetData[]> {
  const stored = new Set(before ? collectImageAssetIds(before) : [])
  const uris = collectImageAssetIds(deck).filter((id) => !stored.has(id) && parseAssetRef(id)).map((id) => memoryCache.get(id))
  return Promise.all(uris.filter((uri) => uri !== undefined).map(readDataUri))
}

export async function getImageAsset(id: string): Promise<string | null> {
  const cached = memoryCache.get(id)
  if (cached !== undefined) return cached
  try {
    const asset = parseAssetRef(id)
    const blob = asset && await assetSource.get(asset.id)
    const uri = asset ? blob && await dataUri(new Blob([blob], { type: asset.mime })) : await readLegacyImage(id)
    if (!uri) return null
    memoryCache.set(id, uri)
    return uri
  } catch {
    return null
  }
}

async function readLegacyImage(id: string): Promise<string | null> {
  if (typeof document === 'undefined') return null
  try {
    const { getNode, storage_get } = await import('./mistNode')
    await getNode()
    return new TextDecoder().decode(await storage_get(id))
  } catch {
    // Not in the CID store.
  }
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('tc-presenter-images', 1)
    request.onupgradeneeded = () => { request.result.createObjectStore('images', { keyPath: 'id' }) }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('images').objectStore('images').get(id)
      request.onsuccess = () => resolve((request.result as { dataUri: string } | undefined)?.dataUri ?? null)
      request.onerror = () => reject(request.error)
    })
  } finally {
    db.close()
  }
}

/** Calls back with the image once it is there; on a shared presentation it may arrive later than its slide. */
export function watchImageAsset(id: string, found: (uri: string) => void): () => void {
  let done = false
  const load = () => void getImageAsset(id).then((uri) => {
    if (done || !uri) return
    stop()
    found(uri)
  })
  const unsubscribe = parseAssetRef(id) ? assetSource.subscribe(load) : () => {}
  const stop = () => { done = true; unsubscribe() }
  load()
  return stop
}

/** Memory only; null if the image was not loaded yet. */
export function getCachedImageAsset(id: string): string | null {
  return memoryCache.get(id) ?? null
}

export async function preloadImageAssets(ids: string[]): Promise<void> {
  await Promise.all([...new Set(ids)].map((id) => getImageAsset(id)))
}

/** Every image `deck` refers to, deduped. */
export function collectImageAssetIds(deck: Pick<Deck, 'slides'>): string[] {
  return [...new Set(deck.slides.flatMap((slide) => slide.blocks ?? []).flatMap((block) => (block.kind === 'imageRef' && block.assetId ? [block.assetId] : [])))]
}
