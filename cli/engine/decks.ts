// The app's own slide renderer and exporters.
import { renderSlideToPng } from '../../src/lib/evaluator/visionRender'
import { primeImageAsset } from '../../src/lib/imageStore'
import type { Deck } from '../../src/types'

export type DeckFormat = 'pdf' | 'pptx' | 'video'

export function load(images: Record<string, string>): void {
  for (const [id, uri] of Object.entries(images)) primeImageAsset(id, uri)
}

export const render = (deck: Deck, index: number, scale: number): Promise<string | null> => renderSlideToPng(deck.slides[index], deck.theme, deck.slides.length, scale)

/** Ends with a download, as in the app. */
export async function save(deck: Deck, format: DeckFormat): Promise<void> {
  const progress = (current: number, total: number) => void window.cliStatus(`Slide ${current}/${total}`)
  if (format === 'pdf') await (await import('../../src/lib/export/pdf')).exportDeckToPdf(deck, progress)
  else if (format === 'pptx') await (await import('../../src/lib/export/pptx')).exportDeckToPptx(deck, progress)
  else await (await import('../../src/lib/export/video')).exportDeckToVideo(deck, progress)
}
