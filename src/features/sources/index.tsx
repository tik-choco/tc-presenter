// Wave2 C owns this feature: sources ingestion (manual entry, subscribing to
// the shared bus `note-article` topic — see
// notes-tc-news.md §3(b) — and subscribing to tc-note's `note-doc-index`
// topic — see lib/noteDocIndex.ts and notes-tc-note.md) into
// `SourceMaterial[]`.
//
// Contract (types.ts): default-export a Preact component accepting
// `SourcesTabProps { sources, onSourcesChange }`. app.tsx owns the actual
// state array and lazy-imports this module; this component reads/writes it
// only through the two props, so app.tsx never has to know how sources are
// produced internally. Since app.tsx doesn't persist that array itself, this
// component is also responsible for bootstrapping it from sourceStore.ts on
// first mount and keeping sourceStore.ts in sync on every change.
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { JSX } from 'preact'
import { Switch } from '@tik-choco/mistai/preact'
import '@tik-choco/mistai/ui.css'
import './sources.css'
import { t, type TranslationKey } from '../../i18n'
import { createSharedBus, type SharedRecord } from '@tik-choco/mistseed/bus'
import { NOTE_DOC_INDEX_TOPIC, parseNoteDocEntries, resolveNoteDocBody, type NoteDocIndexEntry } from '../../lib/noteDocIndex'
import type { SourceMaterial, SourceMaterialOrigin, SourcesTabProps } from '../../types'
import { loadSources, saveSources } from './sourceStore'
import { sourceMaterialFromNoteArticle } from './newsArticleAdapter'
import { sourceMaterialFromNoteDocEntry } from './noteDocAdapter'
import {
  loadGlobalArticlesOptIn,
  saveGlobalArticlesOptIn,
  startGlobalArticlesSubscription,
  type GlobalArticlesConnectionState,
} from './globalArticlesOptIn'

const NOTE_ARTICLE_TOPIC = 'note-article'

const { read: readShared, subscribe: subscribeShared } = createSharedBus('tc-presenter')

// Feeds (tc-news sharedBus, tc-note doc index, tc-global-articles P2P) can
// auto-ingest sources with no user action, up to sourceStore.ts's MAX_SOURCES
// (300) cap. Rendering all of them as full SourceCards with no filtering or
// paging would be unusable at that scale, so the list below is paged and
// searchable/filterable by origin.
const SOURCE_PAGE_SIZE = 30

const SOURCE_ORIGINS: SourceMaterialOrigin[] = ['manual', 'tc-news', 'tc-note', 'tc-papers', 'url', 'file']

function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {
    // fall through
  }
  return `src-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString()
  } catch {
    return iso
  }
}

type ManualMode = 'text' | 'url' | 'markdown'

/** Opens the Editor's new-deck form with the given source pre-selected, via
 * app.tsx's decoupled `tc-presenter:navigate` event. */
function continueToEditor(sourceId: string) {
  window.dispatchEvent(
    new CustomEvent('tc-presenter:navigate', { detail: { tab: 'editor', selectSourceIds: [sourceId] } }),
  )
}

interface SourceCardProps {
  source: SourceMaterial
  onDelete: (id: string) => void
}

function SourceCard({ source, onDelete }: SourceCardProps) {
  const [expanded, setExpanded] = useState(false)
  const originKey = `sources.origin.${source.origin}` as const

  return (
    <div class="src-card">
      <div class="src-card__top">
        <span class={`src-badge src-badge--${source.origin}`}>{t(originKey)}</span>
        <span class="src-card__title">{source.title}</span>
      </div>
      <div class="src-card__meta">{t('sources.list.addedAt', { date: formatDate(source.addedAt) })}</div>
      {source.excerpt && <p class="src-card__excerpt">{source.excerpt}</p>}
      {expanded && <div class="src-card__body">{source.body}</div>}
      {source.sourceLinks && source.sourceLinks.length > 0 && (
        <div class="src-card__links">
          <strong>{t('sources.list.links')}:</strong>
          {source.sourceLinks.map((link) => (
            <a key={link.url} href={link.url} target="_blank" rel="noreferrer">
              {link.title}
            </a>
          ))}
        </div>
      )}
      <div class="src-card__actions">
        <button type="button" class="src-btn" onClick={() => setExpanded((v) => !v)}>
          {expanded ? t('sources.list.collapse') : t('sources.list.viewFull')}
        </button>
        <button type="button" class="src-btn src-btn--danger" onClick={() => onDelete(source.id)}>
          {t('sources.list.delete')}
        </button>
      </div>
    </div>
  )
}

function focusManualTitle(behavior: ScrollBehavior) {
  const input = document.getElementById('src-add-title')
  input?.scrollIntoView({ behavior, block: 'center' })
  input?.focus({ preventScroll: true })
}

interface ManualAddFormProps {
  onAdd: (source: SourceMaterial) => void
}

function ManualAddForm({ onAdd }: ManualAddFormProps) {
  const [mode, setMode] = useState<ManualMode>('text')
  const [title, setTitle] = useState('')
  const [url, setUrl] = useState('')
  const [body, setBody] = useState('')
  const [error, setError] = useState<TranslationKey | null>(null)
  // The source most recently saved from this form, so the user can carry it
  // straight into the Editor (pre-selected) instead of hunting for the tab.
  const [saved, setSaved] = useState<SourceMaterial | null>(null)

  const bodyPlaceholder =
    mode === 'url'
      ? t('sources.addManual.bodyPlaceholderUrl')
      : mode === 'markdown'
        ? t('sources.addManual.bodyPlaceholderMarkdown')
        : t('sources.addManual.bodyPlaceholderText')

  function handleSubmit(event: JSX.TargetedEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!title.trim()) {
      setError('sources.addManual.error.missingTitle')
      return
    }
    if (!body.trim()) {
      setError('sources.addManual.error.missingBody')
      return
    }
    if (mode === 'url' && !url.trim()) {
      setError('sources.addManual.error.missingUrl')
      return
    }

    if (mode === 'url' && !URL.canParse(url.trim())) {
      setError('sources.addManual.error.invalidUrl')
      return
    }

    const origin: SourceMaterialOrigin = mode === 'url' ? 'url' : 'manual'
    const material: SourceMaterial = {
      id: newId(),
      title: title.trim(),
      body: body.trim(),
      origin,
      addedAt: new Date().toISOString(),
    }
    if (mode === 'url' && url.trim()) material.sourceUrl = url.trim()

    onAdd(material)
    setSaved(material)
    setTitle('')
    setUrl('')
    setBody('')
    setError(null)
  }

  return (
    <form class="src-panel" noValidate onSubmit={handleSubmit}>
      <div class="src-panel__header">
        <span class="src-panel__title">{t('sources.addManual.title')}</span>
      </div>

      <div class="src-mode-tabs" role="tablist">
        {(['text', 'url', 'markdown'] as ManualMode[]).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            class={`src-mode-tabs__item${mode === m ? ' is-active' : ''}`}
            onClick={() => setMode(m)}
          >
            {t(`sources.addManual.mode.${m}`)}
          </button>
        ))}
      </div>

      <div class="src-field">
        <label for="src-add-title">{t('sources.addManual.titleLabel')}</label>
        <input
          id="src-add-title"
          type="text"
          value={title}
          placeholder={t('sources.addManual.titlePlaceholder')}
          onInput={(e) => setTitle(e.currentTarget.value)}
        />
      </div>

      {mode === 'url' && (
        <div class="src-field">
          <label for="src-add-url">{t('sources.addManual.urlLabel')}</label>
          <input
            id="src-add-url"
            type="url"
            value={url}
            placeholder={t('sources.addManual.urlPlaceholder')}
            onInput={(e) => setUrl(e.currentTarget.value)}
          />
        </div>
      )}

      <div class="src-field">
        <label for="src-add-body">{t('sources.addManual.bodyLabel')}</label>
        <textarea
          id="src-add-body"
          rows={6}
          value={body}
          placeholder={bodyPlaceholder}
          onInput={(e) => setBody(e.currentTarget.value)}
        />
      </div>

      {error && <div class="src-field-error" role="alert">{t(error)}</div>}

      <button type="submit" class="src-btn src-btn--primary">
        {t('sources.addManual.submit')}
      </button>

      {saved && (
        <div class="src-saved" role="status">
          <p class="src-saved__text">{t('sources.addManual.saved', { title: saved.title })}</p>
          <button type="button" class="src-btn src-btn--primary" onClick={() => continueToEditor(saved.id)}>
            {t('sources.addManual.continueToEditor')}
          </button>
        </div>
      )}
    </form>
  )
}

interface GlobalArticlesOptInProps {
  onIngest: (material: SourceMaterial) => void
}

function GlobalArticlesOptIn({ onIngest }: GlobalArticlesOptInProps) {
  const [enabled, setEnabled] = useState(loadGlobalArticlesOptIn)
  const [connection, setConnection] = useState<GlobalArticlesConnectionState | null>(null)
  const [receivedCount, setReceivedCount] = useState(0)
  const onIngestRef = useRef(onIngest)
  useEffect(() => {
    onIngestRef.current = onIngest
  }, [onIngest])

  // Subscribes to the tc-global-articles P2P room only while opted in;
  // leaves the room (via the returned unsubscribe) the moment the toggle
  // flips off or the tab unmounts. Resets the session-local received count
  // on every fresh (re-)subscription rather than persisting it — this is a
  // "how much came in since you enabled this" indicator, not a durable stat.
  useEffect(() => {
    if (!enabled) {
      setConnection(null)
      setReceivedCount(0)
      return
    }
    setReceivedCount(0)
    const unsubscribe = startGlobalArticlesSubscription(
      (material) => {
        onIngestRef.current(material)
        setReceivedCount((n) => n + 1)
      },
      (state) => setConnection(state),
    )
    return unsubscribe
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled])

  function toggle(next: boolean) {
    setEnabled(next)
    saveGlobalArticlesOptIn(next)
  }

  return (
    <div class="src-panel">
      <div class="src-panel__header">
        <span class="src-panel__title">{t('sources.globalFeed.title')}</span>
      </div>
      <p class="src-panel__hint">{t('sources.globalFeed.description')}</p>
      <div class="src-toggle-row">
        <Switch checked={enabled} onChange={toggle} label={t('sources.globalFeed.toggle')} />
        <span>{t('sources.globalFeed.toggle')}</span>
      </div>
      {enabled && (
        <>
          <p class="src-note">{t('sources.globalFeed.experimentalNote')}</p>
          {connection?.phase === 'connecting' && <p class="src-note src-note--connecting">{t('sources.globalFeed.status.connecting')}</p>}
          {connection?.phase === 'connected' && (
            <p class="src-note src-note--connected">{t('sources.globalFeed.status.connected', { count: receivedCount })}</p>
          )}
          {connection?.phase === 'error' && (
            <p class="src-note src-note--error">{t('sources.globalFeed.status.error')}</p>
          )}
        </>
      )}
    </div>
  )
}

type NoteDocStatus = 'idle' | 'loading' | 'error'

interface NoteDocPickerProps {
  entries: NoteDocIndexEntry[]
  sources: SourceMaterial[]
  onIngest: (material: SourceMaterial) => void
}

/** Lets the user browse tc-note's live `note-doc-index` listing (see
 * lib/noteDocIndex.ts) and pull any note straight into Sources. Selecting a
 * note resolves its markdown body on demand via mistlib storage_get — the
 * index itself never carries bodies — and per-note loading/error state keeps
 * one slow/failed CID resolution from blocking the rest of the list. */
function NoteDocPicker({ entries, sources, onIngest }: NoteDocPickerProps) {
  const [filter, setFilter] = useState('')
  const [status, setStatus] = useState<Record<string, NoteDocStatus>>({})

  // Notes already pulled in, keyed by content CID (see noteDocAdapter.ts's
  // `tc-note-cid-${cid}` id scheme) so a re-edited note (new cid) still
  // shows as addable rather than permanently "already added".
  const addedCids = new Set(
    sources
      .filter((s) => s.origin === 'tc-note' && s.id.startsWith('tc-note-cid-'))
      .map((s) => s.id.slice('tc-note-cid-'.length)),
  )

  const trimmedFilter = filter.trim().toLowerCase()
  const filtered = trimmedFilter ? entries.filter((e) => e.title.toLowerCase().includes(trimmedFilter)) : entries

  async function handleSelect(entry: NoteDocIndexEntry) {
    setStatus((s) => ({ ...s, [entry.id]: 'loading' }))
    try {
      const body = await resolveNoteDocBody(entry.cid)
      const material = sourceMaterialFromNoteDocEntry(entry, body, t('sources.tcNote.untitled'))
      onIngest(material)
      setStatus((s) => ({ ...s, [entry.id]: 'idle' }))
    } catch {
      setStatus((s) => ({ ...s, [entry.id]: 'error' }))
    }
  }

  return (
    <div class="src-panel">
      <div class="src-panel__header">
        <span class="src-panel__title">{t('sources.tcNote.title')}</span>
        <span class="src-count">{t('sources.count', { count: entries.length })}</span>
      </div>
      <p class="src-panel__hint">{t('sources.tcNote.hint')}</p>
      {entries.length === 0 ? (
        <div class="src-empty">
          {t('sources.tcNote.empty')}{' '}
          <a href="../tc-note/">{t('sources.tcNote.open')}</a>
        </div>
      ) : (
        <>
          <div class="src-field">
            <input
              type="text"
              value={filter}
              placeholder={t('sources.tcNote.filterPlaceholder')}
              onInput={(e) => setFilter(e.currentTarget.value)}
            />
          </div>
          <div class="src-notedoc-list">
            {filtered.map((entry) => {
              const entryStatus = status[entry.id] ?? 'idle'
              const alreadyAdded = addedCids.has(entry.cid)
              return (
                <div key={entry.id} class="src-notedoc-item">
                  <div class="src-notedoc-item__info">
                    <span class="src-notedoc-item__title">{entry.title.trim() || t('sources.tcNote.untitled')}</span>
                    <span class="src-notedoc-item__meta">
                      {t('sources.list.addedAt', { date: formatDate(new Date(entry.updatedAt).toISOString()) })}
                    </span>
                  </div>
                  <button
                    type="button"
                    class="src-btn"
                    disabled={entryStatus === 'loading'}
                    onClick={() => handleSelect(entry)}
                  >
                    {entryStatus === 'loading'
                      ? t('common.loading')
                      : alreadyAdded
                        ? t('sources.tcNote.addAgain')
                        : t('sources.tcNote.add')}
                  </button>
                  {entryStatus === 'error' && (
                    <div class="src-field-error">{t('sources.tcNote.error')}</div>
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}

export default function SourcesTab({ sources, onSourcesChange, onCreateBlankDeck, needsModel, onContinueEditing, onPlaySample, onFocusManualSource }: SourcesTabProps) {
  useEffect(() => {
    if (!onFocusManualSource) return
    focusManualTitle('instant')
    onFocusManualSource()
  }, [onFocusManualSource])

  const sourcesRef = useRef(sources)
  const onChangeRef = useRef(onSourcesChange)
  useEffect(() => {
    sourcesRef.current = sources
  }, [sources])
  useEffect(() => {
    onChangeRef.current = onSourcesChange
  }, [onSourcesChange])

  // Bootstrap from localStorage once: app.tsx's in-memory `sources` state has
  // no persistence of its own, so this is the only place that loads it.
  useEffect(() => {
    if (sourcesRef.current.length === 0) {
      const persisted = loadSources()
      if (persisted.length > 0) {
        sourcesRef.current = persisted
        onChangeRef.current(persisted)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Shared de-dupe-and-prepend used by every ingestion channel (sharedBus
  // note-article below, and the tc-global-articles P2P feed via
  // GlobalArticlesOptIn's onIngest prop). Reads/writes only through the
  // refs above so it never needs to be in an effect's dependency array.
  const ingestMaterial = useCallback((material: SourceMaterial) => {
    const current = sourcesRef.current
    if (current.some((s) => s.id === material.id)) return
    const next = [material, ...current]
    sourcesRef.current = next
    saveSources(next)
    onChangeRef.current(next)
  }, [])

  // Subscribe to the shared articles and reviews published by News, Note
  // and Papers. Registered once (refs avoid
  // needing to resubscribe on every `sources` change); an initial
  // readShared() call also covers the case where a publisher fired before
  // this tab ever mounted. Body resolution can involve an async CID fetch.
  const [articleError, setArticleError] = useState<TranslationKey | null>(null)
  useEffect(() => {
    async function ingest(record: SharedRecord) {
      try {
        const material = await sourceMaterialFromNoteArticle(record, t('sources.papers.untitled'))
        if (!material) {
          setArticleError('sources.tcNews.error.incomplete')
          return
        }
        ingestMaterial(material)
        setArticleError(null)
      } catch {
        setArticleError('sources.tcNews.error.loadFailed')
      }
    }

    const initial = readShared(NOTE_ARTICLE_TOPIC)
    if (initial) ingest(initial)
    return subscribeShared(NOTE_ARTICLE_TOPIC, ingest)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Subscribe to tc-note's `note-doc-index` sharedBus channel: a live
  // listing (id/title/cid/updatedAt, no bodies) that NoteDocPicker below
  // renders as a pick list. Mirrors the note-article effect's
  // readShared-then-subscribeShared bootstrap shape.
  const [noteDocEntries, setNoteDocEntries] = useState<NoteDocIndexEntry[]>([])
  useEffect(() => {
    function applyRecord(record: SharedRecord) {
      setNoteDocEntries(parseNoteDocEntries(record.meta))
    }

    const initial = readShared(NOTE_DOC_INDEX_TOPIC)
    if (initial) applyRecord(initial)
    return subscribeShared(NOTE_DOC_INDEX_TOPIC, applyRecord)
  }, [])

  function handleAdd(material: SourceMaterial) {
    const next = [material, ...sources]
    saveSources(next)
    onSourcesChange(next)
  }

  function handleDelete(id: string) {
    const next = sources.filter((s) => s.id !== id)
    saveSources(next)
    onSourcesChange(next)
  }

  // Search/origin filtering + paging for the sources list — see the
  // SOURCE_PAGE_SIZE comment above for why this exists. `query` and
  // `originFilter` are reset together with `visibleCount` any time the
  // filter criteria change, so the user always sees page one of a new
  // filter result rather than a stale scroll position.
  const [query, setQuery] = useState('')
  const [originFilter, setOriginFilter] = useState<'all' | SourceMaterialOrigin>('all')
  const [visibleCount, setVisibleCount] = useState(SOURCE_PAGE_SIZE)

  const filteredSources = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return sources.filter((source) => {
      if (originFilter !== 'all' && source.origin !== originFilter) return false
      if (normalized === '') return true
      if (source.title.toLowerCase().includes(normalized)) return true
      if (source.excerpt && source.excerpt.toLowerCase().includes(normalized)) return true
      if (source.body.toLowerCase().includes(normalized)) return true
      return false
    })
  }, [sources, query, originFilter])

  const isFiltering = query.trim() !== '' || originFilter !== 'all'

  function handleDeleteShown() {
    if (filteredSources.length === 0) return
    if (!window.confirm(t('sources.list.deleteShownConfirm', { count: filteredSources.length }))) return
    const shownIds = new Set(filteredSources.map((s) => s.id))
    const next = sources.filter((s) => !shownIds.has(s.id))
    saveSources(next)
    onSourcesChange(next)
  }

  return (
    <div class="src-tab">
      <div class="src-panel">
        <div class="src-panel__header">
          <span class="src-panel__title">{t('tabs.sources')}</span>
          <span class="src-count">
            {isFiltering
              ? t('sources.filteredCount', { shown: filteredSources.length, total: sources.length })
              : t('sources.count', { count: sources.length })}
          </span>
        </div>
        {onContinueEditing && (
          <div class="src-toolbar">
            <button type="button" class="src-btn src-btn--primary" onClick={onContinueEditing}>
              {t('sources.continueEditing')}
            </button>
          </div>
        )}
        {articleError && <div class="src-field-error" role="alert">{t(articleError)}</div>}
        {sources.length > 0 && (
          <div class="src-toolbar">
            <input
              class="src-toolbar__search"
              type="search"
              value={query}
              placeholder={t('sources.filter.searchPlaceholder')}
              onInput={(e) => {
                setQuery(e.currentTarget.value)
                setVisibleCount(SOURCE_PAGE_SIZE)
              }}
            />
            <select
              class="src-select"
              value={originFilter}
              onChange={(e) => {
                setOriginFilter(e.currentTarget.value as 'all' | SourceMaterialOrigin)
                setVisibleCount(SOURCE_PAGE_SIZE)
              }}
            >
              <option value="all">{t('sources.filter.originAll')}</option>
              {SOURCE_ORIGINS.map((origin) => (
                <option key={origin} value={origin}>
                  {t(`sources.origin.${origin}`)}
                </option>
              ))}
            </select>
            <button
              type="button"
              class="src-btn src-btn--danger"
              disabled={filteredSources.length === 0}
              onClick={handleDeleteShown}
            >
              {t('sources.list.deleteShown')}
            </button>
          </div>
        )}
        {sources.length === 0 ? (
          <div class="src-empty">
            <p>{t('sources.empty')}</p>
            {needsModel && <p id="sources-generation-setup" class="src-empty__setup">{t('sources.generationSetup')}</p>}
            <div class="src-empty__actions">
              <button
                type="button"
                class="src-btn src-btn--primary"
                aria-describedby={needsModel ? 'sources-generation-setup' : undefined}
                onClick={() => focusManualTitle('smooth')}
              >
                {t('sources.emptyAction')}
              </button>
              <button type="button" class="src-btn" onClick={onCreateBlankDeck}>
                {t('editor.decks.createBlank')}
              </button>
              {onPlaySample && (
                <button type="button" class="src-btn" onClick={onPlaySample}>
                  {t('common.trySample')}
                </button>
              )}
            </div>
          </div>
        ) : filteredSources.length === 0 ? (
          <div class="src-empty">{t('sources.filter.noMatch')}</div>
        ) : (
          <>
            <div class="src-list">
              {filteredSources.slice(0, visibleCount).map((source) => (
                <SourceCard key={source.id} source={source} onDelete={handleDelete} />
              ))}
            </div>
            {filteredSources.length > visibleCount && (
              <div class="src-show-more">
                <button type="button" class="src-btn" onClick={() => setVisibleCount((n) => n + SOURCE_PAGE_SIZE)}>
                  {t('sources.list.showMore', { count: filteredSources.length - visibleCount })}
                </button>
              </div>
            )}
          </>
        )}
        <p class="src-panel__hint src-panel__hint--after">
          {t('sources.tcNews.hint')}
          {sources.length === 0 && <> <a href="../tc-news/">{t('sources.tcNews.open')}</a></>}
        </p>
      </div>

      <ManualAddForm onAdd={handleAdd} />
      <NoteDocPicker entries={noteDocEntries} sources={sources} onIngest={ingestMaterial} />
      <GlobalArticlesOptIn onIngest={ingestMaterial} />
    </div>
  )
}
