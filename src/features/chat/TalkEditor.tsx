// The whole talk as one list: what was sent, then what is prepared. Click a
// message to edit it in place, drag to reorder, drop files where they belong.
import { ArrowDown, ArrowUp, GripVertical, MoveDiagonal2, Pencil, Plus, RotateCcw, Send, Trash2 } from 'lucide-preact'
import { Fragment } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { t } from '../../i18n'
import { hasFiles } from './Composer'
import { readFile } from './files'
import { splitMarkdown } from './markdown'
import { MAX_TEXT, addItems, clampSize, editItem, mediaItem, moveItem, preparedItems, publishedItems, resizeItem, sizeStyle, textItem } from './model'
import type { ItemSize, Talk, TalkItem } from './model'
import type { AssetData } from './store'
import { ItemContent } from './Timeline'

interface FieldProps { initial: string; label: string; onSave: (text: string) => void; onCancel: () => void; onFiles: (files: FileList) => void }

/** Saves when left or with Ctrl/⌘+Enter; Esc discards. */
function InlineField({ initial, label, onSave, onCancel, onFiles }: FieldProps) {
  const field = useRef<HTMLTextAreaElement>(null)
  const finished = useRef(false)
  const finish = (save: boolean) => {
    if (finished.current) return
    finished.current = true
    if (save && field.current!.value !== initial) onSave(field.current!.value)
    else onCancel()
  }
  const fit = () => {
    const element = field.current!
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight + 2}px`
  }
  useLayoutEffect(() => {
    fit()
    field.current!.focus()
    field.current!.setSelectionRange(initial.length, initial.length)
  }, [])
  return (
    <div class="cp-inline">
      <textarea
        ref={field} defaultValue={initial} maxLength={MAX_TEXT} aria-label={label} placeholder={label} rows={1}
        onInput={fit}
        onBlur={() => finish(true)}
        onPaste={(event) => {
          if (!event.clipboardData?.files.length) return
          event.preventDefault()
          onFiles(event.clipboardData.files)
        }}
        onKeyDown={(event) => {
          if (event.isComposing) return
          if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
            event.preventDefault()
            finish(event.key === 'Enter')
          }
        }}
      />
      <p class="cp-hint">{t('chat.inlineHint')}</p>
    </div>
  )
}

const KEY_STEPS: Record<string, [width: number, height: number]> = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

interface ResizeHandleProps { media: boolean; onPreview: (size: ItemSize | null) => void; onResize: (size: ItemSize) => void }

/** Corner of a message's frame: drag it, or use the arrow keys. Media keep their proportions, so only their width changes. */
function ResizeHandle({ media, onPreview, onResize }: ResizeHandleProps) {
  const drag = useRef<{ x: number; y: number; width: number; height: number; size: ItemSize | null } | null>(null)

  /** Turns pixels into a size; a height the content reaches by itself is not kept. */
  function measure(handle: HTMLElement, width: number, height: number): ItemSize {
    const frame = handle.parentElement!
    const style = getComputedStyle(frame)
    const content = (frame.firstElementChild as HTMLElement).offsetHeight + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + 2
    return clampSize({ width: (width / frame.parentElement!.clientWidth) * 100, height: media || height <= content + 4 ? 0 : height / parseFloat(style.fontSize) })
  }
  function finish(save: boolean) {
    const size = drag.current?.size
    drag.current = null
    if (save && size) onResize(size)
    else onPreview(null)
  }

  return (
    <button
      type="button" class="cp-resize" aria-label={t('chat.resize')} title={t('chat.resize')}
      // Otherwise the browser may start dragging the image in the frame instead.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        const { offsetWidth: width, offsetHeight: height } = event.currentTarget.parentElement!
        drag.current = { x: event.clientX, y: event.clientY, width, height, size: null }
      }}
      onPointerMove={(event) => {
        const start = drag.current
        if (!start || (!start.size && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 3)) return
        start.size = measure(event.currentTarget, start.width + event.clientX - start.x, start.height + event.clientY - start.y)
        onPreview(start.size)
      }}
      onPointerUp={() => finish(true)}
      onPointerCancel={() => finish(false)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && drag.current) finish(false)
        const step = KEY_STEPS[event.key]
        if (!step) return
        event.preventDefault()
        const frame = event.currentTarget.parentElement!
        const em = parseFloat(getComputedStyle(frame).fontSize)
        onResize(measure(event.currentTarget, frame.offsetWidth + (step[0] / 100) * frame.parentElement!.clientWidth, frame.offsetHeight + step[1] * em))
      }}
    ><MoveDiagonal2 size={16} aria-hidden="true" /></button>
  )
}

interface TalkEditorProps {
  talk: Talk
  change: (edit: (talk: Talk) => Talk, files?: AssetData[]) => Promise<boolean>
  onRemove: (item: TalkItem) => void
  onSend: (id: string) => void
  onError: (error: unknown) => void
}

const ITEM_TYPE = 'application/x-tc-presenter-item'
const END = 'end'

export function TalkEditor({ talk, change, onRemove, onSend, onError }: TalkEditorProps) {
  const sent = publishedItems(talk)
  const prepared = preparedItems(talk)
  const list = useRef<HTMLDivElement>(null)
  const [editing, setEditing] = useState<string | null>(null)
  /** Where a new message is being written: the id of the item before which it goes, or END. */
  const [inserting, setInserting] = useState<string | null>(null)
  const [resizing, setResizing] = useState<{ id: string; size: ItemSize } | null>(null)
  const [dropAt, setDropAt] = useState<string | null>(null)
  const beforeId = (place: string) => (place === END ? null : place)

  const last = prepared.at(-1)?.id
  const previousLast = useRef(last)
  useEffect(() => {
    // Show what was just added at the end; leave the view alone otherwise.
    if (last && last !== previousLast.current && talk.items.find(({ id }) => id === last)!.updatedAt > Date.now() - 2_000) list.current!.scrollTo({ top: list.current!.scrollHeight })
    previousLast.current = last
  }, [last])

  async function insertFiles(files: Iterable<File>, place: string) {
    try {
      const data = await Promise.all([...files].map(readFile))
      await change((current) => addItems(current, data.map((file) => mediaItem(file)), { beforeId: beforeId(place) }), data)
    } catch (error) {
      onError(error)
    }
  }

  function placeAt(y: number): string {
    for (const row of list.current!.querySelectorAll<HTMLElement>('[data-prepared]')) {
      const box = row.getBoundingClientRect()
      if (y < box.top + box.height / 2) return row.dataset.prepared!
    }
    return END
  }
  const accepts = (event: DragEvent) => hasFiles(event) || !!event.dataTransfer?.types.includes(ITEM_TYPE)

  async function resize(id: string, size: ItemSize) {
    // Keeps showing the new size until it is saved.
    const shown = { id, size }
    setResizing(shown)
    await change((current) => resizeItem(current, id, size))
    setResizing((current) => (current === shown ? null : current))
  }

  const row = (item: TalkItem, index: number) => {
    const queued = item.publishedAt === null
    const after = prepared[index + 1]?.id ?? END
    const size = resizing?.id === item.id ? resizing.size : item.size
    return (
      <div class="cp-row-item" key={item.id} data-prepared={queued ? item.id : undefined}>
        {queued
          ? (
            <span
              class="cp-grip" draggable title={t('chat.drag')} aria-hidden="true"
              onDragStart={(event) => {
                event.dataTransfer!.setData(ITEM_TYPE, item.id)
                event.dataTransfer!.effectAllowed = 'move'
                event.dataTransfer!.setDragImage(event.currentTarget.parentElement!, 12, 12)
              }}
            ><GripVertical size={18} /></span>
          )
          : <span class="cp-grip" />}
        <div class="cp-row-item__track">
          <div class={`ct-bubble cp-row-item__body${size ? ' is-sized' : ''}${editing === item.id ? ' is-editing' : ''}`} style={sizeStyle(size)}>
            {editing === item.id
              ? (
                <div>
                  {item.asset && <ItemContent kind={item.kind} text="" asset={item.asset} />}
                  <InlineField
                    initial={item.text} label={item.asset ? t('chat.captionPlaceholder') : t('chat.placeholder')}
                    onCancel={() => setEditing(null)}
                    onSave={(text) => {
                      setEditing(null)
                      if (!text.trim() && !item.asset) onRemove(item)
                      else void change((current) => editItem(current, item.id, text))
                    }}
                    onFiles={(files) => void insertFiles(files, queued ? after : prepared[0]?.id ?? END)}
                  />
                </div>
              )
              : (
                <div
                  onClick={(event) => {
                    // Links, media controls and selecting text keep working.
                    if ((event.target as HTMLElement).closest('a, video') || window.getSelection()?.toString()) return
                    setEditing(item.id)
                  }}
                >
                  <ItemContent kind={item.kind} text={item.text} asset={item.asset} />
                  {item.asset && !item.text && <p class="cp-hint">{t('chat.captionPlaceholder')}</p>}
                </div>
              )}
            {editing !== item.id && <ResizeHandle media={item.asset !== null} onPreview={(next) => setResizing(next && { id: item.id, size: next })} onResize={(next) => void resize(item.id, next)} />}
          </div>
        </div>
        <div class="cp-row-item__actions">
          {item.size && <button type="button" class="cp-icon" aria-label={t('chat.resizeReset')} title={t('chat.resizeReset')} onClick={() => void change((current) => resizeItem(current, item.id, null))}><RotateCcw size={16} /></button>}
          <button type="button" class="cp-icon" aria-label={t('chat.edit')} title={t('chat.edit')} onClick={() => setEditing(item.id)}><Pencil size={16} /></button>
          {queued && (
            <>
              <button type="button" class="cp-icon" aria-label={t('chat.insertBelow')} title={t('chat.insertBelow')} onClick={() => setInserting(after)}><Plus size={16} /></button>
              <button type="button" class="cp-icon" disabled={index === 0} aria-label={t('chat.moveUp')} title={t('chat.moveUp')} onClick={() => void change((current) => moveItem(current, item.id, prepared[index - 1].id))}><ArrowUp size={16} /></button>
              <button type="button" class="cp-icon" disabled={after === END} aria-label={t('chat.moveDown')} title={t('chat.moveDown')} onClick={() => void change((current) => moveItem(current, item.id, prepared[index + 2]?.id ?? null))}><ArrowDown size={16} /></button>
              <button type="button" class="cp-icon" aria-label={t('chat.sendThis')} title={t('chat.sendThis')} onClick={() => onSend(item.id)}><Send size={16} /></button>
            </>
          )}
          <button type="button" class="cp-icon" aria-label={t('common.delete')} title={t('common.delete')} onClick={() => onRemove(item)}><Trash2 size={16} /></button>
        </div>
      </div>
    )
  }

  const gap = (place: string) => (
    <>
      {dropAt === place && <div class="cp-drop-line" />}
      {inserting === place && (
        <div class="cp-row-item"><span class="cp-grip" />
          <div class="cp-row-item__track"><div class="ct-bubble cp-row-item__body is-editing">
            <InlineField
              initial="" label={t('chat.placeholder')} onCancel={() => setInserting(null)}
              onSave={(text) => { setInserting(null); void change((current) => addItems(current, splitMarkdown(text).map(textItem), { beforeId: beforeId(place) })) }}
              onFiles={(files) => void insertFiles(files, place)}
            />
          </div></div>
        </div>
      )}
    </>
  )

  return (
    <div
      class={`cp-editor${dropAt ? ' is-dropping' : ''}`} ref={list}
      onDragOver={(event) => {
        if (!accepts(event)) return
        event.preventDefault()
        setDropAt(placeAt(event.clientY))
      }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropAt(null) }}
      onDrop={(event) => {
        if (!accepts(event)) return
        event.preventDefault()
        const place = placeAt(event.clientY)
        const id = event.dataTransfer!.getData(ITEM_TYPE)
        setDropAt(null)
        if (id) void change((current) => moveItem(current, id, beforeId(place)))
        else void insertFiles(event.dataTransfer!.files, place)
      }}
    >
      {sent.length > 0 && <h3>{t('chat.sentHeading', { count: sent.length })}</h3>}
      {sent.map(row)}
      {sent.length > 0 && <h3>{t('chat.prepared', { count: prepared.length })}</h3>}
      {prepared.map((item, index) => <Fragment key={item.id}>{gap(item.id)}{row(item, index)}</Fragment>)}
      {gap(END)}
      <p class="cp-drop-hint">{t('chat.dropHint')}</p>
    </div>
  )
}
