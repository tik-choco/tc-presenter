// Slides as Markdown, and other texts of a presentation's items, for the CLI
// and AI agents.
import { Marked } from 'marked'
import type { Token, Tokens } from 'marked'
import { bodyToBlocks, createBlankSlide } from '../../lib/blankDeck'
import type { ContentBlock, ImageRefBlock, PositionedBlock, SlideBullet } from '../../types'
import { plainText } from './markdown'
import { addItems, assetRef, createTalk, editSlide, kindForMime, mediaItem, normalizeContent, publishedItems, slideItem } from './model'
import type { Asset, DeckMeta, SlideContent, Talk, TalkItem } from './model'

// ---- Markdown -> slides --------------------------------------------------------
// What the app's editor can edit (paragraphs, bullets and a table, in this
// order) goes into the slide's body; other mixtures become blocks.

const lexer = new Marked({ gfm: true })
/** Formulas and code have no plain text; they stay as written. */
const textOf = (markdown: string) => plainText(markdown) || markdown.trim()

function bullets(list: Tokens.List, level = 0): SlideBullet[] {
  return list.items.flatMap((item) => {
    const nested = item.tokens.filter((token): token is Tokens.List => token.type === 'list')
    const text = item.tokens.filter((token) => token.type !== 'list' && token.type !== 'space').map((token) => (token.type === 'code' ? (token as Tokens.Code).text : textOf(token.raw))).join(' ')
    return [...(text ? [{ text, level }] : []), ...nested.flatMap((entry) => bullets(entry, level + 1))]
  })
}

function block(token: Token): ContentBlock | null {
  switch (token.type) {
    case 'list': return { kind: 'bulletList', bullets: bullets(token as Tokens.List) }
    case 'blockquote': return { kind: 'quote', text: textOf((token as Tokens.Blockquote).text) }
    case 'table': {
      const { header, rows } = token as Tokens.Table
      const cells = (row: Tokens.TableCell[]) => row.map((cell) => plainText(cell.text))
      return { kind: 'visual', visual: { kind: 'table', elements: [], dataTable: { headers: cells(header), rows: rows.map(cells), unit: '', significantDigits: 0 } } }
    }
    case 'code': return { kind: 'paragraph', text: (token as Tokens.Code).text }
    default: {
      const text = textOf(token.raw)
      return text ? { kind: 'paragraph', text } : null
    }
  }
}

function slideOf(heading: Tokens.Heading | null, tokens: Token[], first: boolean): SlideContent {
  const { id: _, index: __, ...slide } = createBlankSlide(0)
  if (heading) slide.title = { text: plainText(heading.text) }
  const notes = tokens.filter((token) => token.type === 'html').map((token) => /^\s*<!--([\s\S]*?)-->\s*$/.exec(token.raw)?.[1].trim() ?? '')
  slide.speakerNotes = notes.filter(Boolean).join('\n\n')
  const blocks = tokens.filter((token) => !['html', 'space', 'def'].includes(token.type)).map(block).filter((entry) => entry !== null)
  const kinds = blocks.map(({ kind }) => ({ paragraph: 'p', bulletList: 'b', visual: 'v' } as Record<string, string>)[kind] ?? 'x').join('')
  if (!/^p*b*v?$/.test(kinds)) return { ...slide, blocks }
  for (const entry of blocks) {
    if (entry.kind === 'paragraph') slide.body.paragraphs.push(entry.text)
    else if (entry.kind === 'bulletList') slide.body.bullets.push(...entry.bullets)
    else if (entry.kind === 'visual') slide.visual = entry.visual
  }
  if (heading?.depth === 1 && /^p*$/.test(kinds)) slide.type = first ? 'title' : 'section_break'
  return slide
}

/** Headings (# and ##) and --- start a slide, and comments are speaker notes. `atStart`: a first # heading becomes the title slide. */
export function readSlides(markdown: string, atStart: boolean): SlideContent[] {
  const slides: { heading: Tokens.Heading | null; tokens: Token[] }[] = []
  let open = false
  for (const token of lexer.lexer(markdown)) {
    const heading = token.type === 'heading' && (token as Tokens.Heading).depth <= 2 ? token as Tokens.Heading : null
    if (token.type === 'hr') { open = false; continue }
    if (token.type === 'space' && !open) continue
    if (heading || !open) slides.push({ heading, tokens: [] })
    open = true
    if (!heading) slides.at(-1)!.tokens.push(token)
  }
  if (!slides.length) throw new Error('The text contains no slides')
  return slides.map(({ heading, tokens }, index) => slideOf(heading, tokens, atStart && index === 0))
}

export function readSlide(markdown: string, atStart: boolean): SlideContent {
  const slides = readSlides(markdown, atStart)
  if (slides.length !== 1) throw new Error(`The text contains ${slides.length} slides instead of one`)
  return slides[0]
}

// ---- Slides -> Markdown --------------------------------------------------------

const blocksOf = (slide: SlideContent): PositionedBlock[] => (slide.blocks?.length ? slide.blocks : bodyToBlocks(slide))

function blockMarkdown(entry: PositionedBlock): string {
  switch (entry.kind) {
    case 'paragraph': return entry.text
    case 'bulletList': return entry.bullets.map(({ text, level }) => `${'  '.repeat(level)}- ${text}`).join('\n')
    case 'quote': return `> ${entry.text.replaceAll('\n', '\n> ')}`
    case 'imageRef': return `[image: ${entry.caption}]`
    case 'visual': {
      const table = entry.visual.dataTable
      const row = (cells: string[]) => `| ${cells.map((cell) => cell.replaceAll('|', '\\|')).join(' | ')} |`
      return table ? [row(table.headers), row(table.headers.map(() => '---')), ...table.rows.map(row)].join('\n') : `[${entry.visual.kind}]`
    }
    default: return `[${entry.kind}]`
  }
}

/** For reading. Diagrams and images appear as [their kind], which Markdown cannot bring back. */
export function slideMarkdown(slide: SlideContent): string {
  const hero = slide.type === 'title' || slide.type === 'section_break'
  return [
    ...(slide.title.text ? [`${hero ? '#' : '##'} ${slide.title.text}`] : []),
    ...blocksOf(slide).map(blockMarkdown),
    ...(slide.speakerNotes ? [`<!-- ${slide.speakerNotes} -->`] : []),
  ].join('\n\n')
}

export const itemMarkdown = (item: Pick<TalkItem, 'slide' | 'text'>) => (item.slide ? slideMarkdown(item.slide) : item.text)

/** How AI agents (lib/agentTools) and the CLI's --json describe the items of a presentation. */
export function describeItems(talk: Talk) {
  const sent = new Set(publishedItems(talk).map(({ id }) => id))
  return (item: TalkItem) => ({ id: item.id, kind: item.kind, markdown: itemMarkdown(item), ...(item.slide ? { slide: item.slide } : {}), sent: sent.has(item.id) })
}

/** What is said about an item: the message itself, or the notes of a slide. */
export const spokenText = (item: TalkItem) => (item.slide ? item.slide.speakerNotes.trim() : plainText(item.text))

/** Whether everything in `raw` is also in what `normalizeContent` made of it. */
export function isComplete(raw: unknown, kept: unknown = normalizeContent(raw)): boolean {
  if (raw === null || raw === undefined || raw === '') return true
  if (typeof raw !== 'object' || typeof kept !== 'object' || kept === null) return raw === kept
  if (Array.isArray(raw) && raw.length !== (kept as unknown[]).length) return false
  return Object.entries(raw).every(([key, value]) => isComplete(value, (kept as Record<string, unknown>)[key] ?? null))
}

// ---- Images --------------------------------------------------------------------

function withImage(slide: SlideContent, asset: Asset, caption: string): SlideContent {
  if (slide.type === 'title' || slide.type === 'section_break') throw new Error('Title slides cannot have images')
  const image: ImageRefBlock = { kind: 'imageRef', caption, assetId: assetRef(asset), fit: 'contain' }
  return { ...slide, blocks: [...blocksOf(slide), image] }
}

/** Adds an image or video to a chat. Slides take images: on `target`, or as a slide of its own. */
export function addMedia(talk: Talk, file: { asset: Asset }, caption: string, target: TalkItem | undefined, place: { beforeId: string | null }): Talk {
  if (!talk.meta.deck) {
    if (target) throw new Error('Only slides can take an image')
    return addItems(talk, [mediaItem(file, caption)], place)
  }
  if (kindForMime(file.asset.mime) !== 'image') throw new Error('Slides can only have images')
  if (target) {
    if (place.beforeId !== null) throw new Error('An image on a slide has no position of its own')
    return editSlide(talk, target.id, withImage(target.slide!, file.asset, caption))
  }
  const { id: _, index: __, ...slide } = createBlankSlide(0)
  return addItems(talk, [slideItem(withImage(slide, file.asset, caption))], place)
}

export const createSlideTalk = (title: string, deck: DeckMeta, slides: SlideContent[]): Talk => addItems(createTalk(title, { deck }), slides.map(slideItem))
