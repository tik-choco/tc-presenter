// Audience window. `#talk=...` follows a shared talk over the network;
// `#talk-view=<id>` mirrors a talk of this browser, e.g. on a projector.
import { Download, Moon, Sun } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import { useTheme } from '../../hooks/useTheme'
import { t } from '../../i18n'
import { publicDeck } from './deck'
import { toPublic } from './model'
import type { PublicTalk, TalkLink } from './model'
import { sendNext, takeBack, useSendKeys } from './sendKeys'
import { getTalk, subscribe } from './store'
import { SlideStage } from './SlideStage'
import { Stage } from './Stage'
import { Timeline } from './Timeline'
import { followTalk } from './viewer'
import type { ViewerState } from './viewer'
import './chat.css'

function followLocal(id: string, onChange: (state: ViewerState) => void): () => void {
  let latest = 0
  const load = () => {
    const turn = ++latest
    getTalk(id)
      .then((talk) => { if (turn === latest) onChange({ talk: talk ? toPublic(talk) : null, phase: talk ? 'connected' : 'error' }) })
      .catch(() => { if (turn === latest) onChange({ talk: null, phase: 'error' }) })
  }
  load()
  const unsubscribe = subscribe(load)
  return () => { latest = -1; unsubscribe() }
}

async function save(talk: PublicTalk): Promise<void> {
  if (talk.deck) await (await import('../../lib/export/pdf')).exportDeckToPdf(publicDeck(talk))
  else await (await import('./exportHtml')).exportHtml(talk)
}

export default function AudienceView({ source }: { source: TalkLink | string }) {
  const { theme, toggleTheme } = useTheme()
  const [{ talk, phase }, setState] = useState<ViewerState>({ talk: null, phase: 'connecting' })
  const [error, setError] = useState('')
  const local = typeof source === 'string'
  useEffect(() => (typeof source === 'string' ? followLocal(source, setState) : followTalk(source, setState)), [source])
  // Like a slide show window: it usually has the focus while presenting.
  const step = (run: (talkId: string) => Promise<void>) => () => { run(source as string).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause))) }
  useSendKeys(local && talk?.status !== 'ended' ? { onNext: step(sendNext), onPrevious: step(takeBack) } : null)
  useEffect(() => { if (talk?.title) document.title = talk.title }, [talk?.title])

  // Controls are in the presenter's window.
  if (local && talk) return <Stage talk={talk} error={error} />

  return (
    <div class="cp-audience">
      <header class="cp-bar">
        <h1>{talk?.title || t('app.title')}</h1>
        {talk && <span class={`cp-status cp-status--${talk.status}`}>{t(`chat.status.${talk.status}`)}</span>}
        <span class="cp-spacer" />
        {!local && talk?.status !== 'ended' && phase !== 'connected' && <span class="cp-hint" role="status">{t(`chat.audience.${phase}`)}</span>}
        {talk && <button type="button" class="cp-icon" title={t(talk.deck ? 'editor.export.pdf' : 'chat.export')} aria-label={t(talk.deck ? 'editor.export.pdf' : 'chat.export')} onClick={() => { setError(''); save(talk).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause))) }}><Download size={18} /></button>}
        <button type="button" class="cp-icon" title={t('theme.toggle')} aria-label={t('theme.toggle')} onClick={toggleTheme}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button>
      </header>
      {error && <p class="cp-error" role="alert">{error}</p>}
      {talk
        ? talk.deck ? <SlideStage talk={talk} empty={t('chat.audience.notStarted')} browse /> : <Timeline talk={talk} empty={t('chat.audience.notStarted')} />
        : <p class="app-loading" role="status">{local && phase === 'error' ? t('chat.audience.missing') : t('chat.audience.waiting')}</p>}
    </div>
  )
}
