import { useEffect, useRef, useState } from 'preact/hooks'
import type { VNode } from 'preact'
import { t } from '../../i18n'

/** `undo` reverts what was done. `commit` is for work held back until undoing is no longer possible. */
export interface Undoable { label: string; undo: () => void; commit?: () => void }

const UNDO_MS = 8_000

/** Deletes first and offers to undo, instead of interrupting with a question. */
export function useUndo(): { toast: VNode | null; offer: (action: Undoable) => void } {
  const [shown, setShown] = useState<Undoable | null>(null)
  const pending = useRef<Undoable | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const settle = (how: 'undo' | 'commit') => {
    clearTimeout(timer.current)
    const action = pending.current
    pending.current = null
    setShown(null)
    action?.[how]?.()
  }
  const wait = () => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => settle('commit'), UNDO_MS)
  }
  useEffect(() => {
    const leave = () => settle('commit')
    window.addEventListener('pagehide', leave)
    return () => { window.removeEventListener('pagehide', leave); leave() }
  }, [])

  return {
    offer: (action) => {
      settle('commit')
      pending.current = action
      setShown(action)
      wait()
    },
    toast: shown && (
      <div class="cp-undo" role="status" onMouseEnter={() => clearTimeout(timer.current)} onMouseLeave={wait} onFocusCapture={() => clearTimeout(timer.current)} onBlurCapture={wait}>
        <span>{shown.label}</span>
        <button type="button" class="cp-button" onClick={() => settle('undo')}>{t('chat.undo')}</button>
      </div>
    ),
  }
}
