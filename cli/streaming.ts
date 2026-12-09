// Passes what is said to a running TC Streaming (its state server on this
// machine), as subtitles and as lines of its avatar. One outlet of the
// narration among others; everything specific to TC Streaming stays here.
import { note } from './command'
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

const VOICE_OFF = 'The avatar of TC Streaming has its voice off, so the page plays the sound instead. Turn it on with "tc-streaming avatar set --voice on"'

/** TC Streaming drops the sound of a line while its avatar's voice is off, as it is at first. Unknown counts as on. */
export async function avatarHasVoice({ url }: Streaming): Promise<boolean> {
  try {
    const response = await fetch(new URL('/state', url), { signal: AbortSignal.timeout(5_000) })
    const { avatar } = (response.ok ? await response.json() : null) ?? {}
    return !avatar || typeof avatar !== 'object' || avatar.tts?.enabled === true
  } catch {
    return true
  }
}

/** The avatar speaks the line when it is there, so that nobody else has to. */
export function streamingOutlet(streaming: Streaming): Outlet {
  const { url, subtitles, avatar } = streaming
  let speaking = false
  let warned = false
  return {
    async say({ itemId, index, text: line, sound }) {
      speaking = false
      const id = `${itemId.slice(-36)}-${index}`
      const text = line.slice(0, MAX_LINE).replace(/[\uD800-\uDBFF]$/, '')
      if (subtitles) await request(url, 'POST', '/subtitle', { id, text, source: 'core' })
      let audio = sound?.bytes
      if (!avatar || (audio && audio.length > MAX_AUDIO)) return false
      // The avatar still moves its mouth while the page is heard.
      if (audio && !await avatarHasVoice(streaming)) {
        if (!warned) note(VOICE_OFF)
        warned = true
        audio = undefined
      }
      const headers = await request(url, 'POST', '/avatar', { type: 'say', lineId: id, text, audio: 'host', ...(audio ? { audioBase64: Buffer.from(audio).toString('base64') } : {}) })
      speaking = headers.get('X-Avatar-Connected') === 'true'
      return speaking && !!audio
    },
    /** The line is no longer wanted. */
    async hush() {
      if (!speaking) return
      speaking = false
      await request(url, 'POST', '/avatar', { type: 'stop' })
    },
  }
}
