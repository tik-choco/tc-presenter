// Audience side of a shared talk: follows the presenter's signed heads, keeps
// a local copy for later, and passes the latest head on to other viewers.
import { assetId, decrypt, parsePublic, publicAssets, verifyHead } from './model'
import type { PublicAsset, PublicTalk, TalkHead, TalkLink } from './model'
import { TALK_REQUEST, fetchCid, openRoom, pin, unpin } from './room'
import { getReceived, hasAsset, putAsset, putReceived } from './store'

const REQUEST_MS = 3_000
const REFRESH_MS = 15_000
const RETRY_MS = 5_000

export interface ViewerState { talk: PublicTalk | null; phase: 'connecting' | 'connected' | 'error' }

export function followTalk(link: TalkLink, onChange: (state: ViewerState) => void): () => void {
  let state: ViewerState = { talk: null, phase: 'connecting' }
  let current: TalkHead | null = null
  let wanted: TalkHead | null = null
  let loading = false
  let closed = false
  const pending = new Set<string>()
  const timers = new Set<ReturnType<typeof setTimeout>>()

  const update = (patch: Partial<ViewerState>) => {
    state = { ...state, ...patch }
    if (!closed) onChange(state)
  }
  const later = (work: () => void, ms: number) => {
    const timer = setTimeout(() => { timers.delete(timer); if (!closed) work() }, ms)
    timers.add(timer)
  }

  async function loadAsset(asset: PublicAsset): Promise<void> {
    if (closed || !asset.cid || pending.has(asset.id)) return
    pending.add(asset.id)
    try {
      if (!(await hasAsset(asset.id))) {
        const bytes = await decrypt(link.secret, await fetchCid(asset.cid))
        if (bytes.length !== asset.size || (await assetId(bytes)) !== asset.id) throw new Error('File does not match the talk')
        if (closed) return
        await putAsset(asset.id, new Blob([bytes], { type: asset.mime }))
      }
      void pin(asset.cid)
    } catch (error) {
      console.warn('tc-presenter: a file of the talk is not available yet', error)
      later(() => {
        // The presenter may have removed the file, or announced a new copy of it.
        const latest = state.talk && publicAssets(state.talk).find(({ id }) => id === asset.id)
        if (latest) void loadAsset(latest)
      }, RETRY_MS)
    } finally {
      pending.delete(asset.id)
    }
  }

  function show(head: TalkHead, talk: PublicTalk): void {
    if (current && current.cid !== head.cid) void unpin(current.cid)
    current = head
    void pin(head.cid)
    update({ talk })
    for (const asset of publicAssets(talk)) void loadAsset(asset)
  }

  async function loadWanted(): Promise<void> {
    if (loading) return
    loading = true
    while (!closed && wanted && wanted.rev > (current?.rev ?? 0)) {
      const head: TalkHead = wanted
      try {
        const bytes = await decrypt(link.secret, await fetchCid(head.cid))
        const talk = parsePublic(JSON.parse(new TextDecoder().decode(bytes)))
        if (closed) break
        show(head, talk)
        await putReceived({ room: link.room, link, head, talk, receivedAt: Date.now() })
          .catch((error) => console.error('tc-presenter: could not keep a copy of the talk', error))
      } catch (error) {
        console.warn('tc-presenter: could not load the latest talk', error)
        // Move straight on if something newer was announced meanwhile.
        if (wanted === head) { later(() => void loadWanted(), RETRY_MS); break }
      }
    }
    loading = false
  }

  async function receive(message: unknown): Promise<void> {
    const head = await verifyHead(message, link, Math.max(current?.rev ?? 0, wanted?.rev ?? 0))
    if (!head || head.rev <= Math.max(current?.rev ?? 0, wanted?.rev ?? 0)) return
    wanted = head
    void loadWanted()
  }

  function start(): () => void {
    const room = openRoom(link.room, {
      head: () => current,
      onJoined: () => { update({ phase: 'connected' }); poll() },
      onMessage: (message) => void receive(message),
      onError: () => update({ phase: 'error' }),
    })
    const poll = () => {
      room.send(TALK_REQUEST)
      later(poll, current ? REFRESH_MS : REQUEST_MS)
    }
    return () => room.close()
  }

  let stop: (() => void) | undefined
  getReceived(link.room).catch(() => undefined).then((saved) => {
    if (closed) return
    if (saved) show(saved.head, saved.talk)
    stop = start()
  })

  return () => {
    closed = true
    for (const timer of timers) clearTimeout(timer)
    stop?.()
  }
}
