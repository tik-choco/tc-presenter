// Passes sent messages to a running TC Streaming (its state server on this
// machine), as subtitles and as lines of its avatar.
import { plainText } from '../src/features/chat/markdown'
import type { TalkItem } from '../src/features/chat/model'

export const STREAMING_URL = 'http://127.0.0.1:8787'
/** TC Streaming's MAX_SUBTITLE_TEXT. */
const MAX_LINE = 2_000

export interface Streaming { url: string; subtitles: boolean; avatar: boolean }

async function request(url: string, method: string, path: string, body?: object): Promise<void> {
  const target = new URL(path, url)
  let response
  try {
    response = await fetch(target, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(5_000) })
  } catch {
    throw new Error(`TC Streaming does not answer at ${target.origin}; start its state server with "npm run server"`)
  }
  await response.body?.cancel()
  if (!response.ok) throw new Error(`TC Streaming refused the request: ${response.status}`)
}

export const checkStreaming = ({ url }: Streaming) => request(url, 'GET', '/health')

export async function streamItem({ url, subtitles, avatar }: Streaming, item: TalkItem): Promise<void> {
  const text = plainText(item.text).slice(0, MAX_LINE).replace(/[\uD800-\uDBFF]$/, '').trim()
  if (!text) return
  const id = item.id.slice(-64)
  if (subtitles) await request(url, 'POST', '/subtitle', { id, text, source: 'core' })
  if (avatar) await request(url, 'POST', '/avatar', { type: 'say', lineId: id, text, audio: 'host' })
}
