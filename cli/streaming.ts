// Passes what is said to a running TC Streaming (its state server on this
// machine), as subtitles and as lines of its avatar. One outlet of the
// narration among others; everything specific to TC Streaming stays here.
import type { Outlet } from './narration'

export const STREAMING_URL = 'http://127.0.0.1:8787'
/** Limits of TC Streaming: MAX_SUBTITLE_TEXT and MAX_AVATAR_AUDIO_BYTES. */
const MAX_LINE = 2_000
const MAX_AUDIO = 2 * 1024 * 1024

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

/** The avatar speaks the line when it is there, so that nobody else has to. */
export function streamingOutlet({ url, subtitles, avatar }: Streaming): Outlet {
  let speaking = false
  return {
    async say({ itemId, index, text: line, sound }) {
      speaking = false
      const id = `${itemId.slice(-36)}-${index}`
      const text = line.slice(0, MAX_LINE).replace(/[\uD800-\uDBFF]$/, '')
      if (subtitles) await request(url, 'POST', '/subtitle', { id, text, source: 'core' })
      const audio = sound?.bytes
      if (!avatar || (audio && audio.length > MAX_AUDIO)) return false
      const headers = await request(url, 'POST', '/avatar', { type: 'say', lineId: id, text, audio: 'host', ...(audio ? { audioBase64: Buffer.from(audio).toString('base64') } : {}) })
      return speaking = headers.get('X-Avatar-Connected') === 'true'
    },
    /** The line is no longer wanted. */
    async hush() {
      if (!speaking) return
      speaking = false
      await request(url, 'POST', '/avatar', { type: 'stop' })
    },
  }
}
