// Markdown -> slides. What the app's editor can edit (paragraphs, bullets and
// a table, in this order) goes into the slide's body; other mixtures become blocks.
import { Marked } from 'marked'
import type { Token, Tokens } from 'marked'
import { plainText } from '../src/features/chat/markdown'
import { createBlankSlide } from '../src/lib/blankDeck'
import type { ContentBlock, Slide, SlideBullet } from '../src/types'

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

function slideOf(heading: Tokens.Heading | null, tokens: Token[], first: boolean): Slide {
  const slide = createBlankSlide(0)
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

export function readSlides(markdown: string, atStart: boolean): Slide[] {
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
