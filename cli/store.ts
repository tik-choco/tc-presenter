// The CLI's library of talks: the counterpart of features/chat/store.ts, with
// the same records in SQLite instead of IndexedDB. Every edit is one
// transaction, so commands that run at the same time keep each other's edits.
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { mergeState, parseState, talkAssets } from '../src/features/chat/model'
import type { Asset, Talk, TalkState } from '../src/features/chat/model'

export interface AssetBytes { asset: Asset; bytes: Uint8Array }

export type Store = ReturnType<typeof openStore>

const VERSION = 1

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
    if (version() === 0) {
      transact(() => db.exec(`
        CREATE TABLE IF NOT EXISTS talks (id TEXT PRIMARY KEY, json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS deleted (id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, bytes BLOB NOT NULL);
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

  function collectAssets(): void {
    const used = new Set(readState().talks.flatMap(talkAssets).map((asset) => asset.id))
    for (const { id } of db.prepare('SELECT id FROM assets').all()) {
      if (!used.has(String(id))) db.prepare('DELETE FROM assets WHERE id = ?').run(id)
    }
  }

  return {
    close: () => db.close(),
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
  }
}
