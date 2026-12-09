#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// Command line interface to chat-style talks. Names and --json output follow
// the MCP tools in lib/agentTools, and edits go through the app's own model.
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import type { ParseArgsOptionsConfig } from 'node:util'
import { splitMarkdown } from '../src/features/chat/markdown'
import {
  MAX_ASSET_BYTES, MAX_NAME, MAX_TEXT, MAX_TITLE, addItems, assetId, createTalk, describeItem, describeTalk, editItem, kindForMime,
  lastChange, mediaItem, moveItem, preparedItems, publishedItems, removeItem, setMeta, textItem,
} from '../src/features/chat/model'
import type { Talk, TalkItem, TalkMeta } from '../src/features/chat/model'
import { openStore } from './store'
import type { AssetBytes, Store } from './store'
import { readTalkFile, writeTalkFile } from './talkFile'

const HELP = `Usage: tc-presenter <command> [options]

Presentations
  list                                  List presentations, last changed first
  get <talk>                            Show a presentation and its messages
  create <title> [script.md]            Create a presentation, one message per sentence
  set <talk> [--title <text>] [--name <text>] [--image <file>] [--no-image]
      [--show-name | --hide-name] [--show-image | --hide-image]
                                        Change the title and the presenter's profile
  delete-talk <talk>                    Delete a presentation
  export <talk> <file> [--force]        Save a presentation with its media as one file
  import <file>                         Load an exported file, merging it if it is already here

Messages
  add <talk> <script.md> [--before <message>] [--no-split]
                                        Add messages at the end or before another one
  add-media <talk> <file> [--caption <text>] [--before <message>]
                                        Add an image or video
  edit <talk> <message> <text.md>       Replace the text or caption of a message
  move <talk> <message> [--before <message>]
                                        Move a prepared message to the end or before another one
  delete <talk> <message>...            Delete messages

<talk> and <message> are ids, or their first 4 or more characters.
Pass - instead of a Markdown file to read standard input.

Options
  --json         Print JSON
  --dir <path>   Library to use (default: $TC_PRESENTER_DIR, or the user's data directory)
  -h, --help     Show this help
`

const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg', '.ogg': 'video/ogg', '.mov': 'video/quicktime',
}

function defaultDir(): string {
  const { TC_PRESENTER_DIR, LOCALAPPDATA, XDG_DATA_HOME } = process.env
  if (TC_PRESENTER_DIR) return TC_PRESENTER_DIR
  const data = process.platform === 'win32' ? LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local')
    : process.platform === 'darwin' ? path.join(homedir(), 'Library', 'Application Support')
      : XDG_DATA_HOME || path.join(homedir(), '.local', 'share')
  return path.join(data, 'tc-presenter')
}

// ---- Arguments -------------------------------------------------------------

function find<T extends { id: string }>(entries: T[], ref: string, what: string): T {
  const exact = entries.find(({ id }) => id === ref)
  if (exact) return exact
  const matches = ref.length < 4 ? [] : entries.filter(({ id }) => id.startsWith(ref))
  if (matches.length > 1) throw new Error(`More than one ${what} starts with ${ref}`)
  if (!matches.length) throw new Error(`No such ${what}: ${ref}`)
  return matches[0]
}

const talkOf = (store: Store, ref: string) => find(store.listTalks(), ref, 'presentation')
const itemOf = (talk: Talk, ref: string) => find(talk.items, ref, 'message')

function preparedOf(talk: Talk, ref: string): TalkItem {
  const item = itemOf(talk, ref)
  if (item.publishedAt !== null) throw new Error(`This message was already sent and has a fixed position: ${ref}`)
  return item
}

const place = (talk: Talk, before: string | undefined) => (before === undefined ? null : preparedOf(talk, before).id)

function limited(text: string, max: number, what: string): string {
  if (text.length > max) throw new Error(`${what} can have up to ${max} characters`)
  return text
}

const titled = (title: string) => {
  if (!title.trim()) throw new Error('The title is empty')
  return limited(title, MAX_TITLE, 'The title')
}

const readText = (file: string) => readFileSync(file === '-' ? 0 : file, 'utf8').replace(/^﻿/, '')

function readScript(file: string, split = true) {
  const text = readText(file)
  const messages = split ? splitMarkdown(text) : text.trim() ? [text.trimEnd()] : []
  if (!messages.length) throw new Error('The text contains no messages')
  return messages.map((message) => textItem(limited(message, MAX_TEXT, 'A message')))
}

async function readMedia(file: string): Promise<AssetBytes> {
  const mime = MIME[path.extname(file).toLowerCase()]
  if (!mime) throw new Error(`${file}: unsupported file type (use ${Object.keys(MIME).join(', ')})`)
  if (statSync(file).size > MAX_ASSET_BYTES) throw new Error(`${file}: the file is larger than 32 MB`)
  const bytes = new Uint8Array(readFileSync(file))
  return { asset: { id: await assetId(bytes), mime, size: bytes.length }, bytes }
}

// ---- Output ----------------------------------------------------------------

/** `text` is for people, `json` for programs. */
interface Output { text: string; json: object }

const short = (id: string) => id.slice(0, 8)
const line = (talk: Talk) => `${short(talk.id)}  ${talk.meta.title}  (${talk.phase.status}, ${publishedItems(talk).length}/${talk.items.length} sent)`
const details = (talk: Talk): Output => ({ text: line(talk), json: describeTalk(talk) })

function messageText(item: TalkItem): string {
  const label = [item.kind === 'markdown' ? '' : `[${item.kind}]`, item.text].filter(Boolean).join(' ')
  return `${short(item.id)} ${item.publishedAt === null ? ' ' : '✓'} ${label.replaceAll('\n', `\n${' '.repeat(11)}`)}`
}

/** New messages, found by comparing with the talk before the edit. */
function added(store: Store, ref: string, edit: (talk: Talk) => Talk, files: AssetBytes[] = []): Output {
  let before = new Set<string>()
  const talk = store.updateTalk(talkOf(store, ref).id, (current) => {
    before = new Set(current.items.map(({ id }) => id))
    return edit(current)
  }, files)
  const items = preparedItems(talk).filter(({ id }) => !before.has(id))
  return { text: items.map(messageText).join('\n'), json: { added: items.length, messages: items.map(describeItem) } }
}

// ---- Commands --------------------------------------------------------------

type Values = Record<string, string | boolean | undefined>

interface Command {
  /** Least and most positional arguments. */
  args: [number, number]
  options?: ParseArgsOptionsConfig
  run: (store: Store, args: string[], values: Values) => Output | Promise<Output>
}

const string = { type: 'string' } as const
const flag = { type: 'boolean' } as const

const commands: Record<string, Command> = {
  list: {
    args: [0, 0],
    run: (store) => {
      const talks = store.listTalks().sort((a, b) => lastChange(b) - lastChange(a))
      return { text: talks.map(line).join('\n') || 'No presentations', json: { talks: talks.map(describeTalk) } }
    },
  },
  get: {
    args: [1, 1],
    run: (store, [ref]) => {
      const talk = talkOf(store, ref)
      const { name, image, showName, showImage } = talk.meta
      const items = [...publishedItems(talk), ...preparedItems(talk)]
      return {
        text: [line(talk), ...(name ? [`Presenter: ${name}${showName ? '' : ' (hidden)'}`] : []), ...(image ? [`Profile image: ${image.mime}${showImage ? '' : ' (hidden)'}`] : []), '', ...items.map(messageText)].join('\n').trimEnd(),
        json: { ...describeTalk(talk), name, image, showName, showImage, messages: items.map(describeItem) },
      }
    },
  },
  create: {
    args: [1, 2],
    run: (store, [title, script]) => {
      const talk = addItems(createTalk(titled(title)), script === undefined ? [] : readScript(script))
      store.addTalk(talk)
      return details(talk)
    },
  },
  set: {
    args: [1, 1],
    options: { title: string, name: string, image: string, 'no-image': flag, 'show-name': flag, 'hide-name': flag, 'show-image': flag, 'hide-image': flag },
    run: async (store, [ref], values) => {
      for (const [a, b] of [['image', 'no-image'], ['show-name', 'hide-name'], ['show-image', 'hide-image']]) {
        if (values[a] !== undefined && values[b]) throw new Error(`--${a} and --${b} cannot be used together`)
      }
      const patch: Partial<TalkMeta> = {}
      const files: AssetBytes[] = []
      if (typeof values.title === 'string') patch.title = titled(values.title)
      if (typeof values.name === 'string') patch.name = limited(values.name, MAX_NAME, 'The name')
      if (typeof values.image === 'string') {
        const file = await readMedia(values.image)
        if (kindForMime(file.asset.mime) !== 'image') throw new Error('The profile image must be an image')
        files.push(file)
        // As in the app, choosing an image also shows it.
        Object.assign(patch, { image: file.asset, showImage: true })
      }
      if (values['no-image']) patch.image = null
      if (values['show-name'] || values['hide-name']) patch.showName = !values['hide-name']
      if (values['show-image'] || values['hide-image']) patch.showImage = !values['hide-image']
      if (!Object.keys(patch).length) throw new Error('Nothing to change')
      return details(store.updateTalk(talkOf(store, ref).id, (talk) => setMeta(talk, patch), files))
    },
  },
  'delete-talk': {
    args: [1, 1],
    run: (store, [ref]) => {
      const talk = talkOf(store, ref)
      store.deleteTalk(talk.id)
      return { text: `Deleted ${talk.meta.title}`, json: { deleted: talk.id } }
    },
  },
  export: {
    args: [2, 2],
    options: { force: flag },
    run: (store, [ref, file], { force }) => {
      const talk = talkOf(store, ref)
      const json = writeTalkFile(talk, store.getAsset)
      try {
        writeFileSync(file, json, { flag: force ? 'w' : 'wx', mode: 0o600 })
      } catch (error) {
        throw (error as NodeJS.ErrnoException).code === 'EEXIST' ? new Error(`${file} already exists; use --force to replace it`) : error
      }
      return { text: `Saved ${file}`, json: { talkId: talk.id, file } }
    },
  },
  import: {
    args: [1, 1],
    run: async (store, [file]) => {
      const { talk, files } = await readTalkFile(readText(file))
      return details(store.importTalk(talk, files))
    },
  },
  add: {
    args: [2, 2],
    options: { before: string, 'no-split': flag },
    run: (store, [ref, script], values) => {
      const items = readScript(script, !values['no-split'])
      return added(store, ref, (talk) => addItems(talk, items, { beforeId: place(talk, values.before as string | undefined) }))
    },
  },
  'add-media': {
    args: [2, 2],
    options: { before: string, caption: string },
    run: async (store, [ref, file], values) => {
      const media = await readMedia(file)
      const item = mediaItem(media, limited(String(values.caption ?? ''), MAX_TEXT, 'The caption'))
      return added(store, ref, (talk) => addItems(talk, [item], { beforeId: place(talk, values.before as string | undefined) }), [media])
    },
  },
  edit: {
    args: [3, 3],
    run: (store, [ref, message, file]) => {
      const text = limited(readText(file).trimEnd(), MAX_TEXT, 'A message')
      let id = ''
      const talk = store.updateTalk(talkOf(store, ref).id, (current) => {
        const item = itemOf(current, message)
        if (item.kind === 'markdown' && !text) throw new Error('The text is empty; use delete to remove a message')
        id = item.id
        return editItem(current, id, text)
      })
      const item = itemOf(talk, id)
      return { text: messageText(item), json: describeItem(item) }
    },
  },
  move: {
    args: [2, 2],
    options: { before: string },
    run: (store, [ref, message], values) => {
      const talk = store.updateTalk(talkOf(store, ref).id, (current) => (
        moveItem(current, preparedOf(current, message).id, place(current, values.before as string | undefined))
      ))
      const items = preparedItems(talk)
      return { text: items.map(messageText).join('\n'), json: { messages: items.map(describeItem) } }
    },
  },
  delete: {
    args: [2, Infinity],
    run: (store, [ref, ...messages]) => {
      let ids: string[] = []
      store.updateTalk(talkOf(store, ref).id, (talk) => {
        ids = [...new Set(messages.map((message) => itemOf(talk, message).id))]
        return ids.reduce(removeItem, talk)
      })
      return { text: `Deleted ${ids.length}`, json: { deleted: ids.length } }
    },
  },
}

async function main([name, ...rest]: string[]): Promise<void> {
  if (name === undefined || name === 'help' || name === '-h' || name === '--help') { process.stdout.write(HELP); return }
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined
  if (!command) throw new Error(`Unknown command: ${name}. See tc-presenter --help`)
  const { values, positionals } = parseArgs({
    args: rest, allowPositionals: true,
    options: { ...command.options, json: flag, dir: string, help: { type: 'boolean', short: 'h' } },
  }) as { values: Values; positionals: string[] }
  if (values.help) { process.stdout.write(HELP); return }
  const [least, most] = command.args
  if (positionals.length < least || positionals.length > most) throw new Error(`Wrong number of arguments for ${name}. See tc-presenter --help`)
  if (values.dir === '') throw new Error('--dir is empty')

  const store = openStore(path.resolve(String(values.dir ?? defaultDir())))
  try {
    const { text, json } = await command.run(store, positionals, values)
    // Imported text must not be able to control the terminal.
    process.stdout.write(`${values.json ? JSON.stringify(json, null, 2) : text.replace(/[^\P{Cc}\n\t]/gu, '')}\n`)
  } finally {
    store.close()
  }
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`tc-presenter: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
