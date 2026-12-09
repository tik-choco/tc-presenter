// One presentation with its images and videos as a single JSON file.
import { constants } from 'node:buffer'
import { assetId, parseState, talkAssets } from '../src/features/chat/model'
import type { Talk } from '../src/features/chat/model'
import type { Deck } from '../src/types'
import { upgradeDeck } from './legacy'
import type { AssetBytes, Store } from './store'

const TYPE = 'tc-presenter:talk-file'
const DECK_TYPE = 'tc-presenter:deck-file'

const assetsOf = (talk: Talk) => [...new Map(talkAssets(talk).map((asset) => [asset.id, asset])).values()]

export function writeTalkFile(talk: Talk, getAsset: Store['getAsset']): string {
  const assets = assetsOf(talk)
  if (assets.reduce((total, { size }) => total + size * 4 / 3, 0) > constants.MAX_STRING_LENGTH * 0.9) throw new Error('The images and videos are too large for one file')
  const files = assets.map(({ id }) => {
    const bytes = getAsset(id)
    if (!bytes) throw new Error(`A file of this presentation is missing: ${id}`)
    return [id, Buffer.from(bytes).toString('base64')]
  })
  return `${JSON.stringify({ type: TYPE, v: 1, talk, files: Object.fromEntries(files) })}\n`
}

export async function readTalkFile(json: string): Promise<{ talk: Talk; files: AssetBytes[] }> {
  let root
  try { root = JSON.parse(json) } catch { /* reported below */ }
  if (root?.type === DECK_TYPE && root.v === 1) {
    // Files made by the former "deck export".
    const images = new Map(Object.entries((root.images ?? {}) as Record<string, string>).map(([id, uri]) => [id, String(uri).split(',')[1] ?? '']))
    root = { type: TYPE, v: 1, talk: upgradeDeck(root.deck as Deck, (id) => (images.has(id) ? Buffer.from(images.get(id)!, 'base64') : undefined)), files: Object.fromEntries(images) }
  }
  if (root?.type !== TYPE) throw new Error('This is not a file made by "tc-presenter export"')
  if (root.v !== 1) throw new Error('This file was made by a newer version of tc-presenter')
  const [talk] = parseState({ talks: [root.talk], deleted: [] }).talks
  const files = await Promise.all(assetsOf(talk).map(async (asset) => {
    const bytes = new Uint8Array(Buffer.from(String(root.files?.[asset.id] ?? ''), 'base64'))
    if (bytes.length !== asset.size || await assetId(bytes) !== asset.id) throw new Error(`An image or video in this file is missing or damaged: ${asset.id}`)
    return { asset, bytes }
  }))
  return { talk, files }
}
