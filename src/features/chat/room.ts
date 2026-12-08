// Network plumbing shared by the presenter's and the audience's side of a talk.
import { EVENT_PEER_CONNECTED, storage_add_pinned, storage_pin, storage_unpin } from '@tik-choco/mistlib-web'
import { createSharedNode } from '../../lib/aiNetwork'
import { DELIVERY_RELIABLE, decodeRawPayload, getNode, isRawEvent, localNodeId, storage_get } from '../../lib/mistNode'
import type { TalkHead } from './model'

export const TALK_REQUEST = { type: 'tc-presenter:talk-request', v: 1 } as const
const FETCH_TIMEOUT_MS = 60_000
const REPLY_INTERVAL_MS = 1_000
const RETRY_MS = 5_000

export interface TalkRoom { send(message: object): void; close(): void }

/** Joins `room`, retrying until closed, and answers talk requests with the current head. */
export function openRoom(room: string, options: {
  head: () => TalkHead | null
  onJoined: () => void
  onMessage?: (message: unknown) => void
  onError: (error: unknown) => void
}): TalkRoom {
  const handle = createSharedNode(localNodeId())
  const answered = new Map<string, number>()
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const send = (message: object, to: string | null = null) => {
    if (!closed) handle.sendMessage(to, new TextEncoder().encode(JSON.stringify(message)), DELIVERY_RELIABLE, room)
  }
  const answer = (peer: string) => {
    const head = options.head()
    const now = Date.now()
    if (!head || now - (answered.get(peer) ?? 0) < REPLY_INTERVAL_MS) return
    answered.set(peer, now)
    send(head, peer)
  }

  handle.onEvent((type, from, payload, eventRoom) => {
    if (closed || (eventRoom && eventRoom !== room)) return
    if (type === EVENT_PEER_CONNECTED) answer(from)
    if (!isRawEvent(type)) return
    const message = decodeRawPayload(payload)
    if (message && typeof message === 'object' && 'type' in message && message.type === TALK_REQUEST.type) answer(from)
    else options.onMessage?.(message)
  })

  async function join(): Promise<void> {
    try {
      await handle.init()
      if (closed) return
      await handle.joinRoom(room)
      if (!closed) options.onJoined()
    } catch (error) {
      if (closed) return
      options.onError(error)
      timer = setTimeout(join, RETRY_MS)
    }
  }
  void join()

  return {
    send,
    close() {
      closed = true
      clearTimeout(timer)
      handle.leaveRoom(room)
    },
  }
}

export async function store(name: string, bytes: Uint8Array): Promise<string> {
  await getNode()
  return storage_add_pinned(name, bytes)
}

export async function fetchCid(cid: string): Promise<Uint8Array<ArrayBuffer>> {
  await getNode()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out')), FETCH_TIMEOUT_MS) })
  try {
    return new Uint8Array(await Promise.race([storage_get(cid), timeout]))
  } finally {
    clearTimeout(timer)
  }
}

/** Keeps fetched content so this device can serve it to others. Best effort. */
export const pin = (cid: string): Promise<void> => getNode().then(() => storage_pin(cid)).catch(() => {})
export const unpin = (cid: string): Promise<void> => getNode().then(() => storage_unpin(cid)).catch(() => {})
