import { Copy } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import { t } from '../../i18n'
import { linkHash } from './model'
import { audienceUrl, shareStatus, startSharing, stopSharing, subscribeShareStatus } from './share'
import { getShare, subscribe } from './store'
import type { Share } from './store'
import './chat.css'

/** Creates and shows the audience link of a presentation, whether it is a chat or slides. */
export function SharePanel({ talkId }: { talkId: string }) {
  const [share, setShare] = useState<Share>()
  const [error, setError] = useState('')
  const onError = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause))
  useEffect(() => {
    let latest = 0
    const load = () => { const turn = ++latest; getShare(talkId).then((next) => { if (turn === latest) setShare(next) }).catch(onError) }
    load()
    const unsubscribe = subscribe(load)
    return () => { latest = -1; unsubscribe() }
  }, [talkId])
  const [status, setShareStatus] = useState(() => shareStatus(talkId))
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    const update = () => setShareStatus(shareStatus(talkId))
    update()
    return subscribeShareStatus(update)
  }, [talkId, share?.active])
  const url = share?.active ? audienceUrl(linkHash(share.link)) : ''
  return (
    <section class="cp-panel">
      <h3>{t('chat.share')}</h3>
      {error && <p class="cp-error" role="alert">{error}</p>}
      {share?.active
        ? (
          <>
            <p class="cp-hint" role="status">{t(`chat.share.${status}`)}</p>
            <div class="cp-row">
              <input readOnly value={url} aria-label={t('chat.shareLink')} onFocus={(event) => event.currentTarget.select()} />
              <button type="button" class="cp-button" onClick={() => { navigator.clipboard.writeText(url).then(() => setCopied(true)).catch(onError) }}><Copy size={16} aria-hidden="true" />{copied ? t('chat.copied') : t('chat.copy')}</button>
            </div>
            <p class="cp-hint">{t('chat.shareNote')}</p>
            <button type="button" class="cp-button" onClick={() => { stopSharing(talkId).catch(onError) }}>{t('chat.shareStop')}</button>
          </>
        )
        : (
          <>
            <p class="cp-hint">{t('chat.shareHint')}</p>
            <button type="button" class="cp-button" onClick={() => { startSharing(talkId).catch(onError) }}>{t('chat.shareStart')}</button>
          </>
        )}
    </section>
  )
}
