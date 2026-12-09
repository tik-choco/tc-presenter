import { ChevronLeft, ChevronRight } from 'lucide-preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { SlideView } from '../../components/slides/SlideView'
import { t } from '../../i18n'
import { publicDeck } from './deck'
import type { PublicTalk } from './model'
import { useSendKeys } from './sendKeys'

/** The slide that is shown, as large as fits. With `browse`, readers can also go back to earlier ones. */
export function SlideStage({ talk, empty, browse = false }: { talk: PublicTalk; empty: string; browse?: boolean }) {
  const stage = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0)
  /** Null follows the presenter. */
  const [chosen, setChosen] = useState<number | null>(null)
  const { theme, slides } = useMemo(() => publicDeck(talk), [talk])
  const last = slides.length - 1
  const index = chosen === null ? last : Math.min(chosen, last)
  const go = (next: number) => setChosen(next >= last ? null : Math.max(0, next))
  useSendKeys(browse ? { onNext: () => go(index + 1), onPrevious: () => go(index - 1) } : null)

  const width = 1280
  const height = theme.aspectRatio === '4:3' ? 960 : 720
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) => setScale(Math.min(contentRect.width / width, contentRect.height / height)))
    observer.observe(stage.current!)
    return () => observer.disconnect()
  }, [height])

  const slide = slides[index]
  return (
    <div class="ct-slides">
      <div class="ct-slides__stage" ref={stage}>
        {slide ? scale > 0 && <SlideView key={slide.id} slide={slide} theme={theme} scale={scale} pageTotal={talk.deck!.total} /> : <p class="ct-empty">{empty}</p>}
      </div>
      {browse && slide && (
        <nav class="cp-bar ct-slides__bar">
          <span class="cp-spacer" />
          <button type="button" class="cp-icon" aria-label={t('present.prev')} title={t('present.prev')} disabled={index === 0} onClick={() => go(index - 1)}><ChevronLeft size={18} /></button>
          <span class="cp-hint" role="status">{index + 1} / {talk.deck!.total}</span>
          <button type="button" class="cp-icon" aria-label={t('present.next')} title={t('present.next')} disabled={index === last} onClick={() => go(index + 1)}><ChevronRight size={18} /></button>
          {chosen !== null && <button type="button" class="cp-button" onClick={() => setChosen(null)}>{t('chat.jump')}</button>}
          <span class="cp-spacer" />
        </nav>
      )}
    </div>
  )
}
