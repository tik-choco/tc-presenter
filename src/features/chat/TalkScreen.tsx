import { makeProfileImage } from '@tik-choco/mistseed/profile/image'
import { ArrowDown, ArrowLeft, ArrowUp, Copy, Download, ExternalLink, Maximize, Pencil, Play, Send, Square, Trash2, X } from 'lucide-preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { t } from '../../i18n'
import { Composer, readFile } from './Composer'
import { IMAGE_TYPES, MAX_NAME, MAX_TITLE, addItems, editItem, linkHash, moveItem, preparedItems, publishItem, removeItem, setMeta, setStatus, toPublic } from './model'
import type { Talk } from './model'
import { audienceUrl, shareStatus, startSharing, stopSharing, subscribeShareStatus } from './share'
import { updateTalk } from './store'
import type { AssetData, Share } from './store'
import { Avatar, ItemContent, Timeline } from './Timeline'

const VIEW_WINDOW = 'tc-presenter-talk-view'
export const localViewHash = (talkId: string) => `#talk-view=${talkId}`

interface TalkScreenProps { talk: Talk; share: Share | undefined; onBack: () => void; onError: (error: unknown) => void }

export function TalkScreen({ talk, share, onBack, onError }: TalkScreenProps) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [stage, setStage] = useState(false)
  const view = useMemo(() => toPublic(talk), [talk])
  const prepared = preparedItems(talk)
  const ended = talk.phase.status === 'ended'
  const editing = talk.items.find((item) => item.id === editingId) ?? null

  async function change(edit: (talk: Talk) => Talk, files?: AssetData[]): Promise<boolean> {
    try {
      await updateTalk(talk.id, edit, files)
      return true
    } catch (error) {
      onError(error)
      return false
    }
  }
  /** Reads the queue inside the transaction, so quick presses send successive items. */
  const sendNext = () => void change((current) => {
    const next = current.phase.status === 'ended' ? undefined : preparedItems(current)[0]
    return next ? publishItem(current, next.id) : current
  })
  const remove = (id: string) => { if (window.confirm(t('chat.deleteItemConfirm'))) void change((current) => removeItem(current, id)) }

  const itemActions = (id: string) => (
    <span class="cp-actions">
      <button type="button" class="cp-icon" aria-label={t('chat.edit')} title={t('chat.edit')} onClick={() => setEditingId(id)}><Pencil size={14} /></button>
      <button type="button" class="cp-icon" aria-label={t('common.delete')} title={t('common.delete')} onClick={() => remove(id)}><Trash2 size={14} /></button>
    </span>
  )

  if (stage) return <Stage talk={talk} remaining={prepared.length} onNext={sendNext} onExit={() => setStage(false)} />

  return (
    <div class="cp-talk">
      <header class="cp-bar">
        <button type="button" class="cp-icon" aria-label={t('chat.back')} title={t('chat.back')} onClick={onBack}><ArrowLeft size={18} /></button>
        <h2>{talk.meta.title || t('chat.untitled')}</h2>
        <span class={`cp-status cp-status--${talk.phase.status}`}>{t(`chat.status.${talk.phase.status}`)}</span>
        <span class="cp-spacer" />
        <button type="button" class="cp-button" onClick={() => setStage(true)}><Maximize size={16} aria-hidden="true" />{t('chat.stage')}</button>
        <button type="button" class="cp-button" onClick={() => window.open(audienceUrl(localViewHash(talk.id)), VIEW_WINDOW)}><ExternalLink size={16} aria-hidden="true" />{t('chat.viewWindow')}</button>
        <button type="button" class="cp-button" onClick={() => { import('./exportHtml').then(({ exportHtml }) => exportHtml(view)).catch(onError) }}><Download size={16} aria-hidden="true" />{t('chat.export')}</button>
        {ended
          ? <button type="button" class="cp-button" onClick={() => void change((current) => setStatus(current, 'live'))}><Play size={16} aria-hidden="true" />{t('chat.resume')}</button>
          : <button type="button" class="cp-button" onClick={() => { if (window.confirm(t('chat.endConfirm'))) { setEditingId(null); void change((current) => setStatus(current, 'ended')) } }}><Square size={16} aria-hidden="true" />{t('chat.end')}</button>}
      </header>
      <div class="cp-columns">
        <section class="cp-main">
          <Timeline key={talk.id} talk={view} actions={ended ? undefined : itemActions} empty={t('chat.timelineEmpty')} />
          {!ended && (
            <Composer
              editing={editing}
              onCancelEdit={() => setEditingId(null)}
              onSaveEdit={async (id, text) => {
                const saved = await change((current) => editItem(current, id, text))
                if (saved) setEditingId(null)
                return saved
              }}
              onAdd={(items, files, publish) => change((current) => addItems(current, items, publish), files)}
              onError={onError}
            />
          )}
        </section>
        <aside class="cp-side">
          {!ended && (
            <section class="cp-panel">
              <h3>{t('chat.prepared', { count: prepared.length })}</h3>
              <button type="button" class="cp-button cp-button--primary cp-next" disabled={prepared.length === 0} onClick={sendNext}><Send size={18} aria-hidden="true" />{t('chat.sendNext')}</button>
              {prepared.length === 0 && <p class="cp-hint">{t('chat.preparedEmpty')}</p>}
              <ol class="cp-prepared">
                {prepared.map((item, index) => (
                  <li key={item.id}>
                    <div class="cp-prepared__body"><ItemContent kind={item.kind} text={item.text} asset={item.asset} /></div>
                    <div class="cp-prepared__actions">
                      <button type="button" class="cp-icon" disabled={index === 0} aria-label={t('chat.moveUp')} title={t('chat.moveUp')} onClick={() => void change((current) => moveItem(current, item.id, -1))}><ArrowUp size={14} /></button>
                      <button type="button" class="cp-icon" disabled={index === prepared.length - 1} aria-label={t('chat.moveDown')} title={t('chat.moveDown')} onClick={() => void change((current) => moveItem(current, item.id, 1))}><ArrowDown size={14} /></button>
                      {itemActions(item.id)}
                      <span class="cp-spacer" />
                      <button type="button" class="cp-button" onClick={() => void change((current) => publishItem(current, item.id))}>{t('chat.sendThis')}</button>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}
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

const NEXT_KEYS = [' ', 'Enter', 'ArrowRight', 'PageDown']

/** Projector view on a single screen: the timeline, and keys to send what was prepared. */
function Stage({ talk, remaining, onNext, onExit }: { talk: Talk; remaining: number; onNext: () => void; onExit: () => void }) {
  const root = useRef<HTMLDivElement>(null)
  const view = useMemo(() => toPublic(talk), [talk])
  const handlers = useRef({ onNext, onExit })
  handlers.current = { onNext, onExit }

  useEffect(() => {
    const element = root.current!
    let entered = false
    element.focus()
    element.requestFullscreen?.().then(() => { entered = true }).catch(() => {})
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { handlers.current.onExit(); return }
      if (!NEXT_KEYS.includes(event.key) || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
      if ((event.target as HTMLElement).closest('button, a, video, input, textarea')) return
      event.preventDefault()
      handlers.current.onNext()
    }
    // Esc in fullscreen is handled by the browser and only reported this way.
    const onFullscreen = () => { if (entered && !document.fullscreenElement) handlers.current.onExit() }
    window.addEventListener('keydown', onKey)
    document.addEventListener('fullscreenchange', onFullscreen)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('fullscreenchange', onFullscreen)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
  }, [])

  return (
    <div class="cp-stage" ref={root} tabIndex={-1}>
      <Timeline talk={view} empty={talk.meta.title} />
      <div class="cp-stage__bar">
        {talk.phase.status !== 'ended' && <button type="button" class="cp-button" disabled={remaining === 0} onClick={onNext}>{t('chat.sendNextCount', { count: remaining })}</button>}
        <button type="button" class="cp-icon" aria-label={t('common.close')} title={t('common.close')} onClick={onExit}><X size={18} /></button>
      </div>
    </div>
  )
}
