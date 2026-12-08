import { useEffect, useRef } from 'preact/hooks'
import { preparedItems, publishItem } from './model'
import { updateTalk } from './store'

/** Reads the queue inside the transaction, so quick presses send successive items. */
export function sendNext(talkId: string): Promise<void> {
  return updateTalk(talkId, (talk) => {
    const next = talk.phase.status === 'ended' ? undefined : preparedItems(talk)[0]
    return next ? publishItem(talk, next.id) : talk
  })
}

/** Presentation keys (also what clickers send). Fields, videos and focused buttons keep their own keys. */
export function useSendKeys(onNext: (() => void) | null, onExit?: () => void): void {
  const handlers = useRef({ onNext, onExit })
  handlers.current = { onNext, onExit }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { onNext, onExit } = handlers.current
      const target = event.target as HTMLElement
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || target.closest('input, textarea, video, dialog')) return
      if (event.key === 'Escape') { onExit?.(); return }
      const press = event.key === ' ' || event.key === 'Enter'
      if (!onNext || !(press || event.key === 'ArrowRight' || event.key === 'PageDown') || (press && target.closest('button, a'))) return
      event.preventDefault()
      if (!event.repeat) onNext()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
