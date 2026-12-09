// Pure data model of chat-style talks: merging, validation, the public view
// the audience receives and the signed announcement that points to it.
// Free of DOM, storage and network imports so scripts/test-chat.mjs can load it.

export type TalkStatus = 'draft' | 'live' | 'ended'
export type ItemKind = 'markdown' | 'image' | 'video'

/** `id` is `f:` + SHA-256 of the bytes, which also names the vault part. */
export interface Asset { id: string; mime: string; size: number }

/** Frame of a message: percent of the timeline's width, and the least height in em (0: as tall as the content). */
export interface ItemSize { width: number; height: number }

export interface TalkMeta {
  title: string
  name: string
  image: Asset | null
  showName: boolean
  showImage: boolean
  updatedAt: number
}

export interface TalkItem {
  id: string
  kind: ItemKind
  /** Markdown body, or the caption of an image/video. */
  text: string
  asset: Asset | null
  /** Set by the presenter; without it the frame fits the content. */
  size?: ItemSize
  /** Position among prepared items. Published items sort by `publishedAt`. */
  order: number
  publishedAt: number | null
  updatedAt: number
}

export interface Talk {
  id: string
  createdAt: number
  meta: TalkMeta
  phase: { status: TalkStatus; updatedAt: number }
  items: TalkItem[]
  /** Ids of deleted items. Ids are never reused, so a deletion always wins. */
  removed: string[]
}

export interface TalkState { talks: Talk[]; deleted: string[] }

/** `cid` locates the encrypted bytes; it only exists in a shared snapshot. */
export type PublicAsset = Asset & { cid?: string }
export interface PublicItem { id: string; kind: ItemKind; text: string; asset: PublicAsset | null; size?: ItemSize; publishedAt: number }
export interface PublicTalk {
  v: 1
  title: string
  status: TalkStatus
  name: string
  image: PublicAsset | null
  items: PublicItem[]
}

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']
export const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime']
/** MistVault's attachment limit (DEFAULT_MAX_PART_BYTES), so every file can be backed up. */
export const MAX_ASSET_BYTES = 32 * 1024 * 1024 - 64 * 1024
export const MAX_TEXT = 100_000
export const MAX_TITLE = 300
export const MAX_NAME = 64
export const MAX_ITEMS = 5_000
export const MIN_WIDTH = 15
export const MAX_HEIGHT = 60
const MAX_IDS = 100_000

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const byId = (a: { id: string }, b: { id: string }) => compare(a.id, b.id)

export function kindForMime(mime: string): 'image' | 'video' | null {
  return IMAGE_TYPES.includes(mime) ? 'image' : VIDEO_TYPES.includes(mime) ? 'video' : null
}

/** A timestamp that is newer than `previous` even when the clock is behind. */
export function nextTime(previous = 0): number {
  return Math.max(Date.now(), previous + 1)
}

export function createTalk(title: string, profile?: Partial<TalkMeta>): Talk {
  const now = Date.now()
  return {
    id: crypto.randomUUID(),
    createdAt: now,
    meta: { name: '', image: null, showName: true, showImage: true, ...profile, title, updatedAt: now },
    phase: { status: 'draft', updatedAt: now },
    items: [],
    removed: [],
  }
}

export function preparedItems(talk: Talk): TalkItem[] {
  return talk.items.filter((item) => item.publishedAt === null).sort((a, b) => a.order - b.order || byId(a, b))
}

export function publishedItems(talk: Talk): TalkItem[] {
  return talk.items.filter((item) => item.publishedAt !== null).sort((a, b) => a.publishedAt! - b.publishedAt! || byId(a, b))
}

export function lastChange(talk: Talk): number {
  return talk.items.reduce((latest, item) => Math.max(latest, item.updatedAt), Math.max(talk.meta.updatedAt, talk.phase.updatedAt))
}

/** How talks and messages are described to AI agents (lib/agentTools) and by the CLI's --json. */
export const describeTalk = (talk: Talk) => ({
  talkId: talk.id, title: talk.meta.title, status: talk.phase.status,
  sent: publishedItems(talk).length, prepared: preparedItems(talk).length, updatedAt: lastChange(talk),
})
export const describeItem = (item: TalkItem) => ({ id: item.id, kind: item.kind, markdown: item.text, sent: item.publishedAt !== null })

// ---- Edits (each returns a new talk) ------------------------------------

export type NewItem = Pick<TalkItem, 'kind' | 'text' | 'asset'>

export const textItem = (text: string): NewItem => ({ kind: 'markdown', text, asset: null })
export const mediaItem = ({ asset }: { asset: Asset }, text = ''): NewItem => ({ kind: kindForMime(asset.mime)!, text, asset })

/** Adds items to the queue before `beforeId` (default: at its end), or sends them right away. */
export function addItems(talk: Talk, added: NewItem[], { publish = false, beforeId = null }: { publish?: boolean; beforeId?: string | null } = {}): Talk {
  if (talk.items.length + added.length > MAX_ITEMS) throw new Error(`A presentation can have up to ${MAX_ITEMS} items`)
  const items = added.map((item) => ({ ...item, id: crypto.randomUUID(), order: 0, publishedAt: null, updatedAt: Date.now() }))
  const next = arrange({ ...talk, items: [...talk.items, ...items] }, items.map((item) => item.id), beforeId)
  return publish ? items.reduce((current, item) => publishItem(current, item.id), next) : next
}

/** Moves prepared items, in the given order, before `beforeId` or to the end. */
function arrange(talk: Talk, ids: string[], beforeId: string | null): Talk {
  const queue = preparedItems(talk).map((item) => item.id).filter((id) => !ids.includes(id))
  const at = beforeId === null ? -1 : queue.indexOf(beforeId)
  queue.splice(at < 0 ? queue.length : at, 0, ...ids)
  const orders = new Map(queue.map((id, index) => [id, index + 1]))
  return {
    ...talk,
    items: talk.items.map((item) => {
      const order = orders.get(item.id)
      return order === undefined || order === item.order ? item : { ...item, order, updatedAt: nextTime(item.updatedAt) }
    }),
  }
}

export function moveItem(talk: Talk, id: string, beforeId: string | null): Talk {
  return id === beforeId || !talk.items.some((item) => item.id === id && item.publishedAt === null) ? talk : arrange(talk, [id], beforeId)
}

/** Undoes a deletion. Deleted ids stay deleted everywhere, so the item returns under a new one. */
export function restoreItem(talk: Talk, item: TalkItem): Talk {
  return { ...talk, items: [...talk.items, { ...item, id: crypto.randomUUID(), updatedAt: nextTime(item.updatedAt) }] }
}

/** Publishes at the end of the timeline; the first one takes a draft live. */
export function publishItem(talk: Talk, id: string): Talk {
  if (!talk.items.some((item) => item.id === id && item.publishedAt === null)) return talk
  const publishedAt = nextTime(talk.items.reduce((latest, item) => Math.max(latest, item.publishedAt ?? 0), 0))
  const next = {
    ...talk,
    items: talk.items.map((item) => (item.id === id ? { ...item, publishedAt, updatedAt: nextTime(item.updatedAt) } : item)),
  }
  return talk.phase.status === 'draft' ? setStatus(next, 'live') : next
}

/** Takes the newest item back to the front of the queue. A sent id stays sent everywhere, so it returns under a new one. */
export function withdrawLast(talk: Talk): Talk {
  const last = publishedItems(talk).at(-1)
  if (!last) return talk
  const item = { ...last, id: crypto.randomUUID(), publishedAt: null, updatedAt: nextTime(last.updatedAt) }
  const next = removeItem(talk, last.id)
  return arrange({ ...next, items: [...next.items, item] }, [item.id], preparedItems(talk)[0]?.id ?? null)
}

export function editItem(talk: Talk, id: string, text: string): Talk {
  return { ...talk, items: talk.items.map((item) => (item.id === id ? { ...item, text, updatedAt: nextTime(item.updatedAt) } : item)) }
}

/** `null` lets the frame fit its content again. */
export function resizeItem(talk: Talk, id: string, size: ItemSize | null): Talk {
  return { ...talk, items: talk.items.map((item) => (item.id === id ? normalizeItem({ ...item, size: size ? clampSize(size) : undefined, updatedAt: nextTime(item.updatedAt) }) : item)) }
}

export function clampSize({ width, height }: ItemSize): ItemSize {
  return { width: Math.round(Math.min(100, Math.max(MIN_WIDTH, width))), height: Math.round(Math.min(MAX_HEIGHT, Math.max(0, height)) * 10) / 10 }
}

export function sizeStyle(size: ItemSize | undefined): string | undefined {
  return size && `width:${size.width}%;min-height:${size.height}em`
}

export function removeItem(talk: Talk, id: string): Talk {
  return { ...talk, items: talk.items.filter((item) => item.id !== id), removed: [...new Set([...talk.removed, id])].sort(compare) }
}

export function setMeta(talk: Talk, patch: Partial<Omit<TalkMeta, 'updatedAt'>>): Talk {
  return { ...talk, meta: { ...talk.meta, ...patch, updatedAt: nextTime(talk.meta.updatedAt) } }
}

export function setStatus(talk: Talk, status: TalkStatus): Talk {
  return { ...talk, phase: { status, updatedAt: nextTime(talk.phase.updatedAt) } }
}

// ---- Merge (commutative, associative, idempotent) ------------------------

function newer<T extends { updatedAt: number }>(a: T, b: T): T {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b
  return JSON.stringify(a) >= JSON.stringify(b) ? a : b
}

function mergeTalk(a: Talk, b: Talk): Talk {
  const removed = new Set([...a.removed, ...b.removed])
  const items = new Map<string, TalkItem>()
  for (const item of [...a.items, ...b.items]) {
    if (removed.has(item.id)) continue
    const other = items.get(item.id)
    if (!other) { items.set(item.id, item); continue }
    // Nothing unpublishes an item, so an edit made elsewhere cannot either.
    // Compared without publishedAt, which is merged on its own.
    const { publishedAt: p, ...left } = other
    const { publishedAt: q, ...right } = item
    items.set(item.id, normalizeItem({ ...newer(left, right), publishedAt: p === null ? q : q === null ? p : Math.min(p, q) }))
  }
  return {
    id: a.id,
    createdAt: Math.min(a.createdAt, b.createdAt),
    meta: newer(a.meta, b.meta),
    phase: newer(a.phase, b.phase),
    items: [...items.values()].sort(byId),
    removed: [...removed].sort(compare),
  }
}

/** Fixed key order: `newer` breaks ties on the serialized form. */
function normalizeAsset(asset: Asset | null): Asset | null {
  return asset && { id: asset.id, mime: asset.mime, size: asset.size }
}
function normalizeSize(size: ItemSize | undefined): { size?: ItemSize } {
  return size ? { size: { width: size.width, height: size.height } } : {}
}
/** `size` precedes `order` so that a tie with a version that dropped it keeps it. */
function normalizeItem({ id, kind, text, asset, size, order, publishedAt, updatedAt }: TalkItem): TalkItem {
  return { id, kind, text, asset: normalizeAsset(asset), ...normalizeSize(size), order, publishedAt, updatedAt }
}
export function normalizeTalk(talk: Talk): Talk {
  const { title, name, image, showName, showImage, updatedAt } = talk.meta
  return {
    id: talk.id,
    createdAt: talk.createdAt,
    meta: { title, name, image: normalizeAsset(image), showName, showImage, updatedAt },
    phase: { status: talk.phase.status, updatedAt: talk.phase.updatedAt },
    items: talk.items.map(normalizeItem).sort(byId),
    removed: [...new Set(talk.removed)].sort(compare),
  }
}

export function mergeState(a: TalkState, b: TalkState): TalkState {
  const deleted = new Set([...a.deleted, ...b.deleted])
  const talks = new Map<string, Talk>()
  for (const raw of [...a.talks, ...b.talks]) {
    if (deleted.has(raw.id)) continue
    const talk = normalizeTalk(raw)
    const other = talks.get(talk.id)
    talks.set(talk.id, other ? mergeTalk(other, talk) : talk)
  }
  return { talks: [...talks.values()].sort(byId), deleted: [...deleted].sort(compare) }
}

export function talkAssets(talk: Talk): Asset[] {
  return [talk.meta.image, ...talk.items.map((item) => item.asset)].filter((asset) => asset !== null)
}

export function publicAssets(talk: PublicTalk): PublicAsset[] {
  return [talk.image, ...talk.items.map((item) => item.asset)].filter((asset) => asset !== null)
}

// ---- Validation of data from the vault and from peers --------------------

function fail(what: string): never {
  throw new Error(`Invalid talk data: ${what}`)
}
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('object')
  return value as Record<string, unknown>
}
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max) fail('text')
  return value
}
function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[\w-]{1,128}$/.test(value)) fail('id')
  return value
}
function time(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) fail('time')
  return value
}
function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') fail('flag')
  return value
}
function list(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) fail('list')
  return value
}
function unique<T extends { id: string }>(values: T[]): T[] {
  if (new Set(values.map((value) => value.id)).size !== values.length) fail('duplicate id')
  return values
}
function status(value: unknown): TalkStatus {
  if (value !== 'draft' && value !== 'live' && value !== 'ended') fail('status')
  return value
}
function asset(value: unknown, kind: ItemKind): Asset | null {
  if (kind === 'markdown') {
    if (value !== null) fail('asset')
    return null
  }
  const raw = record(value)
  const mime = text(raw.mime, 100)
  if (typeof raw.id !== 'string' || !/^f:[0-9a-f]{64}$/.test(raw.id) || kindForMime(mime) !== kind) fail('asset')
  const size = time(raw.size)
  if (size > MAX_ASSET_BYTES) fail('asset size')
  return { id: raw.id, mime, size }
}
function frame(value: unknown): { size?: ItemSize } {
  if (value === undefined) return {}
  const { width, height } = record(value)
  if (typeof width !== 'number' || !(width >= MIN_WIDTH && width <= 100)) fail('width')
  if (typeof height !== 'number' || !(height >= 0 && height <= MAX_HEIGHT)) fail('height')
  return { size: { width, height } }
}
function content(raw: Record<string, unknown>) {
  const kind = raw.kind
  if (kind !== 'markdown' && kind !== 'image' && kind !== 'video') fail('kind')
  return { id: identifier(raw.id), kind: kind as ItemKind, text: text(raw.text, MAX_TEXT), asset: asset(raw.asset, kind as ItemKind), ...frame(raw.size) }
}
const profileImage = (value: unknown) => (value === null ? null : asset(value, 'image'))

export function parseState(value: unknown): TalkState {
  const root = record(value)
  const talks = list(root.talks, MAX_ITEMS).map((entry): Talk => {
    const raw = record(entry)
    const meta = record(raw.meta)
    const phase = record(raw.phase)
    return {
      id: identifier(raw.id),
      createdAt: time(raw.createdAt),
      meta: {
        title: text(meta.title, MAX_TITLE),
        name: text(meta.name, MAX_NAME),
        image: profileImage(meta.image),
        showName: flag(meta.showName),
        showImage: flag(meta.showImage),
        updatedAt: time(meta.updatedAt),
      },
      phase: { status: status(phase.status), updatedAt: time(phase.updatedAt) },
      items: unique(list(raw.items, MAX_ITEMS).map((entry): TalkItem => {
        const item = record(entry)
        return {
          ...content(item),
          order: time(item.order),
          publishedAt: item.publishedAt === null ? null : time(item.publishedAt),
          updatedAt: time(item.updatedAt),
        }
      })),
      removed: list(raw.removed, MAX_IDS).map(identifier),
    }
  })
  const state = { talks: unique(talks), deleted: list(root.deleted, MAX_IDS).map(identifier) }
  return mergeState(state, { talks: [], deleted: [] })
}

/** What an audience may see: published items, and only the profile parts that are switched on. */
export function toPublic(talk: Talk): PublicTalk {
  const { title, name, image, showName, showImage } = talk.meta
  return {
    v: 1,
    title,
    status: talk.phase.status,
    name: showName ? name : '',
    image: showImage ? normalizeAsset(image) : null,
    items: publishedItems(talk).map(({ id, kind, text, asset, size, publishedAt }) => (
      { id, kind, text, asset: normalizeAsset(asset), ...normalizeSize(size), publishedAt: publishedAt! }
    )),
  }
}

const CID = /^[A-Za-z0-9:_-]{1,128}$/

export function parsePublic(value: unknown): PublicTalk {
  const root = record(value)
  if (root.v !== 1) fail('version')
  const located = (parsed: Asset | null, raw: unknown): PublicAsset | null => {
    if (!parsed) return null
    const { cid } = record(raw)
    if (typeof cid !== 'string' || !CID.test(cid)) fail('cid')
    return { ...parsed, cid }
  }
  return {
    v: 1,
    title: text(root.title, MAX_TITLE),
    status: status(root.status),
    name: text(root.name, MAX_NAME),
    image: located(profileImage(root.image), root.image),
    items: unique(list(root.items, MAX_ITEMS).map((entry) => {
      const item = record(entry)
      const parsed = content(item)
      return { ...parsed, asset: located(parsed.asset, item.asset), publishedAt: time(item.publishedAt) }
    })),
  }
}

// ---- Audience link, encryption and signed heads --------------------------

const LINK_PREFIX = '#talk='
const HEAD_TYPE = 'tc-presenter:talk-head'

/** Room to meet in, Ed25519 key of the presenter, and AES key of the content. */
export interface TalkLink { room: string; publicKey: string; secret: string }

export interface TalkHead { type: typeof HEAD_TYPE; v: 1; room: string; rev: number; cid: string; sig: string }

export function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0))
}

export function linkHash({ room, publicKey, secret }: TalkLink): string {
  return `${LINK_PREFIX}${room}.${publicKey}.${secret}`
}

export function parseLinkHash(hash: string): TalkLink | null {
  const match = /^#talk=(tc-presenter-talk-[0-9a-f]{32})\.([\w-]{43})\.([\w-]{43})$/.exec(hash)
  return match && { room: match[1], publicKey: match[2], secret: match[3] }
}

/** The app keeps the key inside the browser; the CLI has to store it itself. */
export async function createLink(extractable = false): Promise<{ link: TalkLink; privateKey: CryptoKey }> {
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  const pair = await crypto.subtle.generateKey('Ed25519', extractable, ['sign', 'verify']) as CryptoKeyPair
  return {
    privateKey: pair.privateKey,
    link: {
      room: `tc-presenter-talk-${hex}`,
      publicKey: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
      secret: toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
    },
  }
}

const signedBytes = (room: string, rev: number, cid: string) => new TextEncoder().encode(JSON.stringify([HEAD_TYPE, 1, room, rev, cid]))

export async function signHead(privateKey: CryptoKey, room: string, rev: number, cid: string): Promise<TalkHead> {
  const sig = await crypto.subtle.sign('Ed25519', privateKey, signedBytes(room, rev, cid))
  return { type: HEAD_TYPE, v: 1, room, rev, cid, sig: toBase64Url(new Uint8Array(sig)) }
}

/** Returns the head only if the link's presenter signed it and it is newer than `afterRev`. */
export async function verifyHead(value: unknown, link: TalkLink, afterRev: number): Promise<TalkHead | null> {
  try {
    const { type, v, room, rev, cid, sig } = record(value)
    if (type !== HEAD_TYPE || v !== 1 || room !== link.room || time(rev) <= afterRev) return null
    if (typeof cid !== 'string' || !CID.test(cid) || typeof sig !== 'string') return null
    const key = await crypto.subtle.importKey('raw', fromBase64Url(link.publicKey), 'Ed25519', false, ['verify'])
    const valid = await crypto.subtle.verify('Ed25519', key, fromBase64Url(sig), signedBytes(link.room, rev as number, cid))
    return valid ? { type: HEAD_TYPE, v: 1, room: link.room, rev: rev as number, cid, sig } : null
  } catch {
    return null
  }
}

const contentKey = (secret: string, use: 'encrypt' | 'decrypt') => crypto.subtle.importKey('raw', fromBase64Url(secret), 'AES-GCM', false, [use])

export async function encrypt(secret: string, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await contentKey(secret, 'encrypt'), bytes)
  const result = new Uint8Array(12 + sealed.byteLength)
  result.set(iv)
  result.set(new Uint8Array(sealed), 12)
  return result
}

export async function decrypt(secret: string, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, await contentKey(secret, 'decrypt'), bytes.subarray(12)))
}

export async function assetId(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return `f:${[...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}
