// Cross-tab toast showing deck-generation AND export job progress. Mounted
// once at the app shell level (outside the tab switch in app.tsx) so it
// stays visible regardless of which tab the user is on. Reads/writes
// lib/generateJobs.ts's and lib/exportJobs.ts's module-level job queues (see
// each file's public API contract) — the toast subscribes to both queues.
//
// Modeled on tc-pdf-viewer's `.ai-queue-toast` (src/App.jsx +
// src/index.css): fixed bottom-right stack of job rows, each cancellable.
// `cancelGenerateJob`/`cancelExportJob` double as "cancel" (queued/running)
// and "dismiss" (terminal states) per their contracts, so a single ✕ button
// covers every status. Export jobs render as plain rows appended after the
// generate jobs in the same `.gqt-list` — no separate section header, since
// both are "things currently happening", just of different kinds.
import { useEffect, useRef, useState } from 'preact/hooks'
import { X } from 'lucide-preact'
import './generate-queue-toast.css'
import { t } from '../i18n'
import {
  cancelGenerateJob,
  discardResumableGenerateJob,
  getGenerateJobs,
  listResumableGenerateJobs,
  resumeGenerateJob,
  subscribeGenerateJobs,
  type GenerateJob,
  type ResumableGenerateJob,
} from '../lib/generateJobs'
import { cancelExportJob, getExportJobs, subscribeExportJobs, type ExportJob } from '../lib/exportJobs'

const MAX_VISIBLE = 4

interface GenerateQueueToastProps {
  onOpenDeck: (deckId: string) => void
}

function isTerminal(status: GenerateJob['status']) {
  return status === 'complete' || status === 'failed' || status === 'cancelled'
}

function statusText(job: GenerateJob): string {
  switch (job.status) {
    case 'queued':
      return t('queue.queued')
    case 'running': {
      if (!job.progress) return t('editor.create.generating')
      const stage = t(`editor.progress.stage.${job.progress.stage}`)
      // Per-slide progress ("3/12") while segment slides stream in — the
      // partial-atomicity pipeline reports each committed slide as it lands.
      if (job.progress.stage === 'slides' && job.progress.segmentsTotal) {
        return `${stage} · ${job.progress.segmentsDone ?? 0}/${job.progress.segmentsTotal}`
      }
      if (job.progress.iteration !== undefined) {
        return `${stage} · ${t('editor.progress.iteration', { iteration: job.progress.iteration })}`
      }
      return stage
    }
    case 'cancelling':
      return t('queue.cancelling')
    case 'complete':
      return t('queue.complete')
    case 'failed':
      return t('queue.failed')
    case 'cancelled':
      return t('queue.cancelled')
    default:
      return ''
  }
}

/** Status line for an export job — mirrors `statusText` above, but
 * `ExportJob` reports `current`/`total` directly rather than through a
 * nested `progress` object, so `running` renders the slide-count string
 * instead of a generation stage name. */
function exportStatusText(job: ExportJob): string {
  switch (job.status) {
    case 'queued':
      return t('queue.queued')
    case 'running':
      return job.total > 0 ? t('queue.export.progress', { current: job.current, total: job.total }) : t('queue.queued')
    case 'cancelling':
      return t('queue.cancelling')
    case 'complete':
      return t('queue.complete')
    case 'failed':
      return t('queue.failed')
    case 'cancelled':
      return t('queue.cancelled')
    default:
      return ''
  }
}

/** Determinate horizontal progress bar shared by generate (per-segment) and
 * export (per-slide) rows. `total` is assumed > 0 by callers — they gate
 * rendering on that already, since a 0-total bar has nothing meaningful to
 * show. */
function ProgressBar({ current, total }: { current: number; total: number }) {
  const pct = Math.min(100, Math.max(0, (current / total) * 100))
  return (
    <div class="gqt-progress" role="progressbar" aria-valuenow={current} aria-valuemin={0} aria-valuemax={total}>
      <div class="gqt-progress__fill" style={{ width: `${pct}%` }} />
    </div>
  )
}

export default function GenerateQueueToast({ onOpenDeck }: GenerateQueueToastProps) {
  const [jobs, setJobs] = useState<GenerateJob[]>(() => getGenerateJobs())
  const [resumables, setResumables] = useState<ResumableGenerateJob[]>([])
  const [exportJobs, setExportJobs] = useState<ExportJob[]>(() => getExportJobs())

  useEffect(() => subscribeGenerateJobs(() => setJobs(getGenerateJobs())), [])
  useEffect(() => subscribeExportJobs(() => setExportJobs(getExportJobs())), [])

  // Interrupted generations left on disk by a previous session (or a
  // cancel/failure in this one). Refreshed on every queue change — resuming
  // moves an entry into `jobs`, and settling a job may add one.
  useEffect(() => {
    let alive = true
    const refresh = () => {
      void listResumableGenerateJobs().then((list) => {
        if (alive) setResumables(list)
      })
    }
    refresh()
    const unsubscribe = subscribeGenerateJobs(refresh)
    return () => {
      alive = false
      unsubscribe()
    }
  }, [])

  const previousStatuses = useRef<Set<string>>()
  const [announcement, setAnnouncement] = useState<{ key: string; text: string }>()
  useEffect(() => {
    const statuses = new Set<string>()
    const messages: string[] = []
    const changedKeys: string[] = []

    for (const job of [...jobs, ...exportJobs]) {
      const isExport = 'kind' in job
      const isActiveGeneration = !isExport && (job.status === 'queued' || job.status === 'running')
      if (!isActiveGeneration && !isTerminal(job.status)) continue
      const kind = isExport ? job.kind : 'generate'
      // Announce stage changes without repeating per-slide or iteration updates.
      const stage = !isExport && job.status === 'running' ? job.progress?.stage : undefined
      const key = `${kind}-${job.id}-${job.status}${stage ? `-${stage}` : ''}`
      statuses.add(key)
      if (previousStatuses.current && !previousStatuses.current.has(key)) {
        changedKeys.push(key)
        messages.push(isActiveGeneration
          ? `${job.label}: ${statusText(job)}`
          : t('queue.announcement', {
              label: job.label,
              kind: isExport ? t(`queue.export.${job.kind}`) : t('queue.generation'),
              status: isExport ? exportStatusText(job) : statusText(job),
            }))
      }
    }

    previousStatuses.current = statuses
    if (messages.length) setAnnouncement({ key: changedKeys.join(' '), text: messages.join(' ') })
  }, [jobs, exportJobs])

  const isEmpty = jobs.length === 0 && resumables.length === 0 && exportJobs.length === 0

  // Keep the toast mounted for one gqt-out cycle after the queues empty out,
  // so it slides/fades away instead of vanishing instantly.
  const [phase, setPhase] = useState<'visible' | 'closing' | 'hidden'>(isEmpty ? 'hidden' : 'visible')

  useEffect(() => {
    if (isEmpty) {
      setPhase((p) => (p === 'visible' ? 'closing' : p))
    } else {
      setPhase('visible')
    }
  }, [isEmpty])

  useEffect(() => {
    if (phase !== 'closing') return
    // Matches --dur-slow in generate-queue-toast.css's .gqt-toast--closing.
    const timer = setTimeout(() => setPhase('hidden'), 320)
    return () => clearTimeout(timer)
  }, [phase])

  const visible = jobs.slice(0, MAX_VISIBLE)
  const overflow = jobs.length - visible.length

  const toast = phase !== 'hidden' && (
    <div class={`gqt-toast${phase === 'closing' ? ' gqt-toast--closing' : ''}`}>
      <div class="gqt-header">{t('queue.title')}</div>
      {resumables.length > 0 && (
        <div class="gqt-resume">
          <div class="gqt-resume__header">{t('queue.resumable')}</div>
          {resumables.map((r) => (
            <div key={r.jobKey} class="gqt-item gqt-item--resumable">
              <div class="gqt-item__main">
                <div class="gqt-item__label" title={r.label}>
                  {r.label}
                </div>
                <div class="gqt-item__status">
                  {r.segmentCount > 0
                    ? t('queue.resumeProgress', { done: r.doneSegments, total: r.segmentCount })
                    : t('queue.queued')}
                </div>
              </div>
              <div class="gqt-item__actions">
                <button type="button" class="gqt-open" onClick={() => void resumeGenerateJob(r.jobKey)}>
                  {t('queue.resume')}
                </button>
                <button
                  type="button"
                  class="gqt-cancel"
                  onClick={() => discardResumableGenerateJob(r.jobKey)}
                  aria-label={t('queue.discardJob', { label: r.label })}
                  title={t('queue.discard')}
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <div class="gqt-list">
        {visible.map((job) => (
          <div key={job.id} class={`gqt-item gqt-item--${job.status}`}>
            <div class="gqt-item__main">
              <div class="gqt-item__label" title={job.label}>
                {job.label}
              </div>
              <div class="gqt-item__status">
                {job.status === 'running' && <span class="gqt-spinner" />}
                <span>{statusText(job)}</span>
              </div>
              {job.status === 'running' && job.progress?.stage === 'slides' && !!job.progress.segmentsTotal && (
                <ProgressBar current={job.progress.segmentsDone ?? 0} total={job.progress.segmentsTotal} />
              )}
              {job.status === 'failed' && job.error && (
                <div class="gqt-item__error" title={job.error}>
                  {job.error}
                </div>
              )}
            </div>
            <div class="gqt-item__actions">
              {job.status === 'complete' && (
                <>
                  {job.score && <span class="gqt-score">{Math.round(job.score.total)}</span>}
                  <button
                    type="button"
                    class="gqt-open"
                    onClick={() => job.deckId && onOpenDeck(job.deckId)}
                  >
                    {t('queue.open')}
                  </button>
                </>
              )}
              <button
                type="button"
                class="gqt-cancel"
                onClick={() => cancelGenerateJob(job.id)}
                aria-label={t(isTerminal(job.status) ? 'queue.dismissJob' : 'queue.cancelJob', { label: job.label })}
                title={t(isTerminal(job.status) ? 'queue.dismiss' : 'queue.cancel')}
              >
                <X size={14} />
              </button>
            </div>
          </div>
        ))}
        {exportJobs.map((job) => (
          <div key={`export-${job.id}`} class={`gqt-item gqt-item--${job.status}`}>
            <div class="gqt-item__main">
              <div class="gqt-item__label" title={job.label}>
                {job.label}
              </div>
              <div class="gqt-item__status">
                {job.status === 'running' && <span class="gqt-spinner" />}
                <span>
                  {t(`queue.export.${job.kind}`)} · {exportStatusText(job)}
                </span>
              </div>
              {job.status === 'running' && job.total > 0 && <ProgressBar current={job.current} total={job.total} />}
              {job.status === 'failed' && job.error && (
                <div class="gqt-item__error" title={job.error}>
                  {job.error}
                </div>
              )}
            </div>
            <div class="gqt-item__actions">
              <button
                type="button"
                class="gqt-cancel"
                onClick={() => cancelExportJob(job.id)}
                aria-label={t(isTerminal(job.status) ? 'queue.dismissJob' : 'queue.cancelJob', { label: job.label })}
                title={t(isTerminal(job.status) ? 'queue.dismiss' : 'queue.cancel')}
              >
                <X size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>
      {overflow > 0 && <div class="gqt-overflow">{t('queue.overflow', { count: overflow })}</div>}
    </div>
  )

  return (
    <>
      <div class="gqt-announcement" role="status" aria-live="polite" aria-atomic="true">
        {announcement && <span key={announcement.key}>{announcement.text}</span>}
      </div>
      {toast}
    </>
  )
}
