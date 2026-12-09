import { makeProfileImage } from '@tik-choco/mistseed/profile/image'
import { ArrowLeft, Copy, Download, Maximize, MonitorPlay, Play, Square, X } from 'lucide-preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { t } from '../../i18n'
import { Composer, hasFiles } from './Composer'
import { readFile } from './files'
import { IMAGE_TYPES, MAX_NAME, MAX_TITLE, addItems, linkHash, preparedItems, publishItem, removeItem, restoreItem, setMeta, setStatus, toPublic } from './model'
import type { Talk, TalkItem } from './model'
import { PresenterTool } from './PresenterTool'
import { sendNext, takeBack, useSendKeys } from './sendKeys'
import type { Steps } from './sendKeys'
import { audienceUrl, shareStatus, startSharing, stopSharing, subscribeShareStatus } from './share'
import { getAsset, updateTalk } from './store'
import type { AssetData, Share } from './store'
import { TalkEditor } from './TalkEditor'
import { Avatar, Timeline } from './Timeline'
import type { Undoable } from './useUndo'

const VIEW_WINDOW = 'tc-presenter-talk-view'
export const localViewHash = (talkId: string) => `#talk-view=${talkId}`

interface TalkScreenProps { talk: Talk; share: Share | undefined; onBack: () => void; offerUndo: (action: Undoable) => void; onError: (error: unknown) => void }

export function TalkScreen({ talk, share, onBack, offerUndo, onError }: TalkScreenProps) {
  const [mode, setMode] = useState<'edit' | 'tool' | 'stage'>('edit')
  const view = useMemo(() => toPublic(talk), [talk])
  const prepared = preparedItems(talk)
  const ended = talk.phase.status === 'ended'

  async function change(edit: (talk: Talk) => Talk, files?: AssetData[]): Promise<boolean> {
    try {
      await updateTalk(talk.id, edit, files)
      return true
    } catch (error) {
      onError(error)
      return false
    }
  }
  const steps: Steps = { onNext: () => { sendNext(talk.id).catch(onError) }, onPrevious: () => { takeBack(talk.id).catch(onError) } }
  const send = (id: string) => void change((current) => publishItem(current, id))
  const openWindow = () => { if (!window.open(audienceUrl(localViewHash(talk.id)), VIEW_WINDOW, 'popup,width=1280,height=720')) onError(new Error(t('present.stagePopupBlocked'))) }
  async function remove(item: TalkItem) {
    // The file goes with its last use, so keep it at hand for undoing.
    const blob = item.asset && await getAsset(item.asset.id).catch(() => undefined)
    if (!await change((current) => removeItem(current, item.id))) return
    offerUndo({
      label: t('chat.itemDeleted'),
      undo: () => void change((current) => restoreItem(current, item), item.asset && blob ? [{ asset: item.asset, blob }] : []),
    })
  }

  // A file that misses its target must not replace the app.
  useEffect(() => {
    const guard = (event: DragEvent) => { if (hasFiles(event)) event.preventDefault() }
    window.addEventListener('dragover', guard)
    window.addEventListener('drop', guard)
    return () => { window.removeEventListener('dragover', guard); window.removeEventListener('drop', guard) }
  }, [])

  const composer = (live: boolean) => !ended && <Composer live={live} onAdd={(items, files, publish) => change((current) => addItems(current, items, { publish }), files)} onError={onError} />

  if (mode === 'stage') return <Stage talk={talk} remaining={prepared.length} steps={steps} onExit={() => setMode('edit')} />
  if (mode === 'tool') return <PresenterTool talk={talk} steps={steps} onSend={send} onOpenWindow={openWindow} onExit={() => setMode('edit')}>{composer(true)}</PresenterTool>

  return (
    <div class="cp-talk">
      <header class="cp-bar">
        <button type="button" class="cp-icon" aria-label={t('chat.back')} title={t('chat.back')} onClick={onBack}><ArrowLeft size={18} /></button>
        <h2>{talk.meta.title || t('chat.untitled')}</h2>
        <span class={`cp-status cp-status--${talk.phase.status}`}>{t(`chat.status.${talk.phase.status}`)}</span>
        <span class="cp-spacer" />
        {!ended && <button type="button" class="cp-button cp-button--primary" onClick={() => { openWindow(); setMode('tool') }}><MonitorPlay size={16} aria-hidden="true" />{t('chat.tool')}</button>}
        <button type="button" class="cp-button" onClick={() => setMode('stage')}><Maximize size={16} aria-hidden="true" />{t('chat.stage')}</button>
        <button type="button" class="cp-button" onClick={() => { import('./exportHtml').then(({ exportHtml }) => exportHtml(view)).catch(onError) }}><Download size={16} aria-hidden="true" />{t('chat.export')}</button>
        {ended
          ? <button type="button" class="cp-button" onClick={() => void change((current) => setStatus(current, 'live'))}><Play size={16} aria-hidden="true" />{t('chat.resume')}</button>
          : <button type="button" class="cp-button" onClick={() => { void change((current) => setStatus(current, 'ended')) }}><Square size={16} aria-hidden="true" />{t('chat.end')}</button>}
      </header>
      <div class="cp-columns">
        <section class="cp-main">
          {ended
            ? <Timeline talk={view} empty={t('chat.timelineEmpty')} />
            : <TalkEditor talk={talk} change={change} onRemove={(item) => void remove(item)} onSend={send} onError={onError} />}
          {composer(false)}
        </section>
        <aside class="cp-side">
          <SharePanel talkId={talk.id} share={share} onError={onError} />
          <ProfilePanel talk={talk} change={change} onError={onError} />
        </aside>
      </div>
    </div>
  )
}

function SharePanel({ talkId, share, onError }: { talkId: string; share: Share | undefined; onError: (error: unknown) => void }) {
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

/** Keeps typing local until the field is left, instead of saving every key press. */
function TextSetting({ label, value, max, onSave }: { label: string; value: string; max: number; onSave: (value: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <label class="cp-field">{label}
      <input
        value={draft ?? value} maxLength={max}
        onInput={(event) => setDraft(event.currentTarget.value)}
        onChange={(event) => { const next = event.currentTarget.value.trim(); if (next !== value) onSave(next); setDraft(null) }}
      />
    </label>
  )
}

function ProfilePanel({ talk, change, onError }: { talk: Talk; change: (edit: (talk: Talk) => Talk, files?: AssetData[]) => Promise<boolean>; onError: (error: unknown) => void }) {
  const { title, name, image, showName, showImage } = talk.meta
  const picker = useRef<HTMLInputElement>(null)
  async function choose(file: File | undefined) {
    if (!file) return
    try {
      const made = await makeProfileImage(file)
      const data = await readFile(new Blob([new Uint8Array(made.bytes)], { type: made.mime }))
      await change((current) => setMeta(current, { image: data.asset, showImage: true }), [data])
    } catch (error) {
      onError(error)
    }
  }
  return (
    <section class="cp-panel">
      <h3>{t('chat.details')}</h3>
      <TextSetting label={t('chat.titleLabel')} value={title} max={MAX_TITLE} onSave={(next) => void change((current) => setMeta(current, { title: next }))} />
      <TextSetting label={t('chat.nameLabel')} value={name} max={MAX_NAME} onSave={(next) => void change((current) => setMeta(current, { name: next }))} />
      <div class="cp-row">
        <Avatar image={image} />
        <input ref={picker} type="file" hidden accept={IMAGE_TYPES.join(',')} onChange={(event) => { void choose(event.currentTarget.files?.[0]); event.currentTarget.value = '' }} />
        <button type="button" class="cp-button" onClick={() => picker.current?.click()}>{t('chat.chooseImage')}</button>
        {image && <button type="button" class="cp-icon" aria-label={t('chat.removeImage')} title={t('chat.removeImage')} onClick={() => void change((current) => setMeta(current, { image: null }))}><X size={16} /></button>}
      </div>
      <label class="cp-check"><input type="checkbox" checked={showName} onChange={(event) => { const next = event.currentTarget.checked; void change((current) => setMeta(current, { showName: next })) }} />{t('chat.showName')}</label>
      <label class="cp-check"><input type="checkbox" checked={showImage} onChange={(event) => { const next = event.currentTarget.checked; void change((current) => setMeta(current, { showImage: next })) }} />{t('chat.showImage')}</label>
    </section>
  )
}

/** Projector view on a single screen: the timeline, and keys to send what was prepared. */
function Stage({ talk, remaining, steps, onExit }: { talk: Talk; remaining: number; steps: Steps; onExit: () => void }) {
  const root = useRef<HTMLDivElement>(null)
  const view = useMemo(() => toPublic(talk), [talk])
  const exit = useRef(onExit)
  exit.current = onExit
  useSendKeys(talk.phase.status === 'ended' ? null : steps, onExit)

  useEffect(() => {
    const element = root.current!
    let entered = false
    element.focus()
    element.requestFullscreen?.().then(() => { entered = true }).catch(() => {})
    // Esc in fullscreen is handled by the browser and only reported this way.
    const onFullscreen = () => { if (entered && !document.fullscreenElement) exit.current() }
    document.addEventListener('fullscreenchange', onFullscreen)
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreen)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
  }, [])

  return (
    <div class="cp-stage" ref={root} tabIndex={-1}>
      <Timeline talk={view} empty={talk.meta.title} />
      <div class="cp-stage__bar">
        {talk.phase.status !== 'ended' && (
          <>
            <button type="button" class="cp-button" disabled={view.items.length === 0} onClick={steps.onPrevious}>{t('chat.takeBack')}</button>
            <button type="button" class="cp-button" disabled={remaining === 0} onClick={steps.onNext}>{t('chat.sendNextCount', { count: remaining })}</button>
          </>
        )}
        <button type="button" class="cp-icon" aria-label={t('common.close')} title={t('common.close')} onClick={onExit}><X size={18} /></button>
      </div>
    </div>
  )
}
