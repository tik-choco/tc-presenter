// Saying what belongs to a message or slide, line by line: as sound in the
// page, or just as time that passes. Whoever else wants to know what is said
// (the feed of the page's server, TC Streaming, agents) is an Outlet.
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny'
import { plainText, splitMarkdown } from '../src/features/chat/markdown'
import type { TalkItem } from '../src/features/chat/model'
import { spokenText } from '../src/features/chat/slides'
import { splitEmotion } from '../src/features/present/emotion'
import type { Emotion } from '../src/features/present/emotion'
import { MIN_DWELL_MS, estimateNarrationMs } from '../src/features/present/timing'
import type { NarrationState } from '../src/lib/agentTools/tools'
import { aiEndpoint, noAnswer } from './ai'
import { note } from './command'
import type { Values } from './command'
import type { Store } from './store'

export interface Sound { bytes: Uint8Array; type: string; ms: number }

async function durationOf(bytes: Uint8Array): Promise<number | null> {
  try {
    return Math.round(await new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS }).computeDuration() * 1000)
  } catch {
    return null
  }
}

/** Resolves early when the line is no longer wanted. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) { resolve(); return }
    const timer = setTimeout(done, ms)
    function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
    signal.addEventListener('abort', done)
  })
}

export type Speak = (text: string) => Promise<Sound>

/**
 * Waits before the one retry of a line whose sound failed for a reason that may pass,
 * as TC Streaming waits (its src/lib/ai/tts.ts, TTS_RETRY_DELAY_MS).
 */
export const SPEECH_RETRY_MS = [1_000]

/**
 * Failures that may pass, the same as TC Streaming's: no connection, or 429, 502, 503 or 504
 * (mistl's API answers 502 to the first request after a while without any). A timeout, an empty
 * answer, a refused key, an unknown model or voice, or a text that is too long stays as it is.
 */
export function transient(error: unknown): boolean {
  if (error instanceof TypeError) return true
  const status = ((error ?? {}) as { details?: { status?: number } }).details?.status
  return typeof status === 'number' && [429, 502, 503, 504].includes(status)
}

/**
 * How long a line's sound may take, the retry included, as in TC Streaming. A voice that does not
 * answer then leaves the line without sound instead of holding up the presentation.
 */
export const SPEECH_TIMEOUT_MS = 45_000

/** The app's own client for speech (lib/tts.ts). */
export async function setupSpeech(values: Values, pace: number, retryMs = SPEECH_RETRY_MS): Promise<Speak> {
  const connection = await aiEndpoint(values)
  const { synthesizeSpeech } = await import('../src/lib/tts')
  const once = async (text: string, signal: AbortSignal) => {
    const blob = await synthesizeSpeech({ connection, model: String(values['speech-model'] ?? ''), voice: values.voice as string | undefined, text, signal })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    if (!bytes.length) throw new Error('the AI answered without sound')
    return { bytes, type: blob.type }
  }
  return async (text) => {
    const signal = AbortSignal.timeout(SPEECH_TIMEOUT_MS)
    for (let attempt = 0; ; attempt += 1) {
      try {
        const { bytes, type } = await once(text, signal)
        return { bytes, type, ms: await durationOf(bytes) ?? estimateNarrationMs(text, pace) }
      } catch (error) {
        if (signal.aborted) throw new Error(`the AI did not answer within ${SPEECH_TIMEOUT_MS / 1000} seconds`)
        if (attempt < retryMs.length && transient(error)) {
          await sleep(retryMs[attempt], signal)
          continue
        }
        // fetch says no more than "fetch failed".
        throw error instanceof TypeError ? new Error(noAnswer(connection.baseUrl)) : error
      }
    }
  }
}

/** `emotion` is the expression asked of an avatar, from a mark at the start of the line (src/features/present/emotion.ts). */
export interface Line { itemId: string; index: number; lines: number; text: string; sound: Sound | null; lineId: string; emotion?: Emotion }

/** The line ID of Stage Link v1 (protocol docs/data-contracts/docs/stage-link-v1.md): `^[A-Za-z0-9_-]{1,64}$`. */
export const lineIdOf = (itemId: string, index: number) => `${itemId.slice(-36)}-${index}`.replace(/[^A-Za-z0-9_-]/g, '_')

/** Gets every line as it is said. Errors are reported and do not stop the presentation. */
export interface Outlet {
  /** Resolves true when it speaks the line itself, so that the page stays silent. */
  say?(line: Line): Promise<boolean | void> | boolean | void
  /** Resolves when it has finished the line it speaks itself, or when `signal` aborts. */
  finish?(line: Line, signal: AbortSignal): Promise<void> | void
  /** The line was said, or is no longer wanted. */
  said?(line: Line): void
  /** Everything of the item was said, and it was shown for as long as it takes. */
  done?(itemId: string): void
  /** Something newer interrupts what was said. */
  hush?(): Promise<void> | void
}

interface Options {
  store: Store
  speak: Speak | null
  outlets: Outlet[]
  /** Characters per second where nothing is read aloud. */
  pace: number
  /** Null stops the sound. */
  play: (sound: Sound | null) => void
}

export function createNarrator({ store, speak, outlets, pace, play }: Options) {
  const reported = async <T>(work: () => T): Promise<Awaited<T> | undefined> => {
    try { return await work() } catch (error) { note((error as Error).message); return undefined }
  }
  const said = (line: Line) => { for (const outlet of outlets) void reported(() => outlet.said?.(line)) }
  const sounds = new Map<string, Promise<Sound>>()
  function soundOf(text: string): Promise<Sound> {
    let sound = sounds.get(text)
    if (!sound) {
      sound = speak!(text)
      sounds.set(text, sound)
      // Tried again when the line is repeated.
      sound.catch(() => sounds.delete(text))
    }
    return sound
  }
  const linesOf = (item: TalkItem) => splitMarkdown(spokenText(item)).map((line) => splitEmotion(plainText(line).trim())).filter(({ text }) => text)

  /**
   * One item after another. An item that is interrupted stops what it said before the next one
   * begins, so that it neither cuts into the lines of the next one nor goes on under them.
   */
  let turn: Promise<void> = Promise.resolve()
  function inTurn(work: () => Promise<void>): Promise<void> {
    const run = turn.then(work)
    turn = run.catch(() => {})
    return run
  }

  async function perform(item: TalkItem, signal: AbortSignal): Promise<void> {
    const start = Date.now()
    const lines = linesOf(item)
    const bytes = item.kind === 'video' ? store.getAsset(item.asset!.id) : undefined
    const least = Math.max(MIN_DWELL_MS, bytes ? await durationOf(bytes) ?? 0 : 0)
    // A sound that is still being made does not hold up a step back or forward.
    const aborted = new Promise<null>((resolve) => {
      if (signal.aborted) resolve(null)
      else signal.addEventListener('abort', () => resolve(null), { once: true })
    })
    for (const [index, { text, emotion }] of lines.entries()) {
      if (signal.aborted) break
      const sound = speak && await Promise.race([soundOf(text).catch((error) => { note(`A line is not read aloud: ${error.message}`); return null }), aborted])
      if (signal.aborted) break
      if (speak && lines[index + 1]) soundOf(lines[index + 1].text).catch(() => {})
      const line: Line = { itemId: item.id, index, lines: lines.length, text, sound: sound ?? null, lineId: lineIdOf(item.id, index), ...(emotion ? { emotion } : {}) }
      let elsewhere = false
      for (const outlet of outlets) if (await reported(() => outlet.say?.(line))) elsewhere = true
      if (signal.aborted) break
      if (sound && !elsewhere) play(sound)
      await sleep(sound ? sound.ms + 250 : estimateNarrationMs(text, pace), signal)
      // Whoever plays the line knows when it has been said (an avatar may speak slower).
      await Promise.all(outlets.map((outlet) => reported(() => outlet.finish?.(line, signal))))
      said(line)
    }
    if (!signal.aborted) {
      await sleep(start + least - Date.now(), signal)
      if (!signal.aborted) for (const outlet of outlets) void reported(() => outlet.done?.(item.id))
      return
    }
    play(null)
    for (const outlet of outlets) await reported(() => outlet.hush?.())
  }

  return {
    /** Fetches the first sound, so that nothing is shown before it can be heard. */
    async prepare(item: TalkItem): Promise<void> {
      const [line] = linesOf(item)
      if (!speak || !line) return
      try {
        await soundOf(line.text)
      } catch (error) {
        throw new Error(`The text could not be read aloud: ${(error as Error).message}`)
      }
    },

    /** Nothing is said for an item that was shown before (after a step back, or when presenting begins). */
    settle(itemId: string | undefined): Promise<void> {
      return inTurn(async () => {
        if (itemId) for (const outlet of outlets) void reported(() => outlet.done?.(itemId))
      })
    },

    /** Takes as long as the item should be seen, or until `signal` aborts. */
    perform(item: TalkItem, signal: AbortSignal): Promise<void> {
      return inTurn(() => perform(item, signal))
    },
  }
}

// ---- What is being said, for other commands (tc-presenter mcp) -------------------

const narrationKey = (talkId: string) => `narration:${talkId}`

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

/** Null when nothing reads the presentation aloud, also when its reader was killed. */
export function readNarration(store: Store, talkId: string): NarrationState | null {
  const text = store.settings.get(narrationKey(talkId))
  if (!text) return null
  const { pid, ...state } = JSON.parse(text) as NarrationState & { pid: number }
  return alive(pid) ? state : null
}

/** Keeps the state of the narration in the library while the presentation is read. */
export function recordNarration(store: Store, talkId: string): Outlet & { start(itemId: string | undefined): void; close(): void } {
  let state: NarrationState = { talkId, itemId: '', index: 0, lines: 0, text: '', speaking: false, done: true, updatedAt: Date.now() }
  const save = (change: Partial<NarrationState>) => {
    state = { ...state, ...change, updatedAt: Date.now() }
    store.settings.update(narrationKey(talkId), () => JSON.stringify({ ...state, pid: process.pid }))
  }
  return {
    start: (itemId) => save({ itemId: itemId ?? '', index: 0, lines: 0, text: '', speaking: false, done: true }),
    say: ({ itemId, index, lines, text }) => save({ itemId, index, lines, text, speaking: true, done: false }),
    said: ({ itemId, index }) => { if (state.itemId === itemId && state.index === index) save({ speaking: false }) },
    done: (itemId) => save({ ...(itemId === state.itemId ? {} : { index: 0, lines: 0 }), itemId, text: '', speaking: false, done: true }),
    hush: () => { if (state.speaking) save({ speaking: false }) },
    close: () => store.settings.update(narrationKey(talkId), () => null),
  }
}
