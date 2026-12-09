// Slide decks: writing, judging and exporting them.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { DECK_THEME_PRESETS } from '../src/features/editor/deckThemePresets'
import { MAX_ASSET_BYTES, assetId } from '../src/features/chat/model'
import { normalizeSlide } from '../src/features/generate/parse'
import { bodyToBlocks, createBlankDeck } from '../src/lib/blankDeck'
import type { Deck, DeckTheme, PositionedBlock, Slide } from '../src/types'
import { aiOptions, setupAi } from './ai'
import { withEngine } from './browser'
import { find, flag, note, readText, saveFile, short, string, titled } from './command'
import type { Command, Output } from './command'
import { readSlides } from './deckMarkdown'
import { deckImages } from './store'
import type { AssetBytes, Store } from './store'

export const DECK_HELP = `Slide decks
  deck list                             List slide decks, last changed first
  deck get <deck> [slide]               Show a deck or one of its slides (--json: everything in it)
  deck create <title> [slides.md] [--lang <code>] [--theme <name>]
                                        Create a deck, blank or from Markdown: # and ## headings and --- start
                                        a slide, <!-- comments --> are speaker notes
  deck set <deck> [--title <text>] [--author <text>] [--lang <code>] [--theme <name>]
                                        Themes: ${DECK_THEME_PRESETS.map(({ id }) => id).join(', ')}
  deck add <deck> <slides.md> [--before <slide>]
  deck add-image <deck> <slide> <file> [--caption <text>]
  deck edit <deck> <slide> <file>       Replace a slide with Markdown, or with the JSON that get prints (.json)
  deck move <deck> <slide> [--before <slide>]
  deck remove <deck> <slide>...
  deck delete <deck>
  deck evaluate <deck> [--judge] [--vision]
                                        Score a deck by rules, and by asking a model to read or look at it
  deck export <deck> <file> [--force]   .json (for import), or with a browser .pdf, .pptx, .png (one file per
                                        slide) or silent .mp4 (.webm where the browser has no MP4)
  deck import <file.json> [--force]     Load an exported deck (--force: replace the one that is here)
  <slide> is its number, or its id as above.`

// ---- Reading ----------------------------------------------------------------

const deckOf = (store: Store, ref: string) => find(store.listDecks(), ref, 'deck')

function slideOf(deck: Deck, ref: string): Slide {
  if (!/^\d{1,3}$/.test(ref)) return find(deck.slides, ref, 'slide')
  const slide = deck.slides[Number(ref) - 1]
  if (!slide) throw new Error(`This deck has ${deck.slides.length} slides`)
  return slide
}

export function themeOf(name: unknown): DeckTheme | undefined {
  if (name === undefined) return undefined
  const preset = DECK_THEME_PRESETS.find(({ id }) => id === name)
  if (!preset) throw new Error(`No such theme: ${name} (use ${DECK_THEME_PRESETS.map(({ id }) => id).join(', ')})`)
  return preset.theme
}

function language(value: unknown): string | undefined {
  if (value !== undefined && !/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(String(value))) throw new Error('--lang must be a language code such as en or ja')
  return value as string | undefined
}

const describeDeck = (deck: Deck) => ({ deckId: deck.id, title: deck.title, lang: deck.lang, slides: deck.slides.length, updatedAt: deck.updatedAt })
const deckLine = (deck: Deck) => `${short(deck.id)}  ${deck.title}  (${deck.slides.length} slides)`
export const deckDetails = (deck: Deck): Output => ({ text: deckLine(deck), json: describeDeck(deck) })

function blockText(block: PositionedBlock): string[] {
  switch (block.kind) {
    case 'paragraph': return [block.text]
    case 'bulletList': return block.bullets.map(({ text, level }) => `${'  '.repeat(level)}- ${text}`)
    case 'quote': return [`> ${block.text}`]
    case 'imageRef': return [`[image] ${block.caption}`]
    case 'visual': return block.visual.dataTable ? [block.visual.dataTable.headers, ...block.visual.dataTable.rows].map((row) => row.join(' | ')) : [`[${block.visual.kind}]`]
    default: return [`[${block.kind}]`]
  }
}

function slideText(slide: Slide): string {
  const blocks = slide.blocks?.length ? slide.blocks : bodyToBlocks(slide)
  return [`${slide.index}. ${slide.title.text || '(no title)'}`, ...blocks.flatMap(blockText), ...(slide.speakerNotes ? [`Notes: ${slide.speakerNotes}`] : [])].join('\n').replaceAll('\n', '\n   ')
}

// ---- Editing ----------------------------------------------------------------

/** Applies `edit` to the stored deck; page numbers follow the order. */
function change(store: Store, ref: string, edit: (deck: Deck) => Partial<Deck>, files: AssetBytes[] = []): Output {
  let next: Deck | undefined
  store.updateDeck(deckOf(store, ref).id, (deck) => {
    if (!deck) throw new Error('This deck no longer exists')
    const edited = { ...deck, ...edit(deck), updatedAt: new Date().toISOString() }
    return next = { ...edited, slides: edited.slides.map((slide, index) => ({ ...slide, index: index + 1 })) }
  }, files)
  return deckDetails(next!)
}

function insert(slides: Slide[], added: Slide[], before: Slide | null): Slide[] {
  const at = before ? slides.findIndex(({ id }) => id === before.id) : slides.length
  return [...slides.slice(0, at), ...added, ...slides.slice(at)]
}

function parseJson(text: string, what: string): Record<string, any> {
  let value
  try { value = JSON.parse(text) } catch { /* reported below */ }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`This is not ${what}`)
  return value
}

/** Whether everything in `raw` is also in `kept`, which normalizeSlide made from it. */
function contains(kept: any, raw: any): boolean {
  if (raw === null || raw === undefined || raw === '') return true
  if (typeof raw !== 'object' || typeof kept !== 'object' || kept === null) return raw === kept
  if (Array.isArray(raw) && raw.length !== kept.length) return false
  return Object.keys(raw).every((key) => contains(kept[key], raw[key]))
}

// ---- Images -----------------------------------------------------------------

/** Blocks name only the bytes, so the type is read from them. */
function imageType(bytes: Uint8Array): string | null {
  const head = Buffer.from(bytes.subarray(0, 16)).toString('latin1')
  return head.startsWith('\x89PNG') ? 'image/png' : head.startsWith('\xff\xd8\xff') ? 'image/jpeg' : head.startsWith('GIF8') ? 'image/gif'
    : /^RIFF....WEBP/s.test(head) ? 'image/webp' : /^....ftypavi/s.test(head) ? 'image/avif' : null
}

async function imageFile(bytes: Uint8Array<ArrayBuffer>, name: string): Promise<AssetBytes> {
  const mime = imageType(bytes)
  if (!mime) throw new Error(`${name} is not a PNG, JPEG, GIF, WebP or AVIF image`)
  if (bytes.length > MAX_ASSET_BYTES) throw new Error(`${name} is larger than 32 MB`)
  return { asset: { id: await assetId(bytes), mime, size: bytes.length }, bytes }
}

function imagesOf(store: Store, deck: Deck): Record<string, string> {
  return Object.fromEntries(deckImages(deck).map((id) => {
    const bytes = store.getAsset(id)
    if (!bytes) throw new Error(`An image of this deck is missing: ${id}`)
    return [id, `data:${imageType(bytes)};base64,${Buffer.from(bytes).toString('base64')}`]
  }))
}

// ---- Files ------------------------------------------------------------------

const FILE_TYPE = 'tc-presenter:deck-file'
const COLORS = ['primary', 'secondary', 'accentWarning', 'neutralGray', 'background', 'textPrimary'] as const

function readTheme(value: any): DeckTheme {
  const { colorPalette, aspectRatio, fontFamily } = value ?? {}
  if (!COLORS.every((name) => /^#[0-9a-f]{6}$/i.test(colorPalette?.[name])) || !['16:9', '4:3'].includes(aspectRatio) || typeof fontFamily !== 'string' || fontFamily.length > 500) throw new Error('The theme in this file is invalid')
  return { colorPalette: Object.fromEntries(COLORS.map((name) => [name, colorPalette[name]])) as DeckTheme['colorPalette'], aspectRatio, fontFamily }
}

async function readDeckFile(text: string): Promise<{ deck: Deck; files: AssetBytes[] }> {
  const root = parseJson(text, 'a file made by "deck export"')
  if (root.type !== FILE_TYPE) throw new Error('This is not a file made by "deck export"')
  if (root.v !== 1) throw new Error('This file was made by a newer version of tc-presenter')
  const raw = root.deck ?? {}
  const id = (value: unknown) => { if (typeof value !== 'string' || !/^[\w-]{4,128}$/.test(value)) throw new Error('An id in this file is invalid'); return value }
  const date = (value: unknown) => { if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw new Error('A date in this file is invalid'); return value }
  if (!Array.isArray(raw.slides) || !raw.slides.length || raw.slides.length > 999) throw new Error('This file contains no slides, or too many')
  const deck: Deck = {
    id: id(raw.id), title: titled(String(raw.title ?? '')), lang: language(String(raw.lang))!, ...(typeof raw.author === 'string' ? { author: raw.author } : {}), theme: readTheme(raw.theme),
    slides: raw.slides.map((slide: any, index: number) => ({ ...normalizeSlide(slide, index + 1), id: id(slide?.id) })),
    createdAt: date(raw.createdAt), updatedAt: date(raw.updatedAt),
  }
  for (const [index, slide] of deck.slides.entries()) if (!contains({ ...slide, index: raw.slides[index].index }, raw.slides[index])) note(`Unknown or invalid parts of slide ${index + 1} were left out`)
  if (new Set(deck.slides.map((slide) => slide.id)).size !== deck.slides.length) throw new Error('Two slides in this file have the same id')
  const files = await Promise.all([...new Set(deckImages(deck))].map(async (image) => {
    const file = await imageFile(new Uint8Array(Buffer.from(String(root.images?.[image] ?? '').split(',')[1] ?? '', 'base64')), `An image in this file (${image})`)
    if (file.asset.id !== image) throw new Error(`An image in this file is damaged: ${image}`)
    return file
  }))
  return { deck, files }
}

function withDeck<T>(store: Store, deck: Deck, run: (page: Page) => Promise<T>): Promise<T> {
  const images = imagesOf(store, deck)
  return withEngine(store, async (page) => {
    await page.exposeFunction('cliStatus', note)
    await page.evaluate(async (entries) => (await window.engine.decks()).load(entries), images)
    return run(page)
  })
}

async function renderSlide(page: Page, deck: Deck, index: number, scale: number): Promise<string> {
  const png = await page.evaluate(async ({ deck, index, scale }) => (await window.engine.decks()).render(deck, index, scale), { deck, index, scale })
  if (!png) throw new Error(`Slide ${index + 1} could not be rendered`)
  return png
}

async function exportDeck(store: Store, deck: Deck, file: string, force: unknown): Promise<string[]> {
  const extension = path.extname(file).toLowerCase()
  if (extension === '.json') {
    saveFile(file, `${JSON.stringify({ type: FILE_TYPE, v: 1, deck, images: imagesOf(store, deck) })}\n`, force)
    return [file]
  }
  if (extension === '.png') {
    const digits = Math.max(2, String(deck.slides.length).length)
    return withDeck(store, deck, async (page) => {
      const files = []
      for (const index of deck.slides.keys()) {
        const name = path.join(path.dirname(file), `${path.parse(file).name}-${String(index + 1).padStart(digits, '0')}.png`)
        saveFile(name, Buffer.from((await renderSlide(page, deck, index, 2)).split(',')[1], 'base64'), force)
        files.push(name)
      }
      return files
    })
  }
  const format = ({ '.pdf': 'pdf', '.pptx': 'pptx', '.mp4': 'video', '.webm': 'video' } as const)[extension]
  if (!format) throw new Error('The file must end in .json, .pdf, .pptx, .png, .mp4 or .webm')
  return withDeck(store, deck, async (page) => {
    // The exporters go on with an empty page when a slide fails, and only log it.
    const failures: string[] = []
    page.on('console', (message) => { if (message.type() === 'error' && /failed to rasterize/.test(message.text())) failures.push(message.text()) })
    const waiting = page.waitForEvent('download', { timeout: 0 })
    waiting.catch(() => {})
    await page.evaluate(async ({ deck, format }) => (await window.engine.decks()).save(deck, format), { deck, format })
    const download = await waiting
    if (failures.length) throw new Error(failures.join('\n'))
    const made = path.extname(download.suggestedFilename())
    if (made !== extension) throw new Error(made === '.webm' ? 'This browser cannot write .mp4; use .webm, or install Chrome' : `This browser writes ${made}; use that extension`)
    saveFile(file, readFileSync(await download.path()), force)
    return [file]
  })
}

export const deckCommands: Record<string, Command> = {
  'deck list': {
    args: [0, 0],
    run: (store) => {
      const decks = store.listDecks().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      return { text: decks.map(deckLine).join('\n') || 'No decks', json: { decks: decks.map(describeDeck) } }
    },
  },
  'deck get': {
    args: [1, 2],
    run: (store, [ref, slide]) => {
      const deck = deckOf(store, ref)
      if (slide === undefined) return { text: [deckLine(deck), ...deck.slides.map(slideText)].join('\n\n'), json: deck }
      const found = slideOf(deck, slide)
      return { text: slideText(found), json: found }
    },
  },
  'deck create': {
    args: [1, 2],
    options: { lang: string, theme: string },
    run: (store, [title, file], values) => {
      const blank = createBlankDeck()
      const slides = file === undefined ? blank.slides : readSlides(readText(file), true).map((slide, index) => ({ ...slide, index: index + 1 }))
      const deck = { ...blank, title: titled(title), lang: language(values.lang) ?? blank.lang, theme: themeOf(values.theme) ?? blank.theme, slides }
      store.updateDeck(deck.id, () => deck)
      return deckDetails(deck)
    },
  },
  'deck set': {
    args: [1, 1],
    options: { title: string, author: string, lang: string, theme: string },
    run: (store, [ref], values) => {
      const patch = {
        ...(values.title !== undefined ? { title: titled(String(values.title)) } : {}), ...(values.author !== undefined ? { author: String(values.author) } : {}),
        ...(values.lang !== undefined ? { lang: language(values.lang) } : {}), ...(values.theme !== undefined ? { theme: themeOf(values.theme) } : {}),
      }
      if (!Object.keys(patch).length) throw new Error('Nothing to change')
      return change(store, ref, () => patch)
    },
  },
  'deck add': {
    args: [2, 2],
    options: { before: string },
    run: (store, [ref, file], { before }) => {
      const added = readSlides(readText(file), false)
      return change(store, ref, (deck) => ({ slides: insert(deck.slides, added, before === undefined ? null : slideOf(deck, String(before))) }))
    },
  },
  'deck add-image': {
    args: [3, 3],
    options: { caption: string },
    run: async (store, [ref, slide, file], { caption }) => {
      const image = await imageFile(new Uint8Array(readFileSync(file)), file)
      return change(store, ref, (deck) => {
        const { id, type } = slideOf(deck, slide)
        if (type === 'title' || type === 'section_break') throw new Error('Title slides cannot have images')
        const block: PositionedBlock = { kind: 'imageRef', caption: String(caption || path.parse(file).name), assetId: image.asset.id, fit: 'contain' }
        return { slides: deck.slides.map((entry) => (entry.id === id ? { ...entry, blocks: [...(entry.blocks?.length ? entry.blocks : bodyToBlocks(entry)), block] } : entry)) }
      }, [image])
    },
  },
  'deck edit': {
    args: [3, 3],
    run: (store, [ref, slide, file]) => {
      const text = readText(file)
      return change(store, ref, (deck) => {
        const old = slideOf(deck, slide)
        let next: Slide
        if (path.extname(file).toLowerCase() === '.json') {
          const raw = parseJson(text, 'the JSON of a slide')
          next = normalizeSlide(raw, old.index)
          const { id: _id, index: _index, ...content } = raw
          if (!contains(next, content)) note('Unknown or invalid parts of the slide were left out')
          const known = new Set(deckImages(deck))
          if (deckImages({ ...deck, slides: [next] }).some((id) => !known.has(id))) throw new Error('The slide refers to an image that is not in this deck; use add-image')
        } else {
          const slides = readSlides(text, old.index === 1)
          if (slides.length !== 1) throw new Error(`The text contains ${slides.length} slides instead of one`)
          next = slides[0]
        }
        return { slides: deck.slides.map((entry) => (entry.id === old.id ? { ...next, id: old.id } : entry)) }
      })
    },
  },
  'deck move': {
    args: [2, 2],
    options: { before: string },
    run: (store, [ref, slide], { before }) => change(store, ref, (deck) => {
      const moved = slideOf(deck, slide)
      const target = before === undefined ? null : slideOf(deck, String(before))
      return target?.id === moved.id ? {} : { slides: insert(deck.slides.filter(({ id }) => id !== moved.id), [moved], target) }
    }),
  },
  'deck remove': {
    args: [2, Infinity],
    run: (store, [ref, ...slides]) => change(store, ref, (deck) => {
      const ids = new Set(slides.map((slide) => slideOf(deck, slide).id))
      if (ids.size === deck.slides.length) throw new Error('A deck needs at least one slide; use "deck delete" to delete it')
      return { slides: deck.slides.filter(({ id }) => !ids.has(id)) }
    }),
  },
  'deck delete': {
    args: [1, 1],
    run: (store, [ref]) => {
      const deck = deckOf(store, ref)
      store.updateDeck(deck.id, () => null)
      return { text: `Deleted ${deck.title}`, json: { deleted: deck.id } }
    },
  },
  'deck export': {
    args: [2, 2],
    options: { force: flag },
    run: async (store, [ref, file], { force }) => {
      const deck = deckOf(store, ref)
      const files = await exportDeck(store, deck, file, force)
      return { text: `Saved ${files.join('\n      ')}`, json: { deckId: deck.id, files } }
    },
  },
  'deck import': {
    args: [1, 1],
    options: { force: flag },
    run: async (store, [file], { force }) => {
      const { deck, files } = await readDeckFile(readText(file))
      store.updateDeck(deck.id, (current) => {
        if (current && !force) throw new Error('This deck is already here; use --force to replace it')
        return deck
      }, files)
      return deckDetails(deck)
    },
  },
  'deck evaluate': {
    args: [1, 1],
    options: { judge: flag, vision: flag, ...aiOptions },
    run: async (store, [ref], values) => {
      const deck = deckOf(store, ref)
      const ai = values.judge || values.vision ? await setupAi(values) : null
      const { evaluateDeck } = await import('../src/lib/evaluator')
      const evaluate = (page?: Page) => evaluateDeck(deck, {
        useLlmJudge: !!values.judge, useVisionJudge: !!values.vision,
        ...(page ? { renderSlide: (slide) => renderSlide(page, deck, slide.index - 1, 1) } : {}),
      })
      const score = values.vision ? await withDeck(store, deck, evaluate) : await evaluate()
      // Judges that fail are left out of the score; whoever asked for one has to know.
      for (const [asked, id] of [[values.judge, 'narrative_flow'], [values.vision, 'vision_design_compliance']]) {
        if (asked && !score.metrics.some((metric) => metric.id === id)) throw new Error(`The deck could not be judged: ${ai!.problem()}`)
      }
      return {
        text: [`Score: ${score.total}${score.gate ? ' (has a serious defect)' : ''}`, ...score.metrics.map(({ label, score: value, reason }) => `${String(Math.round(value * 100)).padStart(3)}  ${label}${reason ? `: ${reason}` : ''}`)].join('\n'),
        json: score,
      }
    },
  },
}
