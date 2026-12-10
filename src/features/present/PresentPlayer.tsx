// The auto-presentation player (PLAN.md: `<PresentPlayer deck onExit />`).
// Renders the current slide full-screen via components/slides/SlideView,
// synthesizes each slide's speakerNotes through lib/tts.ts and plays it,
// auto-advancing to the next slide/buildStage when narration ends. When TTS
// is unconfigured or a synthesis call fails, falls back to an
// estimated-reading-time auto-advance timer (configurable chars/second) so
// the deck still self-narrates its pacing without audio. The narration
// target comes from ttsTarget.ts's resolveNarrationTarget (the shared
// config.tts entry). A 'browser' target (built-in SpeechSynthesis via
// lib/browserTts.ts) is still handled below for type-completeness — the
// per-language rules that used to produce one were removed — and that path
// never produces a duration up-front, so its elapsed-time bookkeeping
// reuses the same spentRef/fallbackStartRef accounting as the estimated-time
// fallback below.
//
// Playback speed (settings/localPrefs.ts's PLAYBACK_SPEEDS) applies
// differently per narration source, since only the fallback timer needs any
// unit conversion: 'audio' just sets the <audio> element's playbackRate,
// after which its own currentTime/duration already read in real (sped-up)
// seconds, so the elapsed/total display needs no adjustment. 'browser' passes
// the multiplier into SpeechSynthesisUtterance.rate (via createBrowserSpeech
// / BrowserSpeechHandle.setRate), and its elapsed-time bookkeeping stays
// wall-clock, same as before — totalMs is unknown for this source anyway, so
// there's no ratio to keep consistent. 'fallback' has no underlying playback
// engine to hand a rate to: durationMs is a 1x-equivalent estimate, so
// spentRef accumulates in that same narration-time unit and the
// setTimeout's real (wall-clock) delay is durationMs-remaining divided by
// the current speed; the ticker converts the other direction (wall-clock
// elapsed-since-resume times speed) when adding to spentRef for display.
//
// Architecture note: playback bookkeeping (the currently loaded narration,
// elapsed/paused timers, the prefetch cache) lives in refs rather than
// state, and is driven by two small effects — one that (re)loads narration
// whenever `currentIndex` changes, one that starts/stops playback whenever
// `isPlaying` toggles — plus a single always-on ticker for the elapsed-time
// display. This split means pausing/resuming never re-synthesizes or
// restarts a slide's narration from zero, and manual prev/next during
// playback naturally continues playing the next slide (no special-casing
// needed) since both effects just react to whichever state changed.
import { Captions, LayoutGrid, Maximize2, Minimize2, MonitorUp, MonitorX, Pause, Play, SkipBack, SkipForward, X } from 'lucide-preact'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { lazy, Suspense } from 'preact/compat'
import type { ComponentType } from 'preact/compat'
import { SlideView } from '../../components/slides/SlideView'
import { t } from '../../i18n'
import { type BrowserSpeechHandle, createBrowserSpeech, isBrowserTtsSupported, listBrowserVoices } from '../../lib/browserTts'
import { getCachedCaptionTranslation, translateCaption } from '../../lib/captionTranslation'
import { loadLlmConfig } from '../../lib/llmConfig'
import { synthesizeSpeech } from '../../lib/tts'
import { withoutEmotionMarks } from './emotion'
import {
  CAPTION_LANG_LABELS,
  CAPTION_TRANSLATION_LANGS,
  type CaptionTranslationLang,
  loadCaptionsEnabled,
  loadCaptionTranslationLang,
  loadPlaybackSpeed,
  PLAYBACK_SPEEDS,
  saveCaptionsEnabled,
  saveCaptionTranslationLang,
  savePlaybackSpeed,
  type PlaybackSpeed,
} from '../settings/localPrefs'
import { PracticeScriptLink } from './PracticeScriptLink'
import { SlideGridOverlay } from './SlideGridOverlay'
import type { PresentPlayerProps, Slide } from '../../types'
import { loadPresenterCharacterSettings } from '../../vrm/characterSettings'
import type { PresenterCharacterProps } from '../../vrm/PresenterCharacter'
import './present.css'
import { createPresenterEndpoint, openStageWindow, type PresenterEndpoint, type StageState } from './stageSync'
import { DEFAULT_FALLBACK_CPS, estimateNarrationMs } from './timing'
import { resolveNarrationTarget, type ResolvedNarrationTarget } from './ttsTarget'

// Dynamically imported so three.js (PresenterCharacter.tsx + vrm/loader.ts +
// vrm/stage.ts) only ever loads as its own chunk, fetched the first time a
// presenter character is actually enabled — never as part of this feature's
// (or the app's) main bundle. See notes-tc-town.md §4 / the vrm/ dir header
// comments for the vendoring rationale.
const PresenterCharacter = lazy(() => import('../../vrm/PresenterCharacter')) as ComponentType<PresenterCharacterProps>

const FALLBACK_CPS_KEY = 'tc-presenter-present-fallback-cps'
const MIN_FALLBACK_CPS = 4
const MAX_FALLBACK_CPS = 40
const TICK_MS = 200

// 'no-speech': the default browser-speech engine is missing or has no voices.
type NarrationReason = 'empty' | 'no-tts' | 'no-speech' | 'error' | 'browser-error'
type NarrationSource =
  | { kind: 'audio'; url: string }
  | { kind: 'browser'; text: string; target: Extract<ResolvedNarrationTarget, { kind: 'browser' }> }
  | { kind: 'fallback'; durationMs: number; reason: NarrationReason }

function loadFallbackCps(): number {
  try {
    const raw = localStorage.getItem(FALLBACK_CPS_KEY)
    const n = raw ? Number(raw) : NaN
    if (Number.isFinite(n) && n >= MIN_FALLBACK_CPS && n <= MAX_FALLBACK_CPS) return n
  } catch {
    // localStorage unavailable — use the default
  }
  return DEFAULT_FALLBACK_CPS
}

function saveFallbackCps(cps: number): void {
  try {
    localStorage.setItem(FALLBACK_CPS_KEY, String(cps))
  } catch {
    // best-effort persistence only
  }
}

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

async function loadNarration(
  target: ResolvedNarrationTarget | null,
  text: string,
  cps: number,
  browserSpeechReady: Promise<boolean>,
): Promise<NarrationSource> {
  const trimmed = withoutEmotionMarks(text).trim()
  if (!trimmed) return { kind: 'fallback', durationMs: estimateNarrationMs(trimmed, cps), reason: 'empty' }
  if (!target) return { kind: 'fallback', durationMs: estimateNarrationMs(trimmed, cps), reason: 'no-tts' }
  if (target.kind === 'browser') {
    if (!(await browserSpeechReady)) {
      return { kind: 'fallback', durationMs: estimateNarrationMs(trimmed, cps), reason: 'no-speech' }
    }
    return { kind: 'browser', text: trimmed, target }
  }
  try {
    const blob = await synthesizeSpeech({
      connection: target.connection,
      model: target.model,
      speed: target.speed,
      voice: target.voice ?? 'alloy',
      text: trimmed,
    })
    return { kind: 'audio', url: URL.createObjectURL(blob) }
  } catch {
    return { kind: 'fallback', durationMs: estimateNarrationMs(trimmed, cps), reason: 'error' }
  }
}

const BASE_WIDTH = 1280

export function PresentPlayer({ deck, onExit, onSlide, onEditCopy, autoPlay = true, browserNarrationOnly = false, modelRef }: PresentPlayerProps) {
  const [currentIndex, setCurrentIndex] = useState(0)
  const [isPlaying, setIsPlaying] = useState(autoPlay)
  const [isLoading, setIsLoading] = useState(true)
  const [notice, setNotice] = useState<NarrationReason | null>(null)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [totalMs, setTotalMs] = useState(0)
  const [fallbackCps, setFallbackCps] = useState<number>(() => loadFallbackCps())
  const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeed>(() => loadPlaybackSpeed())
  const [scale, setScale] = useState(1)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [showCaptions, setShowCaptions] = useState<boolean>(() => loadCaptionsEnabled())
  const [gridVisible, setGridVisible] = useState(false)

  // Subtitle translation (lib/captionTranslation.ts): off by default ('').
  // `captionTranslations` maps slideId -> resolved translation text, filled
  // in asynchronously as translateCaption() calls land (current slide and a
  // one-slide prefetch, mirroring the narration prefetch below).
  // `captionPending` tracks only the *current* slide's in-flight state, for
  // the "translating…" placeholder.
  const [captionLang, setCaptionLang] = useState<CaptionTranslationLang | ''>(() => loadCaptionTranslationLang())
  const [captionTranslations, setCaptionTranslations] = useState<Record<string, string>>({})
  const [captionPending, setCaptionPending] = useState(false)

  // Presenter-tool / stage-window sync (stageSync.ts). `stageOpen` covers
  // both "we opened it and it's still open" and "a stage window said hello"
  // (e.g. the presenter reloaded but an already-open stage reconnected) —
  // only the former has a live `stageWindowRef` to close directly.
  const [stageOpen, setStageOpen] = useState(false)
  const [stagePopupBlocked, setStagePopupBlocked] = useState(false)
  const presenterEndpointRef = useRef<PresenterEndpoint | null>(null)
  const stageWindowRef = useRef<Window | null>(null)

  const containerRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  if (!audioRef.current && typeof Audio !== 'undefined') audioRef.current = new Audio()

  const cacheRef = useRef<Map<number, Promise<NarrationSource>>>(new Map())
  const narrationRef = useRef<NarrationSource | null>(null)
  const objectUrlsRef = useRef<Set<string>>(new Set())
  const browserHandleRef = useRef<BrowserSpeechHandle | null>(null)
  const spentRef = useRef(0)
  const fallbackStartRef = useRef<number | null>(null)
  const fallbackTimerId = useRef<number | null>(null)
  const indexTokenRef = useRef(0)
  // Stale-guard for async caption-translation resolution (same "bump a
  // counter, compare on resolve" pattern as indexTokenRef above) — only
  // guards the `captionPending` flag; captionTranslations entries are safe
  // to accept unconditionally (see the effect below).
  const captionTokenRef = useRef(0)
  // Which language captionTranslationsRef currently holds entries for, so a
  // captionLang change can synchronously drop stale-language entries before
  // any cache/network lookup runs — otherwise a translation cached under the
  // previous language would appear to already be "the" translation for the
  // new one and never get refetched.
  const captionTranslationsLangRef = useRef<CaptionTranslationLang | ''>('')

  const deckRef = useRef(deck)
  useEffect(() => {
    deckRef.current = deck
  }, [deck])
  const currentIndexRef = useRef(currentIndex)
  useEffect(() => {
    currentIndexRef.current = currentIndex
  }, [currentIndex])
  const isPlayingRef = useRef(isPlaying)
  useEffect(() => {
    isPlayingRef.current = isPlaying
  }, [isPlaying])
  const fallbackCpsRef = useRef(fallbackCps)
  useEffect(() => {
    fallbackCpsRef.current = fallbackCps
  }, [fallbackCps])
  const playbackSpeedRef = useRef(playbackSpeed)
  useEffect(() => {
    playbackSpeedRef.current = playbackSpeed
  }, [playbackSpeed])
  const showCaptionsRef = useRef(showCaptions)
  useEffect(() => {
    showCaptionsRef.current = showCaptions
  }, [showCaptions])
  const gridVisibleRef = useRef(gridVisible)
  useEffect(() => {
    gridVisibleRef.current = gridVisible
  }, [gridVisible])
  const captionLangRef = useRef(captionLang)
  useEffect(() => {
    captionLangRef.current = captionLang
  }, [captionLang])
  const captionTranslationsRef = useRef(captionTranslations)
  useEffect(() => {
    captionTranslationsRef.current = captionTranslations
  }, [captionTranslations])
  // Synced further down, once buildStageTotal/speaking are computed — kept
  // as refs (rather than reading state directly) so buildStageState() below
  // never closes over a stale value from whichever render created it.
  const buildStageTotalRef = useRef<number | undefined>(undefined)
  const speakingRef = useRef(false)

  const buildStageState = useCallback((): StageState => {
    const currentSlide = deckRef.current.slides[currentIndexRef.current]
    return {
      deck: deckRef.current,
      currentIndex: currentIndexRef.current,
      buildStageTotal: buildStageTotalRef.current,
      showCaptions: showCaptionsRef.current,
      speaking: speakingRef.current,
      gridVisible: gridVisibleRef.current,
      captionTranslation: currentSlide ? captionTranslationsRef.current[currentSlide.id] : undefined,
    }
  }, [])

  // Create the presenter endpoint once per mount. `onHello` fires whenever a
  // stage window (re)connects — including a stage that was already open
  // before this window (re)loaded — so publish the current snapshot back.
  useEffect(() => {
    const endpoint = createPresenterEndpoint(() => {
      setStageOpen(true)
      endpoint.publish(buildStageState())
    })
    presenterEndpointRef.current = endpoint
    return () => {
      endpoint.end()
      endpoint.close()
      presenterEndpointRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // window.open() gives no event for the user closing the popup themselves,
  // so poll the held reference to detect it.
  useEffect(() => {
    const iv = window.setInterval(() => {
      const win = stageWindowRef.current
      if (win?.closed) {
        stageWindowRef.current = null
        setStageOpen(false)
      }
    }, 1000)
    return () => window.clearInterval(iv)
  }, [])

  // Transient popup-blocked notice, auto-dismissed like the narration notices below.
  useEffect(() => {
    if (!stagePopupBlocked) return
    const id = window.setTimeout(() => setStagePopupBlocked(false), 4000)
    return () => window.clearTimeout(id)
  }, [stagePopupBlocked])

  const toggleStage = useCallback(() => {
    if (stageOpen) {
      if (stageWindowRef.current) {
        stageWindowRef.current.close()
        stageWindowRef.current = null
      } else {
        // Connected via `hello` with no Window ref held (e.g. this window
        // reloaded) — the best we can do is tell it the show is over.
        presenterEndpointRef.current?.end()
      }
      setStageOpen(false)
      return
    }
    const win = openStageWindow()
    if (!win) {
      setStagePopupBlocked(true)
      return
    }
    stageWindowRef.current = win
    setStageOpen(true)
    // Covers reusing an already-open (possibly already-`end()`ed) window via
    // the shared window name — `hello` only fires on load/reload, not on a
    // window.open() refocus of an existing window.
    presenterEndpointRef.current?.publish(buildStageState())
  }, [stageOpen, buildStageState])

  // Resolved once at mount — a mounted player's TTS target doesn't change
  // mid-presentation even if Settings is edited in another tab.
  const [ttsTarget] = useState<ResolvedNarrationTarget | null>(() => {
    return resolveNarrationTarget(browserNarrationOnly ? null : loadLlmConfig(), modelRef, deck.lang)
  })

  // Checked once per mount: browser speech counts as unavailable when the API
  // is missing or the OS exposes no voices (speaking would be silent).
  const [browserSpeechReady] = useState<Promise<boolean>>(() =>
    ttsTarget?.kind === 'browser' && isBrowserTtsSupported()
      ? listBrowserVoices().then((voices) => voices.length > 0)
      : Promise.resolve(false),
  )

  // Same "resolved once at mount" rationale as ttsTarget above — the
  // presenter-character panel (PresentTab -> vrm/CharacterManager.tsx) only
  // edits this while the player isn't mounted anyway (PresentTab unmounts
  // PresentPlayer to show it), so a live subscription isn't needed.
  const [characterSettings] = useState(() => loadPresenterCharacterSettings())

  const getSlide = useCallback(() => deckRef.current.slides[currentIndexRef.current], [])

  const advance = useCallback(() => {
    setCurrentIndex((idx) => {
      const total = deckRef.current.slides.length
      if (idx + 1 >= total) {
        setIsPlaying(false)
        return idx
      }
      return idx + 1
    })
  }, [])

  const goNext = useCallback(() => {
    setCurrentIndex((idx) => Math.min(deckRef.current.slides.length - 1, idx + 1))
  }, [])
  const goPrev = useCallback(() => {
    setCurrentIndex((idx) => Math.max(0, idx - 1))
  }, [])

  function getNarration(index: number): Promise<NarrationSource> | undefined {
    const slides = deckRef.current.slides
    if (index < 0 || index >= slides.length) return undefined
    const cache = cacheRef.current
    const cached = cache.get(index)
    if (cached) return cached
    const slide = slides[index]
    const promise = loadNarration(ttsTarget, slide.speakerNotes, fallbackCpsRef.current, browserSpeechReady).then((result) => {
      if (result.kind === 'audio') objectUrlsRef.current.add(result.url)
      return result
    })
    cache.set(index, promise)
    return promise
  }

  const fallbackFromError = useCallback((reason: NarrationReason = 'error'): NarrationSource => {
    const notes = getSlide()?.speakerNotes ?? ''
    const fallback: NarrationSource = {
      kind: 'fallback',
      durationMs: estimateNarrationMs(notes, fallbackCpsRef.current),
      reason,
    }
    narrationRef.current = fallback
    setNotice(reason)
    setTotalMs(fallback.durationMs)
    spentRef.current = 0
    return fallback
  }, [getSlide])

  const applyPlayPause = useCallback(() => {
    const narration = narrationRef.current
    if (!narration) return
    const audio = audioRef.current

    if (!isPlayingRef.current) {
      if (narration.kind === 'audio') {
        audio?.pause()
      } else if (narration.kind === 'browser') {
        browserHandleRef.current?.pause()
        if (fallbackStartRef.current !== null) {
          spentRef.current += Date.now() - fallbackStartRef.current
          fallbackStartRef.current = null
        }
      } else {
        if (fallbackTimerId.current !== null) {
          window.clearTimeout(fallbackTimerId.current)
          fallbackTimerId.current = null
        }
        if (fallbackStartRef.current !== null) {
          // Wall-clock elapsed since resume, converted back to narration-time
          // (durationMs's unit) using the speed that was in effect while it ran.
          spentRef.current += (Date.now() - fallbackStartRef.current) * playbackSpeedRef.current
          fallbackStartRef.current = null
        }
      }
      return
    }

    if (narration.kind === 'audio') {
      audio?.play().catch(() => {
        fallbackFromError()
        applyPlayPause()
      })
    } else if (narration.kind === 'browser') {
      fallbackStartRef.current = Date.now()
      if (browserHandleRef.current) {
        browserHandleRef.current.resume()
      } else {
        const { target } = narration
        const handle = createBrowserSpeech({
          text: narration.text,
          lang: target.lang,
          voiceURI: target.voiceURI,
          rate: (target.rate ?? 1) * playbackSpeedRef.current,
          pitch: target.pitch,
          onEnd: () => {
            browserHandleRef.current = null
            advance()
          },
          onError: () => {
            browserHandleRef.current = null
            fallbackFromError('browser-error')
            applyPlayPause()
          },
        })
        browserHandleRef.current = handle
        handle.play()
      }
    } else {
      // `remaining` is narration-time (durationMs's unit); the real timer
      // delay is that divided by the current speed (faster speed => shorter wait).
      const remaining = Math.max(0, narration.durationMs - spentRef.current)
      fallbackStartRef.current = Date.now()
      fallbackTimerId.current = window.setTimeout(
        () => {
          fallbackStartRef.current = null
          spentRef.current = narration.durationMs
          advance()
        },
        remaining / playbackSpeedRef.current,
      )
    }
  }, [advance, fallbackFromError])

  // Load (or reuse a prefetched) narration whenever the current slide changes.
  useEffect(() => {
    const token = ++indexTokenRef.current
    narrationRef.current = null
    setIsLoading(true)
    setNotice(null)
    setTotalMs(0)
    setElapsedMs(0)
    spentRef.current = 0
    fallbackStartRef.current = null
    if (fallbackTimerId.current !== null) {
      window.clearTimeout(fallbackTimerId.current)
      fallbackTimerId.current = null
    }
    browserHandleRef.current?.stop()
    browserHandleRef.current = null
    const audio = audioRef.current
    if (audio) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }

    const promise = getNarration(currentIndex)
    if (!promise) return

    promise.then((result) => {
      if (indexTokenRef.current !== token) return // superseded by a newer slide change
      narrationRef.current = result
      setIsLoading(false)
      if (result.kind === 'audio') {
        if (audio) {
          audio.src = result.url
          // Re-setting src resets playbackRate to 1 in some browsers, so
          // reapply the current speed every time a new audio narration loads.
          audio.playbackRate = playbackSpeedRef.current
        }
      } else if (result.kind === 'browser') {
        // Duration is unknown up-front for browser SpeechSynthesis — totalMs
        // stays 0, which the time readout renders as '--:--'.
      } else {
        setTotalMs(result.durationMs)
        if (result.reason !== 'empty') setNotice(result.reason)
      }
      getNarration(currentIndex + 1) // prefetch, fire-and-forget
      applyPlayPause()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIndex, deck])

  const shownSlideId = deck.slides[currentIndex]?.id
  useEffect(() => {
    if (shownSlideId) onSlide?.(shownSlideId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownSlideId])

  // Pure play/pause toggle — never re-fetches narration.
  useEffect(() => {
    applyPlayPause()
  }, [isPlaying, applyPlayPause])

  // Invalidate not-yet-fetched prefetches when the fallback speed changes
  // (the currently playing/loaded slide keeps its already-resolved value).
  useEffect(() => {
    const cache = cacheRef.current
    const kept = new Map<number, Promise<NarrationSource>>()
    const current = cache.get(currentIndex)
    if (current) kept.set(currentIndex, current)
    cacheRef.current = kept
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fallbackCps])

  // Subtitle-translation loader (lib/captionTranslation.ts). Fires for the
  // current slide and a one-slide prefetch (mirroring the narration
  // prefetch above) whenever captions+a target language are on and the
  // slide/deck changes. Cache hits resolve synchronously; misses kick off
  // translateCaption() and land in `captionTranslations` whenever they
  // arrive — the effect itself never awaits them.
  //
  // Deliberately no AbortController here: translateCaption() dedupes
  // concurrent calls per (deck, slide, lang) by sharing one in-flight
  // promise, so aborting on cleanup would poison exactly the common path —
  // advancing onto a slide whose prefetch is still in flight would kill the
  // shared request the new effect run then re-receives. Letting every
  // started translation run to completion is always useful anyway: the
  // result lands in the persistent cache even when the UI has moved on.
  // Stale results are instead filtered at resolution time (deck id and
  // language guards below).
  useEffect(() => {
    const token = ++captionTokenRef.current

    // A language switch invalidates every previously-resolved translation
    // (they're for the old language) — drop them synchronously, ref first,
    // so the cache-check below never mistakes a stale-language entry for a
    // fresh one.
    if (captionTranslationsLangRef.current !== captionLang) {
      captionTranslationsLangRef.current = captionLang
      captionTranslationsRef.current = {}
      setCaptionTranslations({})
    }

    if (!showCaptions || !captionLang) {
      setCaptionPending(false)
      return
    }

    const lang = captionLang
    const deckId = deck.id
    const deckLang = deck.lang.toLowerCase()
    // Translating into the deck's own content language would just repeat
    // the original narration — skip it entirely.
    if (deckLang.startsWith(lang) || lang.startsWith(deckLang)) {
      setCaptionPending(false)
      return
    }

    setCaptionPending(false)

    function loadOne(target: Slide | undefined, isCurrent: boolean) {
      if (!target) return
      const narration = target.speakerNotes.trim()
      if (!narration) return
      if (captionTranslationsRef.current[target.id]) return

      const cacheHit = getCachedCaptionTranslation(deckId, target.id, lang, narration)
      if (cacheHit) {
        setCaptionTranslations((prev) => ({ ...prev, [target.id]: cacheHit }))
        return
      }

      if (isCurrent) setCaptionPending(true)
      translateCaption({ deckId, slideId: target.id, lang, narration })
        .then((text) => {
          // A different deck has loaded, or the target language changed,
          // since this request started — the result no longer belongs in
          // the live map (it's still cached for its own language).
          if (deckRef.current.id !== deckId) return
          if (captionTranslationsLangRef.current !== lang) return
          setCaptionTranslations((prev) => ({ ...prev, [target.id]: text }))
          if (isCurrent && captionTokenRef.current === token) setCaptionPending(false)
        })
        .catch(() => {
          // Left un-cached — revisiting this slide re-triggers the effect
          // and retries naturally.
          if (isCurrent && captionTokenRef.current === token) setCaptionPending(false)
        })
    }

    loadOne(deck.slides[currentIndex], true)
    loadOne(deck.slides[currentIndex + 1], false)
  }, [showCaptions, captionLang, currentIndex, deck])

  // Elapsed-time ticker for the progress readout — only runs while playing;
  // reads through refs so it stays correct across slide changes without
  // needing to be re-created for that reason too.
  useEffect(() => {
    if (!isPlaying) return
    const iv = window.setInterval(() => {
      const narration = narrationRef.current
      if (!narration) return
      if (narration.kind === 'audio') {
        const audio = audioRef.current
        if (audio) setElapsedMs(audio.currentTime * 1000)
      } else if (narration.kind === 'fallback') {
        // Convert wall-clock elapsed-since-resume into narration-time to match
        // spentRef's unit (durationMs), same conversion as the pause branch above.
        const spent =
          spentRef.current +
          (fallbackStartRef.current !== null ? (Date.now() - fallbackStartRef.current) * playbackSpeedRef.current : 0)
        setElapsedMs(spent)
      } else {
        const spent = spentRef.current + (fallbackStartRef.current !== null ? Date.now() - fallbackStartRef.current : 0)
        setElapsedMs(spent)
      }
    }, TICK_MS)
    return () => window.clearInterval(iv)
  }, [isPlaying])

  // Audio element listeners — attached once, always read the latest state via refs/callbacks.
  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    const handleEnded = () => advance()
    const handleError = () => {
      fallbackFromError()
      if (isPlayingRef.current) applyPlayPause()
    }
    const handleLoadedMetadata = () => {
      if (Number.isFinite(audio.duration)) setTotalMs(audio.duration * 1000)
    }
    audio.addEventListener('ended', handleEnded)
    audio.addEventListener('error', handleError)
    audio.addEventListener('loadedmetadata', handleLoadedMetadata)
    return () => {
      audio.removeEventListener('ended', handleEnded)
      audio.removeEventListener('error', handleError)
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata)
    }
  }, [advance, applyPlayPause, fallbackFromError])

  // Unmount cleanup: stop audio/timers/browser speech, release every synthesized blob URL.
  useEffect(() => {
    return () => {
      audioRef.current?.pause()
      browserHandleRef.current?.stop()
      browserHandleRef.current = null
      if (fallbackTimerId.current !== null) window.clearTimeout(fallbackTimerId.current)
      for (const url of objectUrlsRef.current) URL.revokeObjectURL(url)
    }
  }, [])

  // Fit the fixed-size slide canvas into the available stage area.
  const baseHeight = deck.theme.aspectRatio === '4:3' ? Math.round((BASE_WIDTH * 3) / 4) : Math.round((BASE_WIDTH * 9) / 16)
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const compute = () => {
      const rect = el.getBoundingClientRect()
      const s = Math.min(rect.width / BASE_WIDTH, rect.height / baseHeight)
      setScale(s > 0 && Number.isFinite(s) ? s : 1)
    }
    compute()
    const ro = new ResizeObserver(compute)
    ro.observe(el)
    return () => ro.disconnect()
    // stageOpen is a dep because it swaps which DOM node stageRef points at
    // (fullscreen audience view vs. the presenter-tool current-slide panel).
  }, [baseHeight, stageOpen])

  // Same fit-to-container logic for the next-slide preview panel, only
  // mounted while the presenter tool is showing.
  const nextStageRef = useRef<HTMLDivElement>(null)
  const [nextScale, setNextScale] = useState(1)
  useEffect(() => {
    if (!stageOpen) return
    const el = nextStageRef.current
    if (!el) return
    const compute = () => {
      const rect = el.getBoundingClientRect()
      const s = Math.min(rect.width / BASE_WIDTH, rect.height / baseHeight)
      setNextScale(s > 0 && Number.isFinite(s) ? s : 1)
    }
    compute()
    const ro = new ResizeObserver(compute)
    ro.observe(el)
    return () => ro.disconnect()
  }, [baseHeight, stageOpen])

  // Best-effort fullscreen — some browsers require the request to originate
  // from a direct user gesture; opening the Present tab is one, but if it's
  // denied the manual toggle button below still works.
  useEffect(() => {
    const el = containerRef.current
    el?.requestFullscreen?.().catch(() => {})
    return () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    }
  }, [])
  useEffect(() => {
    function onChange() {
      setIsFullscreen(document.fullscreenElement === containerRef.current)
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    else containerRef.current?.requestFullscreen?.().catch(() => {})
  }, [])

  const toggleCaptions = useCallback(() => {
    setShowCaptions((prev) => {
      const next = !prev
      saveCaptionsEnabled(next)
      return next
    })
  }, [])

  const handleCaptionLangChange = useCallback((next: CaptionTranslationLang | '') => {
    setCaptionLang(next)
    saveCaptionTranslationLang(next)
  }, [])

  // Opening the grid pauses playback (it's for Q&A, browsing while narration
  // keeps advancing would be confusing) — closing it leaves play state alone.
  const toggleGrid = useCallback(() => {
    setGridVisible((v) => {
      const next = !v
      if (next) setIsPlaying(false)
      return next
    })
  }, [])

  // Keyboard: space=play/pause, arrows=prev/next, c=captions, g=grid, Esc=exit (closes grid first if open).
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (gridVisibleRef.current) {
        if (e.key === 'g' || e.key === 'G') toggleGrid()
        return
      }
      if (e.key === ' ') {
        if (tag === 'BUTTON') return
        e.preventDefault()
        setIsPlaying((p) => !p)
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        goNext()
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        goPrev()
      } else if (e.key === 'c' || e.key === 'C') {
        toggleCaptions()
      } else if (e.key === 'g' || e.key === 'G') {
        toggleGrid()
      } else if (e.key === 'Escape') {
        onExit()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [goNext, goPrev, onExit, toggleCaptions, toggleGrid])

  const handleFallbackCpsChange = useCallback((value: number) => {
    if (!Number.isFinite(value)) return
    const clamped = Math.min(MAX_FALLBACK_CPS, Math.max(MIN_FALLBACK_CPS, Math.round(value)))
    setFallbackCps(clamped)
    saveFallbackCps(clamped)
  }, [])

  // Applies a new playback speed live, mid-narration, for all three sources.
  // 'fallback' needs its running timer re-derived from the new speed, so its
  // wall-clock-so-far is first folded into spentRef (narration-time, using
  // the *old* speed still in playbackSpeedRef at that point) before the ref
  // is updated and applyPlayPause() re-arms the timer from the fresh remaining time.
  const handleSpeedChange = useCallback(
    (next: PlaybackSpeed) => {
      const narration = narrationRef.current
      if (narration?.kind === 'fallback' && fallbackStartRef.current !== null) {
        spentRef.current += (Date.now() - fallbackStartRef.current) * playbackSpeedRef.current
        fallbackStartRef.current = null
        if (fallbackTimerId.current !== null) {
          window.clearTimeout(fallbackTimerId.current)
          fallbackTimerId.current = null
        }
      }

      playbackSpeedRef.current = next
      setPlaybackSpeed(next)
      savePlaybackSpeed(next)

      if (narration?.kind === 'audio') {
        if (audioRef.current) audioRef.current.playbackRate = next
      } else if (narration?.kind === 'browser') {
        browserHandleRef.current?.setRate((narration.target.rate ?? 1) * next)
      } else if (narration?.kind === 'fallback') {
        // isPlayingRef true => re-arms the timer from the new remaining time;
        // paused => applyPlayPause's pause branch is a no-op here (already cleared above).
        applyPlayPause()
      }
    },
    [applyPlayPause],
  )

  const cycleSpeed = useCallback(() => {
    const idx = PLAYBACK_SPEEDS.indexOf(playbackSpeedRef.current)
    const next = PLAYBACK_SPEEDS[(idx + 1) % PLAYBACK_SPEEDS.length]
    handleSpeedChange(next)
  }, [handleSpeedChange])

  const showSampleActions = onEditCopy && currentIndex === deck.slides.length - 1
  const slide = deck.slides[currentIndex]
  const buildStageTotal = useMemo(() => {
    if (!slide?.buildStage.isBuildSlide || !slide.buildStage.groupId) return undefined
    const groupId = slide.buildStage.groupId
    return deck.slides.filter((s) => s.buildStage.groupId === groupId).length
  }, [slide, deck.slides])

  const noticeText =
    notice === 'error'
      ? t('present.ttsError')
      : notice === 'browser-error'
        ? t('present.ttsBrowserError')
        : notice === 'no-speech'
          ? t('present.ttsSpeechUnavailable')
          : notice === 'no-tts'
            ? t('present.ttsUnavailable')
            : null

  // Lip-sync drive signal: true whenever narration (real TTS audio or the
  // estimated-reading-time fallback timer) is actively advancing, i.e. the
  // same condition under which applyPlayPause() is actually running a timer
  // or a playing <audio>. Loading/paused/between-slides all read as false.
  const speaking = isPlaying && !isLoading

  const nextSlide = deck.slides[currentIndex + 1]
  const nextBuildStageTotal = useMemo(() => {
    if (!nextSlide?.buildStage.isBuildSlide || !nextSlide.buildStage.groupId) return undefined
    const groupId = nextSlide.buildStage.groupId
    return deck.slides.filter((s) => s.buildStage.groupId === groupId).length
  }, [nextSlide, deck.slides])

  useEffect(() => {
    buildStageTotalRef.current = buildStageTotal
  }, [buildStageTotal])
  useEffect(() => {
    speakingRef.current = speaking
  }, [speaking])

  // Broadcast a full snapshot to the stage window whenever anything it
  // renders changes. Full snapshots (not deltas) keep the protocol
  // self-healing per stageSync.ts's design notes.
  const captionTranslation = slide ? captionTranslations[slide.id] : undefined
  useEffect(() => {
    presenterEndpointRef.current?.publish({
      deck,
      currentIndex,
      buildStageTotal,
      showCaptions,
      speaking,
      gridVisible,
      captionTranslation,
    })
  }, [deck, currentIndex, buildStageTotal, showCaptions, speaking, gridVisible, captionTranslation])

  if (deck.slides.length === 0 || !slide) {
    return (
      <div class="present-stage" ref={containerRef}>
        <div class="present-empty">
          <p>{t('present.emptyTitle')}</p>
          <button type="button" onClick={onExit}>
            {t('present.exit')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div class="present-stage" ref={containerRef}>
      {stageOpen ? (
        // Presenter-tool layout: the audience sees the slide via the stage
        // window (StageWindow.tsx), so this window shows current + next +
        // notes instead. The presenter character is skipped here too — the
        // stage window owns the audience-facing lip-sync display.
        <div class="present-tool">
          <div class="present-tool__current">
            <span class="present-tool__label">{t('present.currentPreview')}</span>
            <div class="present-tool__canvas" ref={stageRef}>
              <SlideView
                slide={slide}
                theme={deck.theme}
                scale={scale}
                pageTotal={deck.slides.length}
                buildStageTotal={buildStageTotal}
              />
              {isLoading && <div class="present-loading" aria-hidden="true" />}
            </div>
          </div>
          <div class="present-tool__next">
            <span class="present-tool__label">{t('present.nextPreview')}</span>
            <div class="present-tool__canvas present-tool__canvas--next" ref={nextStageRef}>
              {nextSlide ? (
                <SlideView
                  slide={nextSlide}
                  theme={deck.theme}
                  scale={nextScale}
                  pageTotal={deck.slides.length}
                  buildStageTotal={nextBuildStageTotal}
                />
              ) : (
                <span class="present-tool__next-end">{t('present.nextPreviewEnd')}</span>
              )}
            </div>
          </div>
          <div class="present-tool__notes">
            <h3 class="present-tool__notes-title">{t('present.notesTitle')}</h3>
            <p class="present-tool__notes-body">{slide.speakerNotes.trim() || t('present.notesEmpty')}</p>
            <PracticeScriptLink deck={deck} className="present-tool__practice" />
          </div>
        </div>
      ) : (
        <div class="present-stage__slide" ref={stageRef}>
          <SlideView slide={slide} theme={deck.theme} scale={scale} pageTotal={deck.slides.length} buildStageTotal={buildStageTotal} />
          {isLoading && <div class="present-loading" aria-hidden="true" />}
          {characterSettings.enabled && characterSettings.selected && (
            <div
              class={`present-character present-character--${characterSettings.position} present-character--${characterSettings.size}`}
            >
              <Suspense fallback={null}>
                <PresenterCharacter vrmRef={characterSettings.selected} speaking={speaking} framing="upper" />
              </Suspense>
            </div>
          )}
        </div>
      )}

      {gridVisible && (
        <SlideGridOverlay
          deck={deck}
          currentIndex={currentIndex}
          onClose={() => setGridVisible(false)}
          onSelect={(i) => {
            setCurrentIndex(i)
            setGridVisible(false)
          }}
        />
      )}

      {(stagePopupBlocked || noticeText) && (
        <div class="present-notice" role="status">
          {stagePopupBlocked ? (
            t('present.stagePopupBlocked')
          ) : (
            <>
              {noticeText}{' '}
              <button
                type="button"
                class="present-notice__link"
                onClick={() => {
                  window.dispatchEvent(new CustomEvent('tc-presenter:navigate', { detail: { tab: 'settings' } }))
                }}
              >
                {t('present.openTtsSettings')}
              </button>
            </>
          )}
        </div>
      )}

      {showCaptions && slide.speakerNotes.trim() && (
        <div class="present-captions">
          <div class="present-captions__primary">{slide.speakerNotes.trim()}</div>
          {captionTranslation ? (
            <div class="present-captions__secondary">{captionTranslation}</div>
          ) : captionPending ? (
            <div class="present-captions__secondary present-captions__secondary--pending">
              {t('present.captionTranslationPending')}
            </div>
          ) : null}
        </div>
      )}

      <div class="present-controls">
        <button
          type="button"
          class="present-controls__btn"
          onClick={goPrev}
          disabled={currentIndex === 0}
          aria-label={t('present.prev')}
        >
          <SkipBack size={20} />
        </button>
        <button
          type="button"
          class="present-controls__btn present-controls__btn--main"
          onClick={() => setIsPlaying((p) => !p)}
          aria-label={isPlaying ? t('present.pause') : t('present.play')}
        >
          {isPlaying ? <Pause size={22} /> : <Play size={22} />}
        </button>
        <button
          type="button"
          class="present-controls__btn"
          onClick={goNext}
          disabled={currentIndex === deck.slides.length - 1}
          aria-label={t('present.next')}
        >
          <SkipForward size={20} />
        </button>

        <input
          type="range"
          class="present-controls__progress"
          min={0}
          max={deck.slides.length - 1}
          step={1}
          value={currentIndex}
          onInput={(e) => setCurrentIndex(Number((e.target as HTMLInputElement).value))}
          aria-label={t('present.slideOf', { current: currentIndex + 1, total: deck.slides.length })}
        />

        <span class="present-controls__time">
          {formatTime(elapsedMs)} / {totalMs > 0 ? formatTime(totalMs) : '--:--'}
        </span>
        <button
          type="button"
          class="present-controls__btn present-controls__rate"
          onClick={cycleSpeed}
          aria-label={t('present.playbackSpeed')}
          title={t('present.playbackSpeed')}
        >
          {playbackSpeed}x
        </button>
        <span class="present-controls__count">
          {t('present.slideOf', { current: currentIndex + 1, total: deck.slides.length })}
        </span>

        <label class="present-controls__speed" title={t('present.fallbackSpeedHint')}>
          {t('present.fallbackSpeedLabel')}
          <input
            type="number"
            min={MIN_FALLBACK_CPS}
            max={MAX_FALLBACK_CPS}
            value={fallbackCps}
            onInput={(e) => handleFallbackCpsChange(Number((e.target as HTMLInputElement).value))}
          />
        </label>

        <button
          type="button"
          class={`present-controls__btn${gridVisible ? ' present-controls__btn--active' : ''}`}
          onClick={(event) => {
            event.currentTarget.focus()
            toggleGrid()
          }}
          aria-haspopup="dialog"
          aria-pressed={gridVisible}
          aria-label={t('present.gridToggle')}
          title={t('present.gridToggle')}
        >
          <LayoutGrid size={18} />
        </button>
        <button
          type="button"
          class={`present-controls__btn${showCaptions ? ' present-controls__btn--active' : ''}`}
          onClick={toggleCaptions}
          aria-pressed={showCaptions}
          aria-label={t('present.captionsToggle')}
          title={t('present.captionsToggle')}
        >
          <Captions size={18} />
        </button>
        <select
          class="present-controls__caption-lang"
          value={captionLang}
          onChange={(e) => handleCaptionLangChange((e.target as HTMLSelectElement).value as CaptionTranslationLang | '')}
          aria-label={t('present.captionLangLabel')}
          title={t('present.captionLangLabel')}
        >
          <option value="">{t('present.captionLangOff')}</option>
          {CAPTION_TRANSLATION_LANGS.map((lang) => (
            <option key={lang} value={lang}>
              {CAPTION_LANG_LABELS[lang]}
            </option>
          ))}
        </select>
        <button
          type="button"
          class={`present-controls__btn${stageOpen ? ' present-controls__btn--active' : ''}`}
          onClick={toggleStage}
          aria-pressed={stageOpen}
          aria-label={stageOpen ? t('present.closeStage') : t('present.openStage')}
          title={stageOpen ? t('present.closeStage') : t('present.openStage')}
        >
          {stageOpen ? <MonitorX size={18} /> : <MonitorUp size={18} />}
        </button>
        {stageOpen && <span class="present-controls__status">{t('present.stageConnected')}</span>}
        <button
          type="button"
          class="present-controls__btn"
          onClick={toggleFullscreen}
          aria-label={t('present.fullscreenToggle')}
        >
          {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
        </button>
        {showSampleActions && (
          <button type="button" class="present-controls__btn present-controls__exit present-controls__btn--active" onClick={onEditCopy}>
            {t('present.sampleEditCopy')}
          </button>
        )}
        <button type="button" class="present-controls__btn present-controls__exit" onClick={onExit}>
          <X size={18} />
          {t(showSampleActions ? 'present.sampleReturn' : 'present.exit')}
        </button>
      </div>
    </div>
  )
}

export default PresentPlayer
