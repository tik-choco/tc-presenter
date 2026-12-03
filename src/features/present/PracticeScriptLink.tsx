import { t } from '../../i18n'
import type { Deck } from '../../types'

export function PracticeScriptLink({ deck, className }: { deck: Deck; className: string }) {
  const script = deck.slides.map((slide) => slide.speakerNotes.trim()).filter(Boolean).join('\n\n')
  const label = t('present.practiceEnglish')

  if (!script) return <button type="button" class={className} disabled>{label}</button>

  const params = new URLSearchParams({
    source: 'presenter',
    title: deck.title.trim() || t('present.untitledDeck'),
    script,
  })
  return (
    <a class={className} href={`/tc-lingo/#/practice?${params}`} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  )
}
