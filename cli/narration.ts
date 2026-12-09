// Saying what belongs to a message or slide, line by line: as sound in the
// page or from TC Streaming's avatar, as subtitles, or just as time that passes.
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny'
import { plainText, splitMarkdown } from '../src/features/chat/markdown'
import type { TalkItem } from '../src/features/chat/model'
import { spokenText } from '../src/features/chat/slides'
import { MIN_DWELL_MS, estimateNarrationMs } from '../src/features/present/timing'
import { aiEndpoint } from './ai'
import { note } from './command'
import type { Values } from './command'
import { stopAvatar, streamLine } from './streaming'
import type { Streaming } from './streaming'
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

/** The app's own client for speech (lib/tts.ts). */
export async function setupSpeech(values: Values, pace: number): Promise<Speak> {
  const connection = aiEndpoint(values)
  const { synthesizeSpeech } = await import('../src/lib/tts')
  return async (text) => {
    const blob = await synthesizeSpeech({ connection, model: String(values['speech-model'] ?? ''), voice: values.voice as string | undefined, text })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    if (!bytes.length) throw new Error('the AI answered without sound')
    return { bytes, type: blob.type, ms: await durationOf(bytes) ?? estimateNarrationMs(text, pace) }
  }
}

interface Options {
  store: Store
  speak: Speak | null
  streaming: Streaming | null
  /** Characters per second where nothing is read aloud. */
  pace: number
  /** Null stops the sound. */
  play: (sound: Sound | null) => void
}

export function createNarrator({ store, speak, streaming, pace, play }: Options) {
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
  const linesOf = (item: TalkItem) => splitMarkdown(spokenText(item)).map((line) => plainText(line).trim()).filter(Boolean)

  return {
    /** Fetches the first sound, so that nothing is shown before it can be heard. */
    async prepare(item: TalkItem): Promise<void> {
      const [line] = linesOf(item)
      if (!speak || !line) return
      try {
        await soundOf(line)
      } catch (error) {
        throw new Error(`The text could not be read aloud: ${(error as Error).message}`)
      }
    },

    /** Takes as long as the item should be seen, or until `signal` aborts. */
    async perform(item: TalkItem, signal: AbortSignal): Promise<void> {
      const start = Date.now()
      const lines = linesOf(item)
      const bytes = item.kind === 'video' ? store.getAsset(item.asset!.id) : undefined
      const least = Math.max(MIN_DWELL_MS, bytes ? await durationOf(bytes) ?? 0 : 0)
      let avatar = false
      for (const [index, line] of lines.entries()) {
        const sound = speak && await soundOf(line).catch((error) => { note(`A line is not read aloud: ${error.message}`); return null })
        if (speak && lines[index + 1]) soundOf(lines[index + 1]).catch(() => {})
        if (signal.aborted) break
        try {
          avatar = !!streaming && await streamLine(streaming, `${item.id.slice(-36)}-${index}`, line, sound?.bytes ?? null)
        } catch (error) {
          avatar = false
          note((error as Error).message)
        }
        if (signal.aborted) break
        if (sound && !avatar) play(sound)
        await sleep(sound ? sound.ms + 250 : estimateNarrationMs(line, pace), signal)
      }
      if (!signal.aborted) { await sleep(start + least - Date.now(), signal); return }
      play(null)
      if (avatar) await stopAvatar(streaming!).catch((error) => note(error.message))
    },
  }
}
