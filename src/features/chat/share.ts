// Presenter side of audience sharing. `startShareHost` watches the store and
// keeps every active share announced for as long as the app is open. Only the
// public view of a talk is uploaded, encrypted with the key in its link.
import { createLink, encrypt, linkHash, publicAssets, signHead, toPublic } from './model'
import type { PublicAsset, PublicTalk } from './model'
import { openRoom, store, unpin } from './room'
import type { TalkRoom } from './room'
import { getAsset, getShare, getTalk, listShares, subscribe, updateShare } from './store'
import type { Share } from './store'

export type ShareStatus = 'connecting' | 'ready' | 'error'

interface Host { room: TalkRoom | null; share: Share; status: ShareStatus; joined: boolean; release: AbortController }

const hosts = new Map<string, Host>()
const statusListeners = new Set<() => void>()
const RETRY_MS = 10_000

export function shareStatus(talkId: string): ShareStatus {
  return hosts.get(talkId)?.status ?? 'connecting'
}

export function subscribeShareStatus(listener: () => void): () => void {
  statusListeners.add(listener)
  return () => statusListeners.delete(listener)
}

function setStatus(host: Host, status: ShareStatus): void {
  if (host.status === status) return
  host.status = status
  for (const listener of [...statusListeners]) listener()
}

export function audienceUrl(hash: string): string {
  const url = new URL(window.location.href)
  url.search = ''
  url.hash = hash
  return url.toString()
}

export async function startSharing(talkId: string): Promise<string> {
  const created = (await getShare(talkId)) ? null : await createLink()
  const share = await updateShare(talkId, (current) => (
    current ? { ...current, active: true } : created && { talkId, ...created, active: true, rev: 0, head: null, source: '', cids: {} }
  ))
  if (!share) throw new Error('This talk no longer exists')
  return audienceUrl(linkHash(share.link))
}

export async function stopSharing(talkId: string): Promise<void> {
  const obsolete: string[] = []
  await updateShare(talkId, (share) => {
    if (!share) return null
    obsolete.push(...Object.values(share.cids), ...(share.head ? [share.head.cid] : []))
    return { ...share, active: false, head: null, source: '', cids: {} }
  })
  for (const cid of obsolete) void unpin(cid)
}

/** Uploads and announces the talk if its public view changed since the last announcement. */
async function publish(host: Host): Promise<void> {
  const { talkId, link, privateKey } = host.share
  const talk = await getTalk(talkId)
  if (!talk) return
  const view = toPublic(talk)
  const source = JSON.stringify(view)
  if (host.share.head && host.share.source === source) return

  const cids: Record<string, string> = {}
  for (const { id } of publicAssets(view)) {
    if (cids[id]) continue
    cids[id] = host.share.cids[id] ?? ''
    if (cids[id]) continue
    const blob = await getAsset(id)
    if (!blob) throw new Error('A file of this talk is not on this device yet')
    cids[id] = await store('tc-presenter-talk-file', await encrypt(link.secret, new Uint8Array(await blob.arrayBuffer())))
  }
  const locate = (asset: PublicAsset | null) => asset && { ...asset, cid: cids[asset.id] }
  const snapshot: PublicTalk = { ...view, image: locate(view.image), items: view.items.map((item) => ({ ...item, asset: locate(item.asset) })), ...(view.files ? { files: view.files.map((file) => locate(file)!) } : {}) }
  const cid = await store('tc-presenter-talk', await encrypt(link.secret, new TextEncoder().encode(JSON.stringify(snapshot))))
  const rev = host.share.rev + 1
  const head = await signHead(privateKey, link.room, rev, cid)

  const previous = host.share
  const saved = await updateShare(talkId, (current) => (current?.active ? { ...current, rev, head, source, cids } : null))
  if (!saved) { // stopped or deleted while uploading
    for (const unused of [cid, ...Object.values(cids)]) void unpin(unused)
    return
  }
  host.share = saved
  host.room?.send(head)
  if (previous.head) void unpin(previous.head.cid)
  for (const [id, old] of Object.entries(previous.cids)) if (!cids[id]) void unpin(old)
}

function open(share: Share): Host {
  const host: Host = { room: null, share, status: 'connecting', joined: false, release: new AbortController() }
  const { signal } = host.release
  const run = async () => {
    if (signal.aborted) return
    // Another tab may have announced newer revisions while this one waited.
    host.share = (await getShare(share.talkId)) ?? host.share
    if (signal.aborted) return
    host.room = openRoom(share.link.room, {
      head: () => host.share.head,
      onJoined: () => { host.joined = true; sync() },
      onError: (error) => { console.error('tc-presenter: failed to join the talk room', error); setStatus(host, 'error') },
    })
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
  }
  // One tab announces a talk at a time; the next takes over when it closes.
  if (navigator.locks) navigator.locks.request(`tc-presenter-share:${share.talkId}`, { signal }, run).catch(() => {})
  else void run()
  return host
}

function close(talkId: string, host: Host): void {
  hosts.delete(talkId)
  host.release.abort()
  host.room?.close()
}

async function syncOnce(): Promise<void> {
  const active = new Map((await listShares()).filter((share) => share.active).map((share) => [share.talkId, share]))
  for (const [talkId, host] of hosts) if (!active.has(talkId)) close(talkId, host)
  for (const [talkId, share] of active) if (!hosts.has(talkId)) hosts.set(talkId, open(share))
  for (const host of hosts.values()) {
    if (!host.joined) {
      // A tab waiting for the lock relies on the announcing tab.
      if (!host.room && active.get(host.share.talkId)?.head) setStatus(host, 'ready')
      continue
    }
    try {
      await publish(host)
      setStatus(host, 'ready')
    } catch (error) {
      console.error('tc-presenter: failed to share a talk', error)
      setStatus(host, 'error')
      clearTimeout(retry)
      retry = setTimeout(sync, RETRY_MS)
    }
  }
}

let retry: ReturnType<typeof setTimeout> | undefined
let running = false
let again = false

/** Coalesces changes; revisions are produced strictly one after another. */
function sync(): void {
  if (running) { again = true; return }
  running = true
  void (async () => {
    do {
      again = false
      await syncOnce().catch((error) => console.error('tc-presenter: talk sharing failed', error))
    } while (again)
    running = false
  })()
}

let started = false
export function startShareHost(): void {
  if (started) return
  started = true
  subscribe(sync)
  sync()
}
