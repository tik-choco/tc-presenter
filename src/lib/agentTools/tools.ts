// What an AI agent can do through MCP, in the app and in the CLI: write
// presentations, as a chat or as slides, show them one step at a time, and know
// what is shown and when it has been said. What the audience has already seen
// stays with the presenter. The app asks before every change.
import type { ToolDefinition } from '@tik-choco/mistlib-mcp'
import { readFile } from '../../features/chat/files'
import { splitMarkdown } from '../../features/chat/markdown'
import {
  IMAGE_TYPES, MAX_ASSET_BYTES, MAX_TEXT, MAX_TITLE, VIDEO_TYPES, addItems, allItems, createTalk, describeTalk, editItem, editSlide, isLanguage, lastChange,
  goBack, goForward, normalizeContent, preparedItems, publishedItems, removeItem, slideAssets, slideItem, textItem,
} from '../../features/chat/model'
import type { NewItem, SlideContent, Talk, TalkItem } from '../../features/chat/model'
import { addMedia, createSlideTalk, describeItems, isComplete, itemMarkdown, readSlide, readSlides } from '../../features/chat/slides'
import type { AssetData } from '../../features/chat/store'
import { DECK_THEME_PRESETS } from '../../features/editor/deckThemePresets'
import { BLOCK_SHAPES } from '../../features/generate/prompts'
import { createBlankDeck } from '../blankDeck'

type Args = Record<string, unknown>

/** Where the talks are: features/chat/store in the app, the library in the CLI. */
export interface TalkStore {
  listTalks(): Promise<Talk[]>
  getTalk(id: string): Promise<Talk | undefined>
  addTalk(talk: Talk): Promise<void>
  updateTalk(id: string, edit: (talk: Talk) => Talk, files?: AssetData[]): Promise<void>
  /** What is being said where the presentation is read aloud (the CLI's present); null when nothing reads it. */
  narration?(talkId: string): Promise<NarrationState | null>
}

/** What the reader of a presentation is saying: the line `index` of `lines` of the item `itemId`. */
export interface NarrationState {
  talkId: string
  itemId: string
  index: number
  lines: number
  /** The line, as subtitles show it; empty before the first. */
  text: string
  speaking: boolean
  /** Everything of the item has been said and shown for as long as it takes. */
  done: boolean
  updatedAt: number
}

/** What the user is asked to approve. */
export interface Preview { talk: string; messages: string[]; note?: string }

export interface AgentTool {
  name: string
  definition: ToolDefinition & { title: string }
  /** Required for every tool that changes something. */
  preview?: (args: Args) => Promise<Preview>
  run: (args: Args, signal: AbortSignal) => Promise<object>
}

const PAGE_CHARS = 100_000
const id = { type: 'string', minLength: 1, maxLength: 128 }
const markdown = { type: 'string', minLength: 1, maxLength: MAX_TEXT }
const schema = (properties: object, required: string[]) => ({ type: 'object', additionalProperties: false, properties, required }) as ToolDefinition['inputSchema']
const CHAT = 'Chat: Markdown (GFM tables, fenced code, $inline$ and $$block$$ math) is split automatically: every sentence, line, heading, list item, table, code block, formula and quote becomes one message that the presenter reveals with one key press. Write short spoken-style sentences.'
const SLIDES = 'Slides: # and ## headings and --- start a slide, and <!-- comments --> are its speaker notes, which are read aloud and never shown. Keep the text on a slide short. A first # heading makes the title slide. Paragraphs, lists, tables and quotes are supported; for diagrams and charts, edit the slide afterwards.'

const string = (value: unknown) => (typeof value === 'string' ? value : '')

function itemOf(talk: Talk, itemId: unknown): TalkItem {
  const item = talk.items.find((entry) => entry.id === itemId)
  if (!item) throw new Error(`No such message or slide: ${string(itemId)}`)
  return item
}

/** A sent message stays with the presenter; shown slides do while the audience is following. */
function preparedOf(talk: Talk, itemId: unknown): TalkItem {
  const item = itemOf(talk, itemId)
  if (talk.meta.deck && talk.phase.status !== 'live') return item
  if (!preparedItems(talk).some(({ id }) => id === item.id)) throw new Error('The audience has already seen this; only the presenter can change it')
  return item
}

function script(markdown: unknown, slides: boolean, atStart: boolean): NewItem[] {
  if (slides) return readSlides(string(markdown), atStart).map(slideItem)
  const messages = splitMarkdown(string(markdown))
  if (!messages.length) throw new Error('The text contains no messages')
  return messages.map(textItem)
}

/** The position is checked inside the edit, where the queue cannot change any more. */
function place(talk: Talk, beforeId: unknown) {
  return { beforeId: beforeId === undefined ? null : preparedOf(talk, beforeId).id }
}

function newTalk(args: Args): Talk {
  const slides = args.format === 'slides'
  if (!slides && (args.lang !== undefined || args.theme !== undefined)) throw new Error('lang and theme are only for slides')
  const items = script(args.markdown, slides, true)
  if (!slides) return addItems(createTalk(string(args.title)), items)
  const blank = createBlankDeck()
  if (args.lang !== undefined && !isLanguage(string(args.lang))) throw new Error('lang must be a language code such as en or ja')
  const theme = DECK_THEME_PRESETS.find(({ id }) => id === args.theme)?.theme ?? blank.theme
  return createSlideTalk(string(args.title), { lang: string(args.lang) || blank.lang, theme }, items.map((item) => item.slide!))
}

/** The talk with one item replaced by what the arguments contain. */
function edited(talk: Talk, args: Args): Talk {
  const item = preparedOf(talk, args.itemId)
  if ((args.markdown === undefined) === (args.slide === undefined)) throw new Error('Pass either markdown or slide')
  if (!item.slide) {
    if (args.slide !== undefined) throw new Error('This is a message; pass markdown')
    return editItem(talk, item.id, string(args.markdown))
  }
  return editSlide(talk, item.id, args.slide === undefined ? readSlide(string(args.markdown), allItems(talk)[0].id === item.id) : contentFor(talk, args.slide))
}

/** Reads a slide given as JSON, refusing what would be lost. */
function contentFor(talk: Talk, value: unknown): SlideContent {
  const { id: _, index: __, ...raw } = value as Record<string, unknown>
  const slide = normalizeContent(raw)
  if (!isComplete(raw, slide)) throw new Error(`Parts of the slide are unknown or invalid. ${BLOCK_SHAPES}`)
  const known = new Set(talk.items.flatMap((item) => slideAssets(item.slide)).map(({ id }) => id))
  if (slideAssets(slide).some(({ id }) => !known.has(id))) throw new Error('The slide refers to an image that is not in this presentation; use add_media')
  return slide
}

async function download(source: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(source, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!response.ok) throw new Error(`Download failed: ${response.status}`)
  if (Number(response.headers.get('content-length')) > MAX_ASSET_BYTES) throw new Error('The file is larger than 32 MB')
  return new Blob([await response.arrayBuffer()], { type: response.headers.get('content-type')?.split(';')[0].trim() })
}

function mediaSource(args: Args): string {
  const { url, data, mimeType } = args
  if ((url === undefined) === (data === undefined)) throw new Error('Pass either url or data')
  if (data !== undefined) {
    if (mimeType === undefined) throw new Error('mimeType is required with data')
    return `data:${string(mimeType)};base64,${string(data)}`
  }
  if (!/^https:\/\//i.test(string(url))) throw new Error('Only https URLs are supported')
  return string(url)
}

const WAIT_MS = 60_000

/** Resolves early when the call is cancelled. */
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const timer = setTimeout(done, ms)
  function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
  signal.addEventListener('abort', done)
})

export function createAgentTools({ listTalks, getTalk, addTalk, updateTalk, narration }: TalkStore): AgentTool[] {
  async function talkOf(args: Args): Promise<Talk> {
    const talk = await getTalk(string(args.talkId))
    if (!talk) throw new Error('Presentation not found')
    return talk
  }

  /** Where the presentation is: what was shown last, what comes next and what is being said. */
  async function statusOf(talk: Talk) {
    const describe = describeItems(talk)
    const last = publishedItems(talk).at(-1)
    const [next] = preparedItems(talk)
    return { ...describeTalk(talk), last: last ? describe(last) : null, next: next ? describe(next) : null, narration: (await narration?.(talk.id)) ?? null }
  }

  /** A step that shows something to the audience or takes it back. */
  function step(name: string, title: string, description: string, edit: (talk: Talk) => Talk, shown: (talk: Talk) => TalkItem | undefined): AgentTool {
    return {
      name,
      definition: { title, description, inputSchema: schema({ talkId: id }, ['talkId']), annotations: { readOnlyHint: false, destructiveHint: false } },
      preview: async (args) => {
        const talk = await talkOf(args)
        const item = shown(edit(talk))
        return { talk: talk.meta.title, messages: item ? [itemMarkdown(item) || item.kind] : [] }
      },
      run: async (args) => {
        await updateTalk(string(args.talkId), edit)
        return statusOf(await talkOf(args))
      },
    }
  }

  return [
    {
      name: 'list',
      definition: { title: 'List presentations', description: 'List presentations (format: chat or slides), most recently changed first.', inputSchema: schema({}, []), annotations: { readOnlyHint: true } },
      run: async () => ({ talks: (await listTalks()).sort((a, b) => lastChange(b) - lastChange(a)).slice(0, 200).map(describeTalk) }),
    },
    {
      name: 'status',
      definition: {
        title: 'Where a presentation is',
        description: 'What the audience saw last (last), what comes next (next) and, while it is read aloud, which line of which item is being said (narration; done: everything of that item has been said).',
        inputSchema: schema({ talkId: id }, ['talkId']),
        annotations: { readOnlyHint: true },
      },
      run: async (args) => statusOf(await talkOf(args)),
    },
    step('next', 'Show the next message or slide', 'Send the next prepared message, or show the next slide, to the audience. Returns the status.', goForward, (talk) => publishedItems(talk).at(-1)),
    step('back', 'Take the last one back', 'Take the last sent message back to the front of the queue, or show the slide before. Returns the status.', goBack, (talk) => preparedItems(talk)[0]),
    {
      name: 'wait',
      definition: {
        title: 'Wait until it has been said',
        description: `Wait until the item itemId (default: what the audience saw last) has been read aloud and shown for as long as it takes, then return the status; timedOut is true when timeoutMs (default ${WAIT_MS}) passed first. Only where the presentation is read aloud, as by the CLI's present.`,
        inputSchema: schema({ talkId: id, itemId: id, timeoutMs: { type: 'integer', minimum: 0, maximum: 120_000 } }, ['talkId']),
        annotations: { readOnlyHint: true },
      },
      run: async (args, signal) => {
        const end = Date.now() + (typeof args.timeoutMs === 'number' ? args.timeoutMs : WAIT_MS)
        for (;;) {
          const talk = await talkOf(args)
          const shown = publishedItems(talk).map((item) => item.id)
          const target = args.itemId === undefined ? shown.at(-1) : itemOf(talk, args.itemId).id
          const state = (await narration?.(talk.id)) ?? null
          if (!state) throw new Error('Nothing reads this presentation aloud; start it with "tc-presenter present"')
          // Only the newest item is read; an older one has been said or skipped.
          const over = !target || (target !== shown.at(-1) && shown.includes(target)) || (state.itemId === target && state.done)
          if (over) return statusOf(talk)
          signal.throwIfAborted()
          if (Date.now() >= end) return { ...await statusOf(talk), timedOut: true }
          await pause(Math.min(200, end - Date.now()), signal)
        }
      },
    },
    {
      name: 'get',
      definition: {
        title: 'Read a presentation',
        description: 'Read the messages or slides of a presentation in order. A slide also has its complete content as JSON. Use nextOffset to continue when it is not null.',
        inputSchema: schema({ talkId: id, offset: { type: 'integer', minimum: 0 } }, ['talkId']),
        annotations: { readOnlyHint: true },
      },
      run: async (args) => {
        const talk = await talkOf(args)
        const items = allItems(talk).map(describeItems(talk))
        const offset = typeof args.offset === 'number' ? args.offset : 0
        let end = offset
        for (let chars = 0; end < items.length && end < offset + 500; end += 1) {
          chars += JSON.stringify(items[end]).length
          if (end > offset && chars > PAGE_CHARS) break
        }
        return {
          ...describeTalk(talk),
          items: items.slice(offset, end),
          nextOffset: end < items.length ? end : null,
        }
      },
    },
    {
      name: 'create',
      definition: {
        title: 'Create a presentation',
        description: `Create a presentation with its complete script in one call, as a chat (default) or as slides. ${CHAT} ${SLIDES}`,
        inputSchema: schema({
          title: { type: 'string', minLength: 1, maxLength: MAX_TITLE }, markdown,
          format: { type: 'string', enum: ['chat', 'slides'] },
          lang: { type: 'string', maxLength: 40, description: 'Language of the slides, such as en or ja' },
          theme: { type: 'string', enum: DECK_THEME_PRESETS.map((preset) => preset.id) },
        }, ['title', 'markdown']),
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      preview: async (args) => ({ talk: string(args.title), messages: newTalk(args).items.map(itemMarkdown) }),
      run: async (args) => {
        const talk = newTalk(args)
        await addTalk(talk)
        return describeTalk(talk)
      },
    },
    {
      name: 'add',
      definition: {
        title: 'Add messages or slides',
        description: `Add to a presentation, at the end or before another message or slide that the audience has not seen. ${CHAT} ${SLIDES}`,
        inputSchema: schema({ talkId: id, markdown, beforeId: id }, ['talkId', 'markdown']),
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      preview: async (args) => {
        const talk = await talkOf(args)
        place(talk, args.beforeId)
        return { talk: talk.meta.title, messages: script(args.markdown, !!talk.meta.deck, !talk.items.length).map(itemMarkdown) }
      },
      run: async (args) => {
        let added = 0
        await updateTalk(string(args.talkId), (talk) => {
          const items = script(args.markdown, !!talk.meta.deck, !talk.items.length)
          added = items.length
          return addItems(talk, items, place(talk, args.beforeId))
        })
        return { added }
      },
    },
    {
      name: 'add_media',
      definition: {
        title: 'Add an image or video',
        description: `Add an image or video to a chat, or an image to slides: on the slide itemId, or as a slide of its own. Pass an https url that allows cross-origin downloads (up to 32 MB), or base64 data with mimeType for small images. Types: ${[...IMAGE_TYPES, ...VIDEO_TYPES].join(', ')}.`,
        inputSchema: schema({
          talkId: id, beforeId: id, itemId: id,
          url: { type: 'string', minLength: 1, maxLength: 2_000 },
          data: { type: 'string', minLength: 1, maxLength: 450_000 },
          mimeType: { type: 'string', enum: [...IMAGE_TYPES, ...VIDEO_TYPES] },
          caption: { type: 'string', maxLength: 5_000 },
        }, ['talkId']),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      },
      preview: async (args) => {
        const source = mediaSource(args)
        const talk = await talkOf(args)
        if (args.itemId !== undefined) preparedOf(talk, args.itemId)
        return { talk: talk.meta.title, messages: args.caption ? [string(args.caption)] : [], note: source.startsWith('data:') ? string(args.mimeType) : source }
      },
      run: async (args, signal) => {
        const file = await readFile(await download(mediaSource(args), signal))
        signal.throwIfAborted()
        await updateTalk(string(args.talkId), (talk) => addMedia(talk, file, string(args.caption), args.itemId === undefined ? undefined : preparedOf(talk, args.itemId), place(talk, args.beforeId)), [file])
        return { added: 1 }
      },
    },
    {
      name: 'edit',
      definition: {
        title: 'Edit a message or slide',
        description: `Replace one message (or the caption of an image or video) with Markdown, which is not split, or one slide with Markdown or with slide: its JSON as get returns it, changed as needed. Markdown cannot keep diagrams and images. ${BLOCK_SHAPES}`,
        inputSchema: schema({ talkId: id, itemId: id, markdown, slide: { type: 'object' } }, ['talkId', 'itemId']),
        annotations: { readOnlyHint: false, destructiveHint: true },
      },
      preview: async (args) => {
        const talk = await talkOf(args)
        const next = edited(talk, args)
        return { talk: talk.meta.title, messages: [itemMarkdown(itemOf(next, args.itemId))], note: itemMarkdown(itemOf(talk, args.itemId)) }
      },
      run: async (args) => {
        await updateTalk(string(args.talkId), (talk) => edited(talk, args))
        return { edited: 1 }
      },
    },
    {
      name: 'delete',
      definition: {
        title: 'Delete messages or slides',
        description: 'Delete messages or slides that the audience has not seen.',
        inputSchema: schema({ talkId: id, itemIds: { type: 'array', items: id, minItems: 1, maxItems: 500 } }, ['talkId', 'itemIds']),
        annotations: { readOnlyHint: false, destructiveHint: true },
      },
      preview: async (args) => {
        const talk = await talkOf(args)
        return { talk: talk.meta.title, messages: (args.itemIds as string[]).map((itemId) => { const item = preparedOf(talk, itemId); return itemMarkdown(item) || item.kind }) }
      },
      run: async (args) => {
        const ids = [...new Set(args.itemIds as string[])]
        await updateTalk(string(args.talkId), (talk) => {
          for (const itemId of ids) preparedOf(talk, itemId)
          return ids.reduce(removeItem, talk)
        })
        return { deleted: ids.length }
      },
    },
  ]
}
