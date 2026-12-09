// The app's own slide renderer and exporters.
import { renderSlideToPng } from '../../src/lib/evaluator/visionRender'
import { collectImageAssetIds, getImageAsset } from '../../src/lib/imageStore'
import { assetSource } from '../../src/features/chat/assets'
import type { Deck } from '../../src/types'
import { fetchAsset } from './files'

export type SlideFormat = 'pdf' | 'pptx' | 'video'

assetSource.get = fetchAsset

/** The app shows a placeholder instead of a missing image; a file must be complete. */
async function load(deck: Deck): Promise<void> {
  for (const id of collectImageAssetIds(deck)) if (!await getImageAsset(id)) throw new Error(`An image of this presentation is missing: ${id}`)
}

export async function render(deck: Deck, index: number, scale: number): Promise<string | null> {
  await load(deck)
  return renderSlideToPng(deck.slides[index], deck.theme, deck.slides.length, scale)
}

/** Ends with a download, as in the app. */
export async function save(deck: Deck, format: SlideFormat): Promise<void> {
  await load(deck)
  const progress = (current: number, total: number) => void window.cliStatus(`Slide ${current}/${total}`)
  if (format === 'pdf') await (await import('../../src/lib/export/pdf')).exportDeckToPdf(deck, progress)
  else if (format === 'pptx') await (await import('../../src/lib/export/pptx')).exportDeckToPptx(deck, progress)
  else await (await import('../../src/lib/export/video')).exportDeckToVideo(deck, progress)
}
