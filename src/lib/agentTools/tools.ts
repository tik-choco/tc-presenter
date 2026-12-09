// What an AI agent can do through mistl: write talks and their prepared
// messages. Sending to the audience, and anything already sent, stays with
// the presenter.
import type { ToolDefinition } from '@tik-choco/mistlib-mcp'
import { readFile } from '../../features/chat/files'
import { splitMarkdown } from '../../features/chat/markdown'
import { IMAGE_TYPES, MAX_ASSET_BYTES, MAX_TEXT, MAX_TITLE, VIDEO_TYPES, addItems, createTalk, describeItem, describeTalk, editItem, lastChange, mediaItem, preparedItems, publishedItems, removeItem, textItem } from '../../features/chat/model'
import type { Talk, TalkItem } from '../../features/chat/model'
import type { AssetData } from '../../features/chat/store'

type Args = Record<string, unknown>

/** Where the talks are: features/chat/store in the app, the library in the CLI. */
export interface TalkStore {
  listTalks(): Promise<Talk[]>
  getTalk(id: string): Promise<Talk | undefined>
  addTalk(talk: Talk): Promise<void>
  updateTalk(id: string, edit: (talk: Talk) => Talk, files?: AssetData[]): Promise<void>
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
const SPLIT = 'Markdown (GFM tables, fenced code, $inline$ and $$block$$ math). It is split automatically: every sentence, line, heading, list item, table, code block, formula and quote becomes one chat message that the presenter reveals with one key press. Write short spoken-style sentences, not slides.'

const string = (value: unknown) => (typeof value === 'string' ? value : '')

function preparedOf(talk: Talk, itemId: unknown): TalkItem {
  const item = talk.items.find((entry) => entry.id === itemId)
  if (!item) throw new Error(`Message not found: ${string(itemId)}`)
  if (item.publishedAt !== null) throw new Error('This message was already sent; only the presenter can change it')
  return item
}

function script(args: Args): string[] {
  const messages = splitMarkdown(string(args.markdown))
  if (!messages.length) throw new Error('The text contains no messages')
  return messages
}

/** The position is checked inside the edit, where the queue cannot change any more. */
function place(talk: Talk, beforeId: unknown) {
  return { beforeId: beforeId === undefined ? null : preparedOf(talk, beforeId).id }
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

export function createAgentTools({ listTalks, getTalk, addTalk, updateTalk }: TalkStore): AgentTool[] {
  async function talkOf(args: Args): Promise<Talk> {
    const talk = await getTalk(string(args.talkId))
    if (!talk) throw new Error('Presentation not found')
    return talk
  }

  return [
    {
      name: 'list',
      definition: { title: 'List presentations', description: 'List chat-style presentations, most recently changed first.', inputSchema: schema({}, []), annotations: { readOnlyHint: true } },
      run: async () => ({ talks: (await listTalks()).sort((a, b) => lastChange(b) - lastChange(a)).slice(0, 200).map(describeTalk) }),
    },
    {
      name: 'get',
      definition: {
        title: 'Read a presentation',
        description: 'Read the messages of a presentation in order. Use nextOffset to continue when it is not null.',
        inputSchema: schema({ talkId: id, offset: { type: 'integer', minimum: 0 } }, ['talkId']),
        annotations: { readOnlyHint: true },
      },
      run: async (args) => {
        const talk = await talkOf(args)
        const items = [...publishedItems(talk), ...preparedItems(talk)]
        const offset = typeof args.offset === 'number' ? args.offset : 0
        let end = offset
        for (let chars = 0; end < items.length && end < offset + 500; end += 1) {
          chars += items[end].text.length
          if (end > offset && chars > PAGE_CHARS) break
        }
        return {
          ...describeTalk(talk),
          messages: items.slice(offset, end).map(describeItem),
          nextOffset: end < items.length ? end : null,
        }
      },
    },
    {
      name: 'create',
      definition: {
        title: 'Create a presentation',
        description: `Create a presentation with its complete script in one call. ${SPLIT}`,
        inputSchema: schema({ title: { type: 'string', minLength: 1, maxLength: MAX_TITLE }, markdown }, ['title', 'markdown']),
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      preview: async (args) => ({ talk: string(args.title), messages: script(args) }),
      run: async (args) => {
        const talk = addItems(createTalk(string(args.title)), script(args).map(textItem))
        await addTalk(talk)
        return describeTalk(talk)
      },
    },
    {
      name: 'add',
      definition: {
        title: 'Add messages',
        description: `Add prepared messages to a presentation, at the end or before another prepared message. ${SPLIT}`,
        inputSchema: schema({ talkId: id, markdown, beforeId: id }, ['talkId', 'markdown']),
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      preview: async (args) => ({ talk: (await talkOf(args)).meta.title, messages: script(args) }),
      run: async (args) => {
        const messages = script(args).map(textItem)
        await updateTalk(string(args.talkId), (talk) => addItems(talk, messages, place(talk, args.beforeId)))
        return { added: messages.length }
      },
    },
    {
      name: 'add_media',
      definition: {
        title: 'Add an image or video',
        description: `Add a prepared image or video. Pass an https url that allows cross-origin downloads (up to 32 MB), or base64 data with mimeType for small images. Types: ${[...IMAGE_TYPES, ...VIDEO_TYPES].join(', ')}.`,
        inputSchema: schema({
          talkId: id, beforeId: id,
          url: { type: 'string', minLength: 1, maxLength: 2_000 },
          data: { type: 'string', minLength: 1, maxLength: 450_000 },
          mimeType: { type: 'string', enum: [...IMAGE_TYPES, ...VIDEO_TYPES] },
          caption: { type: 'string', maxLength: 5_000 },
        }, ['talkId']),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      },
      preview: async (args) => {
        const source = mediaSource(args)
        return { talk: (await talkOf(args)).meta.title, messages: args.caption ? [string(args.caption)] : [], note: source.startsWith('data:') ? string(args.mimeType) : source }
      },
      run: async (args, signal) => {
        const file = await readFile(await download(mediaSource(args), signal))
        signal.throwIfAborted()
        await updateTalk(string(args.talkId), (talk) => addItems(talk, [mediaItem(file, string(args.caption))], place(talk, args.beforeId)), [file])
        return { added: 1 }
      },
    },
    {
      name: 'edit',
      definition: {
        title: 'Edit a message',
        description: 'Replace the Markdown (or the caption) of one prepared message. The text is not split.',
        inputSchema: schema({ talkId: id, itemId: id, markdown }, ['talkId', 'itemId', 'markdown']),
        annotations: { readOnlyHint: false, destructiveHint: true },
      },
      preview: async (args) => {
        const talk = await talkOf(args)
        return { talk: talk.meta.title, messages: [string(args.markdown)], note: preparedOf(talk, args.itemId).text }
      },
      run: async (args) => {
        await updateTalk(string(args.talkId), (talk) => editItem(talk, preparedOf(talk, args.itemId).id, string(args.markdown)))
        return { edited: 1 }
      },
    },
    {
      name: 'delete',
      definition: {
        title: 'Delete messages',
        description: 'Delete prepared messages from a presentation.',
        inputSchema: schema({ talkId: id, itemIds: { type: 'array', items: id, minItems: 1, maxItems: 500 } }, ['talkId', 'itemIds']),
        annotations: { readOnlyHint: false, destructiveHint: true },
      },
      preview: async (args) => {
        const talk = await talkOf(args)
        return { talk: talk.meta.title, messages: (args.itemIds as string[]).map((itemId) => { const item = preparedOf(talk, itemId); return item.text || item.kind }) }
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
