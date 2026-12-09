// Chat-style talks: writing them and stepping through them. Names and --json
// output follow the MCP tools in lib/agentTools, and edits go through the app's own model.
import {
  MAX_NAME, MAX_TEXT, addItems, createTalk, describeItem, describeTalk, editItem, kindForMime, lastChange, mediaItem, moveItem,
  preparedItems, publishItem, publishedItems, removeItem, setMeta, setStatus, withdrawLast,
} from '../src/features/chat/model'
import type { Talk, TalkMeta } from '../src/features/chat/model'
import { details, flag, itemOf, limited, line, messageText, place, preparedOf, readMedia, readScript, readText, saveFile, string, talkOf, titled } from './command'
import type { Command, Output } from './command'
import { withBrowser } from './browser'
import { audienceView, standaloneHtml } from './html'
import type { AssetBytes, Store } from './store'
import { readTalkFile, writeTalkFile } from './talkFile'

export const TALK_HELP = `Presentations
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

Stepping through a presentation
  next <talk>                           Send the next prepared message
  back <talk>                           Take the last sent message back
  end <talk>, resume <talk>             End a presentation, or continue an ended one
  html <talk> <file> [--all] [--force]  Save the sent messages (--all: every message) as a web page
  pdf <talk> <file> [--all] [--force]   The same as a PDF file (needs a browser, see below)`

/** The steps of a presenter, with the app's rule that an ended talk stands still. */
export function sendNext(talk: Talk): Talk {
  if (talk.phase.status === 'ended') throw new Error('This presentation has ended; use resume to continue it')
  const [item] = preparedItems(talk)
  if (!item) throw new Error('There are no more prepared messages')
  return publishItem(talk, item.id)
}
export function takeBack(talk: Talk): Talk {
  if (talk.phase.status === 'ended') throw new Error('This presentation has ended; use resume to continue it')
  if (!publishedItems(talk).length) throw new Error('No message has been sent yet')
  return withdrawLast(talk)
}

/** Saves what the audience sees, as HTML converted by `convert`. */
function document(convert: (html: string) => string | Promise<Uint8Array>): Command {
  return {
    args: [2, 2],
    options: { all: flag, force: flag },
    run: async (store, [ref, file], { all, force }) => {
      const talk = talkOf(store, ref)
      const view = audienceView(talk, !!all)
      if (!view.items.length) throw new Error('No message has been sent yet; use --all to include prepared messages')
      saveFile(file, await convert(standaloneHtml(view, store.getAsset)), force)
      return { text: `Saved ${file}`, json: { talkId: talk.id, file, messages: view.items.length } }
    },
  }
}

function step(edit: (talk: Talk) => Talk): Command {
  return {
    args: [1, 1],
    run: (store, [ref]) => {
      const talk = store.updateTalk(talkOf(store, ref).id, edit)
      const last = publishedItems(talk).at(-1)
      const [next] = preparedItems(talk)
      return {
        text: [line(talk), ...(last ? [`Last sent: ${messageText(last)}`] : []), ...(next ? [`Next:      ${messageText(next)}`] : [])].join('\n'),
        json: { ...describeTalk(talk), last: last ? describeItem(last) : null, next: next ? describeItem(next) : null },
      }
    },
  }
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

export const talkCommands: Record<string, Command> = {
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
      saveFile(file, writeTalkFile(talk, store.getAsset), force)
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
  next: step(sendNext),
  back: step(takeBack),
  end: step((talk) => setStatus(talk, 'ended')),
  resume: step((talk) => {
    if (talk.phase.status !== 'ended') throw new Error('This presentation has not ended')
    return setStatus(talk, 'live')
  }),
  html: document((html) => html),
  pdf: document((html) => withBrowser(async (page) => {
    await page.setContent(html, { waitUntil: 'load' })
    return page.pdf({ format: 'A4', printBackground: true, scale: 0.7 })
  })),
}
