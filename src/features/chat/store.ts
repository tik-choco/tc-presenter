// IndexedDB persistence for presentations. Every edit is one read-modify-
// write transaction, so rapid edits and edits from several tabs never
// overwrite each other. Unlike lib/kv.ts, failures are thrown so the UI can
// report that something was not saved.
import { mergeState, normalizeTalk, publicAssets, talkAssets } from './model'
import type { Asset, PublicTalk, Talk, TalkHead, TalkLink, TalkState } from './model'

const DB_NAME = 'tc-presenter-talks'
const STORES = ['talks', 'deleted', 'assets', 'shares', 'received'] as const
type StoreName = (typeof STORES)[number]

/** This browser's right to announce a talk. Never leaves the device. */
export interface Share {
  talkId: string
  link: TalkLink
  privateKey: CryptoKey
  active: boolean
  rev: number
  /** Latest announcement and the public JSON it was made from. */
  head: TalkHead | null
  source: string
  /** Asset id -> CID of its encrypted copy. */
  cids: Record<string, string>
}

/** A talk received through an audience link. */
export interface Received { room: string; link: TalkLink; head: TalkHead; talk: PublicTalk; receivedAt: number }

export interface AssetData { asset: Asset; blob: Blob }

let database: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('talks', { keyPath: 'id' })
      request.result.createObjectStore('deleted')
      request.result.createObjectStore('assets')
      request.result.createObjectStore('shares', { keyPath: 'talkId' })
      request.result.createObjectStore('received', { keyPath: 'room' })
    }
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); database = null }
      request.result.onclose = () => { database = null }
      resolve(request.result)
    }
    request.onerror = () => reject(request.error)
  }).catch((error) => { database = null; throw error })
  return database
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** Runs `work` in one transaction and resolves once it is committed. `work` may only await its requests. */
async function transact<T>(mode: IDBTransactionMode, work: (tx: IDBTransaction) => Promise<T>, stores: readonly StoreName[] = STORES): Promise<T> {
  const tx = (await open()).transaction(stores, mode)
  const committed = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('Storage transaction aborted'))
  })
  committed.catch(() => {})
  try {
    const result = await work(tx)
    await committed
    return result
  } catch (error) {
    try { tx.abort() } catch { /* already finished */ }
    throw error
  }
}

// ---- Change notifications -------------------------------------------------

const listeners = new Set<() => void>()
const editListeners = new Set<() => void>()
// Without a database (in the CLI) there is nothing to tell, and the channel would keep the process running.
const channel = typeof BroadcastChannel === 'undefined' || typeof indexedDB === 'undefined' ? null : new BroadcastChannel('tc-presenter-talks-v1')
const emit = () => { for (const listener of [...listeners]) listener() }
const notifyEdit = () => { for (const listener of [...editListeners]) listener() }
// The audience window has no vault of its own; the app's windows save its edits.
if (channel) channel.onmessage = ({ data }) => { emit(); if (data === 'edited') notifyEdit() }

function changed(edited = false): void {
  emit()
  channel?.postMessage(edited ? 'edited' : null)
  if (edited) notifyEdit()
}

/** Any change to stored talks, assets or shares, including from other tabs. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Edits the user made, in any window: restoring a vault must not schedule another save. */
export function subscribeEdits(listener: () => void): () => void {
  editListeners.add(listener)
  return () => editListeners.delete(listener)
}

// ---- Talks ----------------------------------------------------------------

async function collectAssets(tx: IDBTransaction): Promise<void> {
  const talks = await done<Talk[]>(tx.objectStore('talks').getAll())
  const received = await done<Received[]>(tx.objectStore('received').getAll())
  const used = new Set([...talks.flatMap(talkAssets), ...received.flatMap((entry) => publicAssets(entry.talk))].map((asset) => asset.id))
  const assets = tx.objectStore('assets')
  for (const id of await done(assets.getAllKeys())) if (!used.has(String(id))) assets.delete(id)
}

async function readAll(tx: IDBTransaction): Promise<TalkState> {
  const talks = await done<Talk[]>(tx.objectStore('talks').getAll())
  const deleted = await done(tx.objectStore('deleted').getAllKeys())
  return { talks, deleted: deleted.map(String) }
}

export const readState = (): Promise<TalkState> => transact('readonly', readAll, ['talks', 'deleted'])
export const listTalks = async (): Promise<Talk[]> => (await readState()).talks
export const getTalk = (id: string): Promise<Talk | undefined> => transact('readonly', (tx) => done(tx.objectStore('talks').get(id)), ['talks'])

export async function addTalk(talk: Talk, files: AssetData[] = []): Promise<void> {
  await transact('readwrite', async (tx) => {
    tx.objectStore('talks').add(normalizeTalk(talk))
    for (const { asset, blob } of files) tx.objectStore('assets').put(blob, asset.id)
  }, ['talks', 'assets'])
  // Best effort: ask the browser not to evict talks when the disk fills up.
  void navigator.storage?.persist?.().catch(() => {})
  changed(true)
}

/** Applies `edit` to the stored talk, saving the files it refers to with it. */
export async function updateTalk(id: string, edit: (talk: Talk) => Talk, files: AssetData[] = []): Promise<void> {
  await transact('readwrite', async (tx) => {
    const talks = tx.objectStore('talks')
    const talk = await done<Talk | undefined>(talks.get(id))
    if (!talk) throw new Error('This talk no longer exists')
    const next = edit(talk)
    for (const { asset, blob } of files) tx.objectStore('assets').put(blob, asset.id)
    if (next !== talk) talks.put(normalizeTalk(next))
    if (talkAssets(next).length < talkAssets(talk).length || next.meta.image?.id !== talk.meta.image?.id) await collectAssets(tx)
  })
  changed(true)
}

export async function deleteTalk(id: string): Promise<void> {
  await transact('readwrite', async (tx) => {
    tx.objectStore('talks').delete(id)
    tx.objectStore('shares').delete(id)
    tx.objectStore('deleted').put(1, id)
    await collectAssets(tx)
  })
  changed(true)
}

/** Merges a vault state into whatever is stored now, so edits made since its snapshot survive. The CLI passes the user's own edits this way. */
export async function applyState(next: TalkState, edited = false): Promise<void> {
  await transact('readwrite', async (tx) => {
    const current = await readAll(tx)
    const merged = mergeState(current, next)
    const before = new Map(current.talks.map((talk) => [talk.id, JSON.stringify(talk)]))
    for (const talk of merged.talks) if (before.get(talk.id) !== JSON.stringify(talk)) tx.objectStore('talks').put(talk)
    for (const id of merged.deleted) {
      tx.objectStore('deleted').put(1, id)
      tx.objectStore('talks').delete(id)
      tx.objectStore('shares').delete(id)
    }
    await collectAssets(tx)
  })
  changed(edited)
}

// ---- Assets ---------------------------------------------------------------

export const getAsset = (id: string): Promise<Blob | undefined> => transact('readonly', (tx) => done(tx.objectStore('assets').get(id)), ['assets'])
export const hasAsset = async (id: string): Promise<boolean> => (await transact('readonly', (tx) => done(tx.objectStore('assets').count(id)), ['assets'])) > 0

export async function putAsset(id: string, blob: Blob): Promise<void> {
  await transact('readwrite', async (tx) => { tx.objectStore('assets').put(blob, id) }, ['assets'])
  changed()
}

// ---- Shares and received talks ---------------------------------------------

export const listShares = (): Promise<Share[]> => transact('readonly', (tx) => done(tx.objectStore('shares').getAll()), ['shares'])
export const getShare = (talkId: string): Promise<Share | undefined> => transact('readonly', (tx) => done(tx.objectStore('shares').get(talkId)), ['shares'])

/** `edit` returns the record to store, or null to leave it untouched. */
export async function updateShare(talkId: string, edit: (share: Share | undefined) => Share | null): Promise<Share | null> {
  const next = await transact('readwrite', async (tx) => {
    const shares = tx.objectStore('shares')
    const share = edit(await done<Share | undefined>(shares.get(talkId)))
    if (share) shares.put(share)
    return share
  }, ['shares'])
  if (next) changed()
  return next
}

export const listReceived = (): Promise<Received[]> => transact('readonly', (tx) => done(tx.objectStore('received').getAll()), ['received'])
export const getReceived = (room: string): Promise<Received | undefined> => transact('readonly', (tx) => done(tx.objectStore('received').get(room)), ['received'])

export async function putReceived(entry: Received): Promise<void> {
  await transact('readwrite', async (tx) => {
    const store = tx.objectStore('received')
    const current = await done<Received | undefined>(store.get(entry.room))
    if (current && current.head.rev > entry.head.rev) return
    store.put(entry)
    await collectAssets(tx)
  })
  changed()
}

export async function deleteReceived(room: string): Promise<void> {
  await transact('readwrite', async (tx) => {
    tx.objectStore('received').delete(room)
    await collectAssets(tx)
  })
  changed()
}
