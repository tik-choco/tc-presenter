// Passes what is said to a running TC Streaming (its state server on this
// machine), as subtitles and as lines of its avatar. One outlet of the
// narration among others. Only what Stage Link v1 (tc-stage-link/1, in
// tik-choco-lab/protocol docs/data-contracts/docs/stage-link-v1.md) offers is
// used: /health, /subtitle, /avatar and /avatar/state, nothing inside TC Streaming.
import { estimateNarrationMs } from '../src/features/present/timing'
import { sleep } from './narration'
import type { Outlet } from './narration'

export const STREAMING_URL = 'http://127.0.0.1:8787'
/** Limits of TC Streaming: MAX_SUBTITLE_TEXT and MAX_AVATAR_AUDIO_BYTES. */
const MAX_LINE = 2_000
const MAX_AUDIO = 2 * 1024 * 1024
/** The slowest the avatar moves its mouth without sound: about 95 ms a character. */
const MIN_CPS = 10

export interface Streaming { url: string; subtitles: boolean; avatar: boolean }

async function request(url: string, method: string, path: string, body?: object): Promise<Headers> {
  const target = new URL(path, url)
  let response
  try {
    response = await fetch(target, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(5_000) })
  } catch {
    throw new Error(`TC Streaming does not answer at ${target.origin}; start it with "tc-streaming start"`)
  }
  await response.body?.cancel()
  if (!response.ok) throw new Error(`TC Streaming refused the request: ${response.status}`)
  return response.headers
}

export const checkStreaming = ({ url }: Streaming) => request(url, 'GET', '/health')

/** How long the avatar may take for a line beyond what it should take (Stage Link v1, C). */
const SPARE_MS = 10_000
const POLL_MS = 200

/** `GET /avatar/state` of Stage Link v1; null when it does not answer as it should. */
async function avatarState(url: string): Promise<{ connected: boolean; speaking: boolean; lineId?: string } | null> {
  try {
    const response = await fetch(new URL('/avatar/state', url), { signal: AbortSignal.timeout(5_000) })
    const state = response.ok ? await response.json() : null
    return state && typeof state === 'object' && typeof state.connected === 'boolean' && typeof state.speaking === 'boolean' ? state : null
  } catch {
    return null
  }
}

/** The avatar speaks the line when it is there, so that nobody else has to. */
export function streamingOutlet(streaming: Streaming): Outlet {
  const { url, subtitles, avatar } = streaming
  /** The line the avatar speaks, and until when it is waited for. */
  let speaking: { lineId: string; until: number } | null = null
  return {
    async say({ lineId, text: line, sound, emotion }) {
      speaking = null
      const text = line.slice(0, MAX_LINE).replace(/[\uD800-\uDBFF]$/, '')
      if (subtitles) await request(url, 'POST', '/subtitle', { id: lineId, text, source: 'core' })
      const audio = sound && sound.bytes.length <= MAX_AUDIO ? sound.bytes : undefined
      if (!avatar || (sound && !audio)) return false
      const headers = await request(url, 'POST', '/avatar', { type: 'say', lineId, text, ...(emotion ? { emotion } : {}), audio: 'host', ...(audio ? { audioBase64: Buffer.from(audio).toString('base64') } : {}) })
      if (headers.get('X-Avatar-Connected') !== 'true') return false
      speaking = { lineId, until: Date.now() + (sound?.ms ?? estimateNarrationMs(text, MIN_CPS)) + SPARE_MS }
      return !!audio
    },
    /** Until the avatar has said the line, as long as it is there. */
    async finish({ lineId }, signal) {
      while (speaking?.lineId === lineId && !signal.aborted && Date.now() < speaking.until) {
        const state = await avatarState(url)
        if (!state || !state.connected || (state.lineId === lineId && !state.speaking)) break
        await sleep(POLL_MS, signal)
      }
    },
    /** The line is no longer wanted. */
    async hush() {
      if (!speaking) return
      speaking = null
      await request(url, 'POST', '/avatar', { type: 'stop' })
    },
  }
}
