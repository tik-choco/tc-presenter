import { useState } from 'preact/hooks'
import { t } from '../../i18n'
import { handOffPracticeScript, practiceScript } from '../../lib/practiceHandoff'
import type { Deck } from '../../types'

export function PracticeScriptLink({ deck, className }: { deck: Deck; className: string }) {
  const [failed, setFailed] = useState(false)
  const script = practiceScript(deck)

  // A button, not a link: a link opened from its context menu would skip the handoff.
  function open() {
    const stored = handOffPracticeScript(deck.title.trim() || t('present.untitledDeck'), script)
    setFailed(!stored)
    if (stored) window.open('/tc-lingo/#/practice', '_blank', 'noopener,noreferrer')
  }

  return (
    <>
      <button type="button" class={className} disabled={!script} onClick={open}>{t('present.practiceEnglish')}</button>
      {failed && <p role="alert">{t('present.practiceFailed')}</p>}
    </>
  )
}
