// What every command of the CLI shares: its shape, how arguments are read, and
// how results are printed.
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ParseArgsOptionsConfig } from 'node:util'
import { splitMarkdown } from '../src/features/chat/markdown'
import { MAX_ASSET_BYTES, MAX_TEXT, MAX_TITLE, assetId, describeTalk, publishedItems, textItem } from '../src/features/chat/model'
import type { Talk, TalkItem } from '../src/features/chat/model'
import type { AssetBytes, Store } from './store'

/** `text` is for people, `json` for programs. */
export interface Output { text: string; json: object }

export type Values = Record<string, string | boolean | undefined>

export interface Command {
  /** Least and most positional arguments. */
  args: [number, number]
  options?: ParseArgsOptionsConfig
  /** Commands that keep running report through `print` and return nothing when they end. */
  run: (store: Store, args: string[], values: Values) => Output | void | Promise<Output | void>
}

export const string = { type: 'string' } as const
export const flag = { type: 'boolean' } as const

const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg', '.ogg': 'video/ogg', '.mov': 'video/quicktime',
}

// ---- Arguments -------------------------------------------------------------

export function find<T extends { id: string }>(entries: T[], ref: string, what: string): T {
  const exact = entries.find(({ id }) => id === ref)
  if (exact) return exact
  const matches = ref.length < 4 ? [] : entries.filter(({ id }) => id.startsWith(ref))
  if (matches.length > 1) throw new Error(`More than one ${what} starts with ${ref}`)
  if (!matches.length) throw new Error(`No such ${what}: ${ref}`)
  return matches[0]
}

export const talkOf = (store: Store, ref: string) => find(store.listTalks(), ref, 'presentation')
export const itemOf = (talk: Talk, ref: string) => find(talk.items, ref, 'message')

export function preparedOf(talk: Talk, ref: string): TalkItem {
  const item = itemOf(talk, ref)
  if (item.publishedAt !== null) throw new Error(`This message was already sent and has a fixed position: ${ref}`)
  return item
}

export const place = (talk: Talk, before: string | undefined) => (before === undefined ? null : preparedOf(talk, before).id)

export function limited(text: string, max: number, what: string): string {
  if (text.length > max) throw new Error(`${what} can have up to ${max} characters`)
  return text
}

export const titled = (title: string) => {
  if (!title.trim()) throw new Error('The title is empty')
  return limited(title, MAX_TITLE, 'The title')
}

export const readText = (file: string) => readFileSync(file === '-' ? 0 : file, 'utf8').replace(/^\uFEFF/, '')

export function readScript(file: string, split = true) {
  const text = readText(file)
  const messages = split ? splitMarkdown(text) : text.trim() ? [text.trimEnd()] : []
  if (!messages.length) throw new Error('The text contains no messages')
  return messages.map((message) => textItem(limited(message, MAX_TEXT, 'A message')))
}

export async function readMedia(file: string): Promise<AssetBytes> {
  const mime = MIME[path.extname(file).toLowerCase()]
  if (!mime) throw new Error(`${file}: unsupported file type (use ${Object.keys(MIME).join(', ')})`)
  if (statSync(file).size > MAX_ASSET_BYTES) throw new Error(`${file}: the file is larger than 32 MB`)
  const bytes = new Uint8Array(readFileSync(file))
  return { asset: { id: await assetId(bytes), mime, size: bytes.length }, bytes }
}

/** Whole numbers only; everything else is a mistake in the command line. */
export function integer(value: string | boolean | undefined, option: string, [min, max]: [number, number], fallback: number): number {
  if (value === undefined) return fallback
  const number = /^\d+$/.test(String(value)) ? Number(value) : NaN
  if (!(number >= min && number <= max)) throw new Error(`--${option} must be a number from ${min} to ${max}`)
  return number
}

/** Files are private to the user, and never replaced unless asked to. */
export function saveFile(file: string, data: string | Uint8Array, force: unknown): void {
  try {
    writeFileSync(file, data, { flag: force ? 'w' : 'wx', mode: 0o600 })
  } catch (error) {
    throw (error as NodeJS.ErrnoException).code === 'EEXIST' ? new Error(`${file} already exists; use --force to replace it`) : error
  }
}

// ---- Output ----------------------------------------------------------------

export const short = (id: string) => id.slice(0, 8)
export const line = (talk: Talk) => `${short(talk.id)}  ${talk.meta.title}  (${talk.phase.status}, ${publishedItems(talk).length}/${talk.items.length} sent)`
export const details = (talk: Talk): Output => ({ text: line(talk), json: describeTalk(talk) })

export function messageText(item: TalkItem): string {
  const label = [item.kind === 'markdown' ? '' : `[${item.kind}]`, item.text].filter(Boolean).join(' ')
  return `${short(item.id)} ${item.publishedAt === null ? ' ' : '✓'} ${label.replaceAll('\n', `\n${' '.repeat(11)}`)}`
}

/** Text from elsewhere must not be able to control the terminal. */
export const printable = (text: string) => text.replace(/[^\P{Cc}\n\t]/gu, '')
export const print = (text: string) => void process.stdout.write(`${printable(text)}\n`)
/** Progress and notes, so that standard output only has the result. */
export const note = (text: string) => void process.stderr.write(`${printable(text)}\n`)
