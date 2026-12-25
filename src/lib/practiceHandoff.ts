// Hands a presentation script to TC Lingo (features/present/PracticeScriptLink).
// The script goes through a same-origin localStorage record that Lingo reads
// and removes when it opens, so it never appears in a URL or leaves the browser.
import { createSharedBus } from '@tik-choco/mistseed/bus'
import type { Deck } from '../types'

export const PRESENTATION_SCRIPT_TOPIC = 'presentation-script'

const { publish, read } = createSharedBus('tc-presenter')

export function practiceScript(deck: Pick<Deck, 'slides'>): string {
  return deck.slides.map((slide) => slide.speakerNotes.trim()).filter(Boolean).join('\n\n')
}

/** Returns false when the browser could not store the script. */
export function handOffPracticeScript(title: string, script: string): boolean {
  publish(PRESENTATION_SCRIPT_TOPIC, '', { title, script })
  // publish() only logs a failed write, which can also leave an older script in place.
  const meta = read(PRESENTATION_SCRIPT_TOPIC)?.meta
  return meta?.title === title && meta.script === script
}
