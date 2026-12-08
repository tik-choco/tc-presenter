import 'katex/dist/katex.min.css'
import { ArrowDown, UserRound } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { memo } from 'preact/compat'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { t } from '../../i18n'
import { renderMarkdown } from './markdown'
import type { Asset, ItemKind, PublicTalk } from './model'
import { getAsset, subscribe } from './store'
import './timeline.css'

/** Object URL of a stored file; stays null until the file reaches this device. */
export function useAssetUrl(asset: Asset | null): string | null {
  const [url, setUrl] = useState<string | null>(null)
  const id = asset?.id
  useEffect(() => {
    if (!id) return
    let created: string | null = null
    let closed = false
    const load = () => void getAsset(id).then((blob) => {
      if (closed || created || !blob) return
      created = URL.createObjectURL(blob)
      setUrl(created)
    }).catch(() => {})
    load()
    const unsubscribe = subscribe(() => { if (!created) load() })
    return () => {
      closed = true
      unsubscribe()
      if (created) URL.revokeObjectURL(created)
      setUrl(null)
    }
  }, [id])
  return url
}

export function Avatar({ image }: { image: Asset | null }) {
  const url = useAssetUrl(image)
  return <span class="ct-avatar">{url ? <img src={url} alt="" /> : <UserRound size={20} aria-hidden="true" />}</span>
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text])
  return <div class="ct-markdown" dangerouslySetInnerHTML={{ __html: html }} />
})

export function ItemContent({ kind, text, asset }: { kind: ItemKind; text: string; asset: Asset | null }) {
  const url = useAssetUrl(asset)
  return (
    <>
      {asset && (url === null
        ? <p class="ct-loading">{t('chat.fileLoading')}</p>
        : kind === 'image'
          ? <a class="ct-media" href={url} target="_blank" rel="noopener"><img src={url} alt={text || t('chat.image')} /></a>
          : <video class="ct-media" src={url} controls playsInline preload="metadata" aria-label={text || t('chat.video')} />)}
      {text && <Markdown text={text} />}
    </>
  )
}

const NEAR_PX = 48

interface TimelineProps { talk: PublicTalk; actions?: (itemId: string) => ComponentChildren; empty: string }

/** Published items, oldest first. Follows new ones until the reader scrolls back. */
export function Timeline({ talk, actions, empty }: TimelineProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLOListElement>(null)
  // A finished talk is a document: open it at the top.
  const [following, setFollowing] = useState(talk.status !== 'ended')
  const follow = useRef(following)
  const lastTop = useRef(0)
  const count = talk.items.length
  const [seen, setSeen] = useState(count)

  const setFollow = (next: boolean) => {
    follow.current = next
    setFollowing(next)
  }
  /** The end of the timeline, or the start of the newest item when it is taller than the screen. */
  const target = () => {
    const box = scroller.current!
    const end = box.scrollHeight - box.clientHeight
    const newest = list.current?.lastElementChild as HTMLElement | null | undefined
    return Math.max(0, newest ? Math.min(end, newest.offsetTop - 16) : end)
  }
  const advance = (behavior: ScrollBehavior) => {
    const top = target()
    if (scroller.current!.scrollTop < top - 1) scroller.current!.scrollTo({ top, behavior })
  }
  const smooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth')

  useLayoutEffect(() => {
    if (follow.current) advance('auto')
    // Images, videos and formulas change height after they are added.
    const observer = new ResizeObserver(() => { if (follow.current) advance(smooth()) })
    observer.observe(scroller.current!)
    observer.observe(list.current!)
    return () => observer.disconnect()
  }, [])

  useEffect(() => { if (following) setSeen(count) }, [following, count])

  function handleScroll() {
    const top = scroller.current!.scrollTop
    const reached = top >= target() - NEAR_PX
    if (reached) { if (!follow.current) setFollow(true) }
    // Only the reader moves upwards; growth and following never do.
    else if (top < lastTop.current - 1 && follow.current) setFollow(false)
    lastTop.current = top
  }

  const unseen = Math.max(0, count - seen)
  return (
    <div class="ct-timeline">
      <div class="ct-scroll" ref={scroller} onScroll={handleScroll} tabIndex={0} role="region" aria-label={t('chat.timeline')}>
        {count === 0 && <p class="ct-empty">{empty}</p>}
        <ol class="ct-list" ref={list} role="log" aria-live="polite">
          {talk.items.map((item) => (
            <li class="ct-item" key={item.id}>
              {talk.image && <Avatar image={talk.image} />}
              <div class="ct-message">
                <div class="ct-byline">
                  {talk.name && <strong>{talk.name}</strong>}
                  <time dateTime={new Date(item.publishedAt).toISOString()}>{new Date(item.publishedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                  {actions?.(item.id)}
                </div>
                <div class="ct-bubble"><ItemContent kind={item.kind} text={item.text} asset={item.asset} /></div>
              </div>
            </li>
          ))}
        </ol>
        {talk.status === 'ended' && count > 0 && <p class="ct-ended">{t('chat.endedMark')}</p>}
      </div>
      {!following && (talk.status !== 'ended' || unseen > 0) && (
        <button type="button" class="ct-jump" onClick={() => { setFollow(true); advance(smooth()) }}>
          <ArrowDown size={16} aria-hidden="true" />
          {unseen > 0 ? t('chat.jumpNew', { count: unseen }) : t('chat.jump')}
        </button>
      )}
    </div>
  )
}
