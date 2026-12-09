import { useEffect, useRef } from 'preact/hooks'
import { preparedItems, publishItem, withdrawLast } from './model'
import { updateTalk } from './store'

export interface Steps { onNext: () => void; onPrevious: () => void }

/** Reads the queue inside the transaction, so quick presses send successive items. */
export function sendNext(talkId: string): Promise<void> {
  return updateTalk(talkId, (talk) => {
    const next = talk.phase.status === 'ended' ? undefined : preparedItems(talk)[0]
    return next ? publishItem(talk, next.id) : talk
  })
}

export function takeBack(talkId: string): Promise<void> {
  return updateTalk(talkId, (talk) => (talk.phase.status === 'ended' ? talk : withdrawLast(talk)))
}

/** Presentation keys (also what clickers send). Fields, videos and focused buttons keep their own keys. Without `steps` only Esc works. */
export function useSendKeys(steps: Steps | null, onExit?: () => void): void {
  const handlers = useRef({ steps, onExit })
  handlers.current = { steps, onExit }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { steps, onExit } = handlers.current
      const target = event.target as HTMLElement
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || target.closest('input, textarea, video, dialog')) return
      if (event.key === 'Escape') { onExit?.(); return }
      const press = event.key === ' ' || event.key === 'Enter'
      const back = event.key === 'ArrowLeft' || event.key === 'PageUp'
      if (!steps || !(press || back || event.key === 'ArrowRight' || event.key === 'PageDown') || (press && target.closest('button, a'))) return
      event.preventDefault()
      if (!event.repeat) (back ? steps.onPrevious : steps.onNext)()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
