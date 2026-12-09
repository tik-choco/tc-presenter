// The CLI's library of talks: the counterpart of features/chat/store.ts, with
// the same records in SQLite instead of IndexedDB. Every edit is one
// transaction, so commands that run at the same time keep each other's edits.
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { mergeState, parseState, talkAssets } from '../src/features/chat/model'
import type { Asset, Talk, TalkState } from '../src/features/chat/model'
import type { Deck } from '../src/types'

export interface AssetBytes { asset: Asset; bytes: Uint8Array }

export const deckImages = (deck: Deck): string[] => (
  deck.slides.flatMap((slide) => slide.blocks ?? []).flatMap((block) => (block.kind === 'imageRef' && block.assetId ? [block.assetId] : [])))

export type Store = ReturnType<typeof openStore>

const VERSION = 2

export function openStore(dir: string) {
  // Prepared messages are private until they are sent.
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path.join(dir, 'talks.sqlite'))
  db.exec('PRAGMA busy_timeout = 10000')

  function transact<T>(work: () => T): T {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
  }

  const version = () => Number(db.prepare('PRAGMA user_version').get()!.user_version)
  try {
    if (version() < VERSION) {
      transact(() => db.exec(`
        CREATE TABLE IF NOT EXISTS talks (id TEXT PRIMARY KEY, json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS deleted (id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, bytes BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS decks (id TEXT PRIMARY KEY, json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        PRAGMA user_version = ${VERSION};
      `))
    }
    if (version() !== VERSION) throw new Error('This library was made by a newer version of tc-presenter')
  } catch (error) {
    db.close()
    throw error
  }

  const readState = (): TalkState => ({
    talks: db.prepare('SELECT json FROM talks').all().map((row) => JSON.parse(String(row.json)) as Talk),
    deleted: db.prepare('SELECT id FROM deleted').all().map((row) => String(row.id)),
  })

  /** Only what the app would accept from a vault is stored. */
  function putTalk(talk: Talk): void {
    const [valid] = parseState({ talks: [talk], deleted: [] }).talks
    db.prepare('INSERT OR REPLACE INTO talks (id, json) VALUES (?, ?)').run(valid.id, JSON.stringify(valid))
  }

  function putAssets(files: AssetBytes[]): void {
    for (const { asset, bytes } of files) db.prepare('INSERT OR IGNORE INTO assets (id, bytes) VALUES (?, ?)').run(asset.id, bytes)
  }

  const listDecks = (): Deck[] => db.prepare('SELECT json FROM decks').all().map((row) => JSON.parse(String(row.json)) as Deck)

  function collectAssets(): void {
    const used = new Set([...readState().talks.flatMap(talkAssets).map((asset) => asset.id), ...listDecks().flatMap(deckImages)])
    for (const { id } of db.prepare('SELECT id FROM assets').all()) {
      if (!used.has(String(id))) db.prepare('DELETE FROM assets WHERE id = ?').run(id)
    }
  }

  /** `update` reads and writes in one transaction; returning null deletes the record. */
  function records(table: string, key: string, column: string) {
    const get = (id: string): string | undefined => db.prepare(`SELECT ${column} AS value FROM ${table} WHERE ${key} = ?`).get(id)?.value as string | undefined
    return {
      get,
      list: (): [string, string][] => db.prepare(`SELECT ${key} AS id, ${column} AS value FROM ${table}`).all().map((row) => [String(row.id), String(row.value)]),
      update: (id: string, edit: (current: string | undefined) => string | null): void => transact(() => {
        const next = edit(get(id))
        if (next === null) db.prepare(`DELETE FROM ${table} WHERE ${key} = ?`).run(id)
        else db.prepare(`INSERT OR REPLACE INTO ${table} (${key}, ${column}) VALUES (?, ?)`).run(id, next)
      }),
    }
  }

  return {
    close: () => db.close(),
    readState,
    listTalks: (): Talk[] => readState().talks,
    addTalk: (talk: Talk): void => transact(() => putTalk(talk)),

    /** Applies `edit` to the stored talk, saving the files it refers to with it. */
    updateTalk: (id: string, edit: (talk: Talk) => Talk, files: AssetBytes[] = []): Talk => transact(() => {
      const row = db.prepare('SELECT json FROM talks WHERE id = ?').get(id)
      if (!row) throw new Error('This presentation no longer exists')
      const next = edit(JSON.parse(String(row.json)) as Talk)
      putTalk(next)
      putAssets(files)
      collectAssets()
      return next
    }),

    deleteTalk: (id: string): void => transact(() => {
      db.prepare('DELETE FROM talks WHERE id = ?').run(id)
      db.prepare('INSERT OR IGNORE INTO deleted (id) VALUES (?)').run(id)
      db.prepare('DELETE FROM shares WHERE id = ?').run(id)
      collectAssets()
    }),

    /** Merges a vault state, so edits made since its snapshot survive. Files that are not here yet arrive through `putAsset`. */
    applyState: (next: TalkState): void => transact(() => {
      const current = readState()
      const merged = mergeState(current, next)
      const before = new Map(current.talks.map((talk) => [talk.id, JSON.stringify(talk)]))
      for (const talk of merged.talks) if (before.get(talk.id) !== JSON.stringify(talk)) putTalk(talk)
      for (const id of merged.deleted) {
        db.prepare('INSERT OR IGNORE INTO deleted (id) VALUES (?)').run(id)
        db.prepare('DELETE FROM talks WHERE id = ?').run(id)
        db.prepare('DELETE FROM shares WHERE id = ?').run(id)
      }
      collectAssets()
    }),

    /** Merges a talk from elsewhere. Deleted ids stay deleted, so a deleted talk returns under a new one. */
    importTalk: (talk: Talk, files: AssetBytes[]): Talk => transact(() => {
      const current = readState()
      const id = current.deleted.includes(talk.id) ? crypto.randomUUID() : talk.id
      const merged = mergeState(current, { talks: [{ ...talk, id }], deleted: [] }).talks.find((entry) => entry.id === id)!
      putTalk(merged)
      putAssets(files)
      collectAssets()
      return merged
    }),

    getAsset: (id: string): Uint8Array | undefined => db.prepare('SELECT bytes FROM assets WHERE id = ?').get(id)?.bytes as Uint8Array | undefined,

    listDecks,
    /** Reads and writes in one transaction; returning null deletes the deck. */
    updateDeck: (id: string, edit: (current: Deck | undefined) => Deck | null, files: AssetBytes[] = []): void => transact(() => {
      const next = edit(listDecks().find((deck) => deck.id === id))
      if (next) db.prepare('INSERT OR REPLACE INTO decks (id, json) VALUES (?, ?)').run(id, JSON.stringify(next))
      else db.prepare('DELETE FROM decks WHERE id = ?').run(id)
      putAssets(files)
      collectAssets()
    }),

    hasAsset: (id: string): boolean => !!db.prepare('SELECT 1 FROM assets WHERE id = ?').get(id),
    putAsset: (file: AssetBytes): void => transact(() => putAssets([file])),

    /** Records without a schema of their own: `id` or `key` -> JSON or text. */
    shares: records('shares', 'id', 'json'),
    settings: records('settings', 'key', 'value'),

    /** Calls back after every change to the library, also by other commands. Returns a function that stops it. */
    watch(changed: () => void): () => void {
      const state = () => `${db.prepare('PRAGMA data_version').get()!.data_version}:${db.prepare('SELECT total_changes() AS n').get()!.n}`
      let last = state()
      const timer = setInterval(() => {
        const now = state()
        if (now !== last) { last = now; changed() }
      }, 200)
      return () => clearInterval(timer)
    },
  }
}
