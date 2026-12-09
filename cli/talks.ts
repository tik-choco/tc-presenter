// Presentations, as a chat or as slides: writing them and stepping through
// them. Names and --json output follow the MCP tools in lib/agentTools, and
// edits go through the app's own model.
import path from 'node:path'
import {
  MAX_NAME, MAX_TEXT, addItems, allItems, createTalk, describeTalk, editItem, editSlide, isLanguage, kindForMime, lastChange, moveItem, normalizeContent,
  preparedItems, publishedItems, removeItem, setMeta, setStatus, slideAssets, stepBack, stepForward,
} from '../src/features/chat/model'
import type { DeckMeta, SlideContent, Talk, TalkMeta } from '../src/features/chat/model'
import { toDeck } from '../src/features/chat/deck'
import { addMedia, createSlideTalk, describeItems, isComplete, readSlide } from '../src/features/chat/slides'
import { DECK_THEME_PRESETS } from '../src/features/editor/deckThemePresets'
import { createBlankDeck } from '../src/lib/blankDeck'
import { details, flag, itemOf, itemText, limited, line, movableOf, note, place, readItems, readMedia, readText, saveFile, string, talkOf, titled } from './command'
import type { Command, Output, Values } from './command'
import { audienceView, saveView } from './export'
import type { AssetBytes, Store } from './store'
import { readTalkFile, writeTalkFile } from './talkFile'

export const TALK_HELP = `Presentations, as a chat or as slides
  list                                  List presentations, last changed first
  get <talk> [item]                     Show a presentation, or one of its messages or slides
  create <title> [script.md]            Create a chat, one message per sentence
  create <title> [slides.md] --slides [--lang <code>] [--theme <name>]
                                        Create slides: # and ## headings and --- start a slide, and
                                        <!-- comments --> are speaker notes, which are read aloud
  set <talk> [--title <text>] [--name <text>] [--image <file>] [--no-image]
      [--show-name | --hide-name] [--show-image | --hide-image] [--lang <code>] [--theme <name>]
                                        Change the title, the presenter's profile or the look of slides
                                        Themes: ${DECK_THEME_PRESETS.map(({ id }) => id).join(', ')}
  delete-talk <talk>                    Delete a presentation
  export <talk> <file> [--sent] [--force]
                                        Save a presentation (--sent: what the audience has seen) as
                                        .json (for import), .html (chat), .pdf, or slides as .pptx, .png
                                        (one file per slide) or silent .mp4 (.webm where the browser has
                                        no MP4). All but .json and .html need a browser, see below
  import <file.json>                    Load an exported file, merging it if it is already here

Messages and slides
  add <talk> <file.md> [--before <item>] [--no-split]
                                        Add at the end or before another one
  add-media <talk> <file> [--caption <text>] [--before <item> | --to <slide>]
                                        Add an image or video, or place an image on a slide
  edit <talk> <item> <file>             Replace a text, caption or slide with Markdown, or a slide with the
                                        JSON that "get --json" prints as "slide" (.json)
  move <talk> <item> [--before <item>]  Move to the end or before another one
  delete <talk> <item>...               Delete messages or slides

Stepping through a presentation
  next <talk>                           Send the next message, or show the next slide
  back <talk>                           Take the last one back
  end <talk>, resume <talk>             End a presentation, or continue an ended one
  restart <talk>                        Take everything back, to present it again`

// ---- Steps ---------------------------------------------------------------------

/** The app ignores steps that are not possible; whoever asked for one here has to know. */
const running = (talk: Talk) => { if (talk.phase.status === 'ended') throw new Error('This presentation has ended; use resume or restart to continue it') }
export function goForward(talk: Talk): Talk {
  running(talk)
  const next = stepForward(talk)
  if (!next) throw new Error('Nothing is left to show')
  return next
}
export function goBack(talk: Talk): Talk {
  running(talk)
  const next = stepBack(talk)
  if (!next) throw new Error('Nothing has been shown yet')
  return next
}
function restart(talk: Talk): Talk {
  let next = setStatus(talk, 'live')
  for (let back: Talk | null = next; back; back = stepBack(next)) next = back
  return setStatus(next, 'draft')
}

function step(edit: (talk: Talk) => Talk): Command {
  return {
    args: [1, 1],
    run: (store, [ref]) => {
      const talk = store.updateTalk(talkOf(store, ref).id, edit)
      const last = publishedItems(talk).at(-1)
      const [next] = preparedItems(talk)
      return {
        text: [line(talk), ...(last ? [`Last: ${itemText(talk)(last)}`] : []), ...(next ? [`Next: ${itemText(talk)(next)}`] : [])].join('\n'),
        json: { ...describeTalk(talk), last: last ? describeItems(talk)(last) : null, next: next ? describeItems(talk)(next) : null },
      }
    },
  }
}

// ---- Slides --------------------------------------------------------------------

const deckOptions = { lang: string, theme: string } as const

export function deckPatch(values: Values): Partial<DeckMeta> {
  const { lang, theme } = values
  if (lang !== undefined && !isLanguage(String(lang))) throw new Error('--lang must be a language code such as en or ja')
  const preset = DECK_THEME_PRESETS.find(({ id }) => id === theme)
  if (theme !== undefined && !preset) throw new Error(`No such theme: ${theme} (use ${DECK_THEME_PRESETS.map(({ id }) => id).join(', ')})`)
  return { ...(lang === undefined ? {} : { lang: String(lang) }), ...(preset ? { theme: preset.theme } : {}) }
}

/** A slide as the JSON that get prints. */
function readSlideJson(talk: Talk, text: string): SlideContent {
  let value
  try { value = JSON.parse(text) } catch { /* reported below */ }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('This is not the JSON of a slide')
  // Also what "get --json" prints for the whole item.
  const { id: _, index: __, ...raw } = value.slide ?? value
  const slide = normalizeContent(raw)
  if (!isComplete(raw, slide)) note('Unknown or invalid parts of the slide were left out')
  const known = new Set(talk.items.flatMap((item) => slideAssets(item.slide)).map(({ id }) => id))
  if (slideAssets(slide).some(({ id }) => !known.has(id))) throw new Error('The slide refers to an image that is not in this presentation; use add-media')
  return slide
}

// ---- Commands ------------------------------------------------------------------

/** New items, found by comparing with the talk before the edit. */
function added(store: Store, ref: string, edit: (talk: Talk) => Talk, files: AssetBytes[] = []): Output {
  let before = new Set<string>()
  const talk = store.updateTalk(talkOf(store, ref).id, (current) => {
    before = new Set(current.items.map(({ id }) => id))
    return edit(current)
  }, files)
  const items = allItems(talk).filter(({ id }) => !before.has(id))
  return { text: items.map(itemText(talk)).join('\n'), json: { added: items.length, items: items.map(describeItems(talk)) } }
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
    args: [1, 2],
    run: (store, [ref, which]) => {
      const talk = talkOf(store, ref)
      if (which !== undefined) {
        const item = itemOf(talk, which)
        return { text: itemText(talk)(item), json: describeItems(talk)(item) }
      }
      const { name, image, showName, showImage, deck } = talk.meta
      const items = allItems(talk)
      return {
        text: [line(talk), ...(name ? [`Presenter: ${name}${showName ? '' : ' (hidden)'}`] : []), ...(image ? [`Profile image: ${image.mime}${showImage ? '' : ' (hidden)'}`] : []), '', ...items.map(itemText(talk))].join('\n').trimEnd(),
        json: { ...describeTalk(talk), name, image, showName, showImage, ...deck, items: items.map(describeItems(talk)) },
      }
    },
  },
  create: {
    args: [1, 2],
    options: { slides: flag, ...deckOptions },
    run: (store, [title, file], values) => {
      const deck = deckPatch(values)
      if (!values.slides && Object.keys(deck).length) throw new Error('Use --lang and --theme with --slides')
      const items = file === undefined ? [] : readItems(readText(file), !!values.slides, { atStart: true })
      const { lang, theme } = createBlankDeck()
      const talk = values.slides ? createSlideTalk(titled(title), { lang, theme, ...deck }, items.map((item) => item.slide!)) : addItems(createTalk(titled(title)), items)
      store.addTalk(talk)
      return details(talk)
    },
  },
  set: {
    args: [1, 1],
    options: { title: string, name: string, image: string, 'no-image': flag, 'show-name': flag, 'hide-name': flag, 'show-image': flag, 'hide-image': flag, ...deckOptions },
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
      const deck = deckPatch(values)
      if (!Object.keys(patch).length && !Object.keys(deck).length) throw new Error('Nothing to change')
      return details(store.updateTalk(talkOf(store, ref).id, (talk) => {
        if (Object.keys(deck).length && !talk.meta.deck) throw new Error('Only slides have a language and a theme')
        return setMeta(talk, { ...patch, ...(talk.meta.deck ? { deck: { ...talk.meta.deck, ...deck } } : {}) })
      }, files))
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
    options: { sent: flag, force: flag },
    run: async (store, [ref, file], { sent, force }) => {
      const talk = talkOf(store, ref)
      const json = path.extname(file).toLowerCase() === '.json'
      if (json && sent) throw new Error('--sent cannot be used with .json, which keeps everything')
      if (json) saveFile(file, writeTalkFile(talk, store.getAsset), force)
      const files = json ? [file] : await saveView(audienceView(talk, !sent), file, store.getAsset, force, talk.meta.deck && !sent ? toDeck(talk) : undefined)
      return { text: `Saved ${files.join('\n      ')}`, json: { talkId: talk.id, files } }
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
    run: (store, [ref, file], values) => {
      const text = readText(file)
      return added(store, ref, (talk) => {
        if (talk.meta.deck && values['no-split']) throw new Error('--no-split is only for chats')
        return addItems(talk, readItems(text, !!talk.meta.deck, { atStart: !talk.items.length, split: !values['no-split'] }), place(talk, values.before))
      })
    },
  },
  'add-media': {
    args: [2, 2],
    options: { before: string, to: string, caption: string },
    run: async (store, [ref, file], values) => {
      const media = await readMedia(file)
      const caption = limited(String(values.caption ?? ''), MAX_TEXT, 'The caption')
      let target = ''
      const output = added(store, ref, (talk) => {
        const slide = values.to === undefined ? undefined : itemOf(talk, String(values.to))
        target = slide?.id ?? ''
        return addMedia(talk, media, caption, slide, place(talk, values.before))
      }, [media])
      if (!target) return output
      const talk = talkOf(store, ref)
      const item = itemOf(talk, target)
      return { text: itemText(talk)(item), json: describeItems(talk)(item) }
    },
  },
  edit: {
    args: [3, 3],
    run: (store, [ref, which, file]) => {
      const text = readText(file)
      let id = ''
      const talk = store.updateTalk(talkOf(store, ref).id, (current) => {
        const item = itemOf(current, which)
        id = item.id
        if (item.slide) return editSlide(current, id, path.extname(file).toLowerCase() === '.json' ? readSlideJson(current, text) : readSlide(text, allItems(current)[0].id === id))
        if (item.kind === 'markdown' && !text.trim()) throw new Error('The text is empty; use delete to remove a message')
        return editItem(current, id, limited(text.trimEnd(), MAX_TEXT, 'A message'))
      })
      const item = itemOf(talk, id)
      return { text: itemText(talk)(item), json: describeItems(talk)(item) }
    },
  },
  move: {
    args: [2, 2],
    options: { before: string },
    run: (store, [ref, which], values) => {
      const talk = store.updateTalk(talkOf(store, ref).id, (current) => moveItem(current, movableOf(current, which).id, place(current, values.before).beforeId))
      const items = allItems(talk)
      return { text: items.map(itemText(talk)).join('\n'), json: { items: items.map(describeItems(talk)) } }
    },
  },
  delete: {
    args: [2, Infinity],
    run: (store, [ref, ...items]) => {
      let ids: string[] = []
      store.updateTalk(talkOf(store, ref).id, (talk) => {
        ids = [...new Set(items.map((item) => itemOf(talk, item).id))]
        return ids.reduce(removeItem, talk)
      })
      return { text: `Deleted ${ids.length}`, json: { deleted: ids.length } }
    },
  },
  next: step(goForward),
  back: step(goBack),
  end: step((talk) => setStatus(talk, 'ended')),
  resume: step((talk) => {
    if (talk.phase.status !== 'ended') throw new Error('This presentation has not ended')
    return setStatus(talk, 'live')
  }),
  restart: step(restart),
}
