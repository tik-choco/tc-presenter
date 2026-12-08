import { Eye, ListPlus, Paperclip, Send, X } from 'lucide-preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { t } from '../../i18n'
import { splitMarkdown } from './markdown'
import { IMAGE_TYPES, MAX_ASSET_BYTES, MAX_TEXT, VIDEO_TYPES, assetId, kindForMime } from './model'
import type { Asset, NewItem } from './model'
import type { AssetData } from './store'
import { Markdown } from './Timeline'

export async function readFile(file: Blob): Promise<AssetData> {
  const name = file instanceof File && file.name ? `${file.name}: ` : ''
  if (!kindForMime(file.type)) throw new Error(name + t('chat.fileUnsupported'))
  if (file.size > MAX_ASSET_BYTES) throw new Error(name + t('chat.fileTooLarge'))
  const bytes = new Uint8Array(await file.arrayBuffer())
  const asset: Asset = { id: await assetId(bytes), mime: file.type, size: bytes.length }
  return { asset, blob: new Blob([bytes], { type: file.type }) }
}

export const textItem = (text: string): NewItem => ({ kind: 'markdown', text, asset: null })
export const mediaItem = ({ asset }: AssetData, text = ''): NewItem => ({ kind: kindForMime(asset.mime)!, text, asset })
export const hasFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files')

interface ComposerProps {
  /** While presenting, the main action sends immediately instead of preparing. */
  live: boolean
  /** Resolves to false when saving failed, which keeps the draft. */
  onAdd: (items: NewItem[], files: AssetData[], publish: boolean) => Promise<boolean>
  onError: (error: unknown) => void
}

export function Composer({ live, onAdd, onError }: ComposerProps) {
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [split, setSplit] = useState(true)
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  // With files, the text is the caption of the first one.
  const messages = useMemo(() => (split && !files.length ? splitMarkdown(text) : text.trim() ? [text] : []), [split, text, files.length])
  const count = files.length || messages.length

  function attach(added: Iterable<File>) {
    const accepted = [...added].filter((file) => {
      const problem = !kindForMime(file.type) ? 'chat.fileUnsupported' : file.size > MAX_ASSET_BYTES ? 'chat.fileTooLarge' : null
      if (problem) onError(new Error(`${file.name}: ${t(problem)}`))
      return !problem
    })
    setFiles((current) => [...current, ...accepted])
  }

  // Files dropped anywhere that has no better place for them end up here.
  useEffect(() => {
    const drop = (event: DragEvent) => { if (!event.defaultPrevented && hasFiles(event)) { event.preventDefault(); attach(event.dataTransfer!.files) } }
    // On the document, so that it runs before TalkScreen's guard on the window.
    document.addEventListener('drop', drop)
    return () => document.removeEventListener('drop', drop)
  }, [])

  async function submit(publish: boolean) {
    if (busy || count === 0) return
    setBusy(true)
    try {
      const data = await Promise.all(files.map(readFile))
      const items = data.length ? data.map((file, index) => mediaItem(file, index === 0 ? text : '')) : messages.map(textItem)
      if (await onAdd(items, data, publish)) {
        setText('')
        setFiles([])
        setPreview(false)
      }
    } catch (error) {
      onError(error)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form class="cp-composer" onSubmit={(event) => { event.preventDefault(); void submit(live) }}>
      {files.length > 0 && (
        <ul class="cp-files">
          {files.map((file, index) => (
            <li key={index}>{file.name}
              <button type="button" class="cp-icon" aria-label={t('chat.removeFile', { name: file.name })} onClick={() => setFiles(files.filter((_, at) => at !== index))}><X size={14} /></button>
            </li>
          ))}
        </ul>
      )}
      {preview
        ? <div class="cp-preview">{messages.map((message, index) => <div class="ct-bubble" key={index}><Markdown text={message} /></div>)}</div>
        : (
          <textarea
            value={text} rows={live ? 2 : 4} maxLength={MAX_TEXT}
            placeholder={files.length ? t('chat.captionPlaceholder') : t(live ? 'chat.placeholder' : 'chat.scriptPlaceholder')}
            aria-label={t('chat.placeholder')}
            onInput={(event) => setText(event.currentTarget.value)}
            onPaste={(event) => {
              if (!event.clipboardData?.files.length) return
              event.preventDefault()
              attach(event.clipboardData.files)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
                event.preventDefault()
                void submit(live)
              }
            }}
          />
        )}
      <div class="cp-composer__bar">
        <input
          ref={picker} type="file" hidden multiple accept={[...IMAGE_TYPES, ...VIDEO_TYPES].join(',')}
          onChange={(event) => { attach(event.currentTarget.files ?? []); event.currentTarget.value = '' }}
        />
        <button type="button" class="cp-icon" title={t('chat.attach')} aria-label={t('chat.attach')} onClick={() => picker.current?.click()}><Paperclip size={18} /></button>
        <button type="button" class="cp-icon" title={t('chat.preview')} aria-label={t('chat.preview')} aria-pressed={preview} onClick={() => setPreview(!preview)}><Eye size={18} /></button>
        <label class="cp-check" title={t('chat.splitHint')}><input type="checkbox" checked={split} onChange={(event) => setSplit(event.currentTarget.checked)} />{t('chat.split')}</label>
        <span class="cp-spacer" />
        <button type={live ? 'button' : 'submit'} class={`cp-button${live ? '' : ' cp-button--primary'}`} disabled={busy || count === 0} onClick={live ? () => void submit(false) : undefined} title={live ? undefined : 'Ctrl/⌘ + Enter'}>
          <ListPlus size={16} aria-hidden="true" />{count > 1 ? t('chat.prepareCount', { count }) : t('chat.prepare')}
        </button>
        {live && <button type="submit" class="cp-button cp-button--primary" disabled={busy || count === 0} title="Ctrl/⌘ + Enter"><Send size={16} aria-hidden="true" />{t('chat.sendNow')}</button>}
      </div>
    </form>
  )
}
