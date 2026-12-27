// The page's one MistNode is mistseed's shared node. This module configures it
// and adapts it to mistai, which owns the reference counts of its room handles.
import { EVENT_RAW, storage_get, DELIVERY_RELIABLE, type DeliveryMethod, type MistNode } from '@tik-choco/mistlib-web'
import { acquireExtraRoom, configureNode, currentNodeId, ensureNode, subscribeRoom, type ExtraRoomNode } from '@tik-choco/mistseed/node'
import { mistSignalingConfig } from '@tik-choco/mistseed/signaling'

export { DELIVERY_RELIABLE, storage_get }
export { currentNodeId as localNodeId, ensureNode as getNode }

const app = 'tc-presenter'
const nodeIdKey = `${app}:node-id`

// Two pages with the same id cut each other off in a room. The browser copies
// sessionStorage, where mistseed keeps the id, into duplicated tabs and windows
// opened from this one, so every page starts with a new id.
try {
  sessionStorage.removeItem(nodeIdKey)
} catch {
  // Without storage, mistseed makes an id for this page only.
}
configureNode({ app, nodeIdKey })

/** Meets peers only through these Nostr relays. Throws once the node or its id has been used. */
export function useRelays(urls: string[]): void {
  if (!urls.length) return
  const { signaling } = mistSignalingConfig()
  configureNode({ app, nodeIdKey, config: { signaling: { ...signaling, mode: 'nostr', nostr: { ...signaling.nostr, relays: urls } } } })
}

type EventListener = (eventType: number, fromId: string, payload: unknown, roomId: string) => void

export function decodeRawPayload(payload: unknown): unknown | null {
  try {
    const bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload as ArrayBuffer)
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
}

export function isRawEvent(eventType: number): boolean {
  return eventType === EVENT_RAW
}

let roomNode: ExtraRoomNode | null = null

/**
 * The node as mistseed's room leases see it. They leave a room whose join failed,
 * and the engine throws for a room it is not in, which would hide why the join failed.
 */
function leaseNode(node: MistNode): ExtraRoomNode {
  return roomNode ??= {
    joinRoom: (room) => node.joinRoom(room),
    joinRoomAsync: (room) => node.joinRoomAsync(room),
    isRoomJoined: (room) => node.isRoomJoined(room),
    leaveRoom: (room) => {
      try {
        node.leaveRoom(room)
      } catch (error) {
        console.debug('tc-presenter: the room was not left', error)
      }
    },
  }
}

/**
 * Room memberships on the shared node. Unlike mistseed's own adapter for mistai,
 * `joinRoom` reports when the room is usable or why it is not, so callers can retry.
 */
export class SharedMistNode {
  private node: MistNode | null = null
  private handler: EventListener = () => {}
  private rooms = new Map<string, { ready: Promise<void>; leave: () => void }>()

  async init(): Promise<void> { this.node = await ensureNode() }
  onEvent(handler: EventListener): void { this.handler = handler }

  async joinRoom(roomId: string): Promise<void> {
    if (!this.node) throw new Error('joinRoom() called before init() resolved')
    let room = this.rooms.get(roomId)
    if (!room) {
      const lease = acquireExtraRoom(leaseNode(this.node), roomId)
      const unsubscribe = subscribeRoom(roomId, (type, from, payload) => this.handler(type, from, payload, roomId))
      room = { ready: lease.ready ?? Promise.resolve(), leave: () => { unsubscribe(); lease.release() } }
      this.rooms.set(roomId, room)
    }
    try {
      await room.ready
    } catch (error) {
      // The next attempt needs a new lease.
      if (this.rooms.get(roomId) === room) this.leaveRoom(roomId)
      throw error
    }
  }

  leaveRoom(roomId?: string): void {
    for (const id of roomId === undefined ? [...this.rooms.keys()] : [roomId]) {
      this.rooms.get(id)?.leave()
      this.rooms.delete(id)
    }
  }

  sendMessage(toId: string | null | undefined, payload: Parameters<MistNode['sendMessage']>[1], delivery?: DeliveryMethod, roomId?: string): void {
    this.node?.sendMessage(toId, payload, delivery, roomId)
  }
}
