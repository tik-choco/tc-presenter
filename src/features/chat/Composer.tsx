import { Eye, ListPlus, Paperclip, Pencil, Send, X } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { t } from '../../i18n'
import { IMAGE_TYPES, MAX_ASSET_BYTES, MAX_TEXT, VIDEO_TYPES, assetId, kindForMime } from './model'
import type { Asset, NewItem, TalkItem } from './model'
import type { AssetData } from './store'
import { Markdown } from './Timeline'

export async function readFile(file: Blob): Promise<AssetData> {
  if (!kindForMime(file.type)) throw new Error(t('chat.fileUnsupported'))
  if (file.size > MAX_ASSET_BYTES) throw new Error(t('chat.fileTooLarge'))
  const bytes = new Uint8Array(await file.arrayBuffer())
  const asset: Asset = { id: await assetId(bytes), mime: file.type, size: bytes.length }
  return { asset, blob: new Blob([bytes], { type: file.type }) }
}

interface ComposerProps {
  editing: TalkItem | null
  onCancelEdit: () => void
  /** Each resolves to false when saving failed, which keeps the draft. */
  onSaveEdit: (id: string, text: string) => Promise<boolean>
  onAdd: (items: NewItem[], files: AssetData[], publish: boolean) => Promise<boolean>
  onError: (error: unknown) => void
}

export function Composer({ editing, onCancelEdit, onSaveEdit, onAdd, onError }: ComposerProps) {
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const draft = useRef('')
  const field = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)

  // Editing borrows the field; the unsent draft comes back afterwards.
  useEffect(() => {
    if (!editing) return
    setText((current) => { draft.current = current; return editing.text })
    setPreview(false)
    field.current?.focus()
    return () => setText(draft.current)
  }, [editing?.id])

  function attach(added: Iterable<File>) {
    const accepted: File[] = []
    for (const file of added) {
      if (!kindForMime(file.type)) onError(new Error(`${file.name}: ${t('chat.fileUnsupported')}`))
      else if (file.size > MAX_ASSET_BYTES) onError(new Error(`${file.name}: ${t('chat.fileTooLarge')}`))
      else accepted.push(file)
    }
    if (accepted.length) setFiles((current) => [...current, ...accepted])
  }

  async function submit(publish: boolean) {
    if (busy || (!text.trim() && (editing ? !editing.asset : files.length === 0))) return
    setBusy(true)
    try {
      if (editing) {
        await onSaveEdit(editing.id, text)
        return
      }
      const data = await Promise.all(files.map(readFile))
      const items: NewItem[] = data.length
        ? data.map(({ asset }, index) => ({ kind: kindForMime(asset.mime)!, text: index === 0 ? text : '', asset }))
        : [{ kind: 'markdown', text, asset: null }]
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
    <form
      class="cp-composer"
      onSubmit={(event) => { event.preventDefault(); void submit(true) }}
      onDragOver={(event) => { if (!editing && event.dataTransfer?.types.includes('Files')) event.preventDefault() }}
      onDrop={(event) => {
        if (editing || !event.dataTransfer?.files.length) return
        event.preventDefault()
        attach(event.dataTransfer.files)
      }}
    >
      {editing && (
        <p class="cp-note"><Pencil size={14} aria-hidden="true" />{t('chat.editing')}
          <button type="button" class="cp-button" onClick={onCancelEdit}>{t('common.cancel')}</button>
        </p>
      )}
      {!editing && files.length > 0 && (
        <ul class="cp-files">
          {files.map((file, index) => (
            <li key={index}>{file.name}
              <button type="button" class="cp-icon" aria-label={t('chat.removeFile', { name: file.name })} onClick={() => setFiles(files.filter((_, at) => at !== index))}><X size={14} /></button>
            </li>
          ))}
        </ul>
      )}
      {preview
        ? <div class="cp-preview"><Markdown text={text} /></div>
        : (
          <textarea
            ref={field}
            value={text}
            rows={3}
            maxLength={MAX_TEXT}
            placeholder={!editing && files.length ? t('chat.captionPlaceholder') : t('chat.placeholder')}
            aria-label={t('chat.placeholder')}
            onInput={(event) => setText(event.currentTarget.value)}
            onPaste={(event) => {
              if (editing || !event.clipboardData?.files.length) return
              event.preventDefault()
              attach(event.clipboardData.files)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
                event.preventDefault()
                void submit(true)
              }
            }}
          />
        )}
      <div class="cp-composer__bar">
        {!editing && (
          <>
            <input
              ref={picker} type="file" hidden multiple accept={[...IMAGE_TYPES, ...VIDEO_TYPES].join(',')}
              onChange={(event) => { attach(event.currentTarget.files ?? []); event.currentTarget.value = '' }}
            />
            <button type="button" class="cp-icon" title={t('chat.attach')} aria-label={t('chat.attach')} onClick={() => picker.current?.click()}><Paperclip size={18} /></button>
          </>
        )}
        <button type="button" class="cp-icon" title={t('chat.preview')} aria-label={t('chat.preview')} aria-pressed={preview} onClick={() => setPreview(!preview)}><Eye size={18} /></button>
        <span class="cp-spacer" />
        {editing
          ? <button type="submit" class="cp-button cp-button--primary" disabled={busy}>{t('common.save')}</button>
          : (
            <>
              <button type="button" class="cp-button" disabled={busy} onClick={() => void submit(false)}><ListPlus size={16} aria-hidden="true" />{t('chat.prepare')}</button>
              <button type="submit" class="cp-button cp-button--primary" disabled={busy} title="Ctrl/⌘ + Enter"><Send size={16} aria-hidden="true" />{t('chat.sendNow')}</button>
            </>
          )}
      </div>
    </form>
  )
}
