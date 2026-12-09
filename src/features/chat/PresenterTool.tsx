import { ExternalLink, Send, Undo2, X } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { useEffect, useMemo, useRef } from 'preact/hooks'
import { t } from '../../i18n'
import { preparedItems, publishedItems, toPublic } from './model'
import type { Talk } from './model'
import { useSendKeys } from './sendKeys'
import type { Steps } from './sendKeys'
import { ItemContent, Timeline } from './Timeline'

interface PresenterToolProps { talk: Talk; steps: Steps; onSend: (id: string) => void; onOpenWindow: () => void; onExit: () => void; children: ComponentChildren }

/** The presenter's own screen: what the audience sees, what comes next, and a field for additions (`children`). */
export function PresenterTool({ talk, steps, onSend, onOpenWindow, onExit, children }: PresenterToolProps) {
  const root = useRef<HTMLDivElement>(null)
  const view = useMemo(() => toPublic(talk), [talk])
  const [next, ...later] = preparedItems(talk)
  useSendKeys(steps, onExit)
  useEffect(() => root.current!.focus(), [])

  return (
    <div class="cp-tool" ref={root} tabIndex={-1}>
      <header class="cp-bar">
        <h2>{talk.meta.title || t('chat.untitled')}</h2>
        <span class="cp-hint" role="status">{t('chat.sentCount', { sent: publishedItems(talk).length, total: talk.items.length })}</span>
        <span class="cp-spacer" />
        <button type="button" class="cp-button" onClick={onOpenWindow}><ExternalLink size={16} aria-hidden="true" />{t('chat.viewWindow')}</button>
        <button type="button" class="cp-button" onClick={onExit}><X size={16} aria-hidden="true" />{t('chat.toolExit')}</button>
      </header>
      <div class="cp-columns">
        <section class="cp-main">
          <Timeline talk={view} empty={t('chat.timelineEmpty')} />
          {children}
        </section>
        <aside class="cp-side">
          <section class="cp-panel">
            <h3>{t('chat.upNext')}</h3>
            <div class="cp-tool__next">
              {next ? <ItemContent key={next.id} kind={next.kind} text={next.text} asset={next.asset} /> : <p class="cp-hint">{t('chat.allSent')}</p>}
            </div>
            <button type="button" class="cp-button cp-button--primary cp-next" disabled={!next} onClick={steps.onNext}><Send size={18} aria-hidden="true" />{t('chat.sendNext')}</button>
            <button type="button" class="cp-button" disabled={view.items.length === 0} onClick={steps.onPrevious}><Undo2 size={16} aria-hidden="true" />{t('chat.takeBack')}</button>
            <p class="cp-hint">{t('chat.keysHint')}</p>
          </section>
          {later.length > 0 && (
            <section class="cp-panel">
              <h3>{t('chat.later', { count: later.length })}</h3>
              <ol class="cp-prepared">
                {later.map((item) => (
                  <li key={item.id}>
                    <div class="cp-prepared__body"><ItemContent kind={item.kind} text={item.text} asset={item.asset} /></div>
                    <div class="cp-prepared__actions"><span class="cp-spacer" /><button type="button" class="cp-button" onClick={() => onSend(item.id)}>{t('chat.sendThis')}</button></div>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </aside>
      </div>
    </div>
  )
}
