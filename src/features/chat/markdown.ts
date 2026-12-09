// Markdown -> safe HTML. Talks can come from other people, so raw HTML is
// shown as text, images become links (loading them would reveal who is
// watching), and the result is sanitized once more before use.
import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import katex from 'katex'
import { Marked } from 'marked'
import type { Token, TokenizerAndRendererExtension, Tokens } from 'marked'

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

function link(href: string, html: string): string {
  return /^(https?:|mailto:)/i.test(href) ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${html}</a>` : html
}

/** CommonMark leaves `**終わり。**次` unformatted because no space follows the punctuation, as is normal in Japanese and Chinese. */
const strongWithoutSpaces: TokenizerAndRendererExtension = {
  name: 'strong',
  level: 'inline',
  start: (src) => src.indexOf('**'),
  tokenizer(src) {
    const match = /^\*\*(?![\s*])((?:\\[^\n]|[^\\\n*])*?(?:\\[^\n]|[^\\\n*\s]))\*\*(?!\*)/.exec(src)
    return match ? { type: 'strong', raw: match[0], text: match[1], tokens: this.lexer.inlineTokens(match[1]) } : undefined
  },
}

function createRenderer(output: 'htmlAndMathml' | 'mathml'): Marked {
  const math = (tex: string, displayMode: boolean) => katex.renderToString(tex, { displayMode, output, throwOnError: false, trust: false, maxExpand: 200, maxSize: 20 })
  const blockMath: TokenizerAndRendererExtension = {
    name: 'blockMath',
    level: 'block',
    start: (src) => src.match(/^ {0,3}\$\$/m)?.index,
    tokenizer(src) {
      const match = /^ {0,3}\$\$([\s\S]+?)\$\$[ \t]*(?:\n|$)/.exec(src)
      return match ? { type: 'blockMath', raw: match[0], text: match[1].trim() } : undefined
    },
    renderer: (token) => `<div class="md-scroll">${math(token.text, true)}</div>`,
  }
  // Pandoc's rule: no space inside the dollars and no digit after them. That
  // leaves prices alone and works next to Japanese text, which has no spaces.
  const inlineMath: TokenizerAndRendererExtension = {
    name: 'inlineMath',
    level: 'inline',
    start: (src) => src.indexOf('$'),
    tokenizer(src) {
      const match = /^\$\$(?!\s)((?:\\[^\n]|[^\\\n$])+?)\$\$/.exec(src) ?? /^\$(?![\s$])((?:\\[^\n]|[^\\\n$])*?(?:\\[^\n]|[^\\\n$\s]))\$(?!\d)/.exec(src)
      return match ? { type: 'inlineMath', raw: match[0], text: match[1], display: match[0].startsWith('$$') } : undefined
    },
    renderer: (token) => math(token.text, token.display),
  }
  return new Marked({
    gfm: true,
    breaks: true,
    async: false,
    extensions: [blockMath, inlineMath, strongWithoutSpaces],
    renderer: {
      html: ({ text }) => escapeHtml(text),
      image: ({ href, text }) => link(href, escapeHtml(text || href)),
      link({ href, tokens }) { return link(href, this.parser.parseInline(tokens)) },
      code({ text, lang }) {
        const language = lang?.split(/\s/)[0] ?? ''
        const html = hljs.getLanguage(language) ? hljs.highlight(text, { language }).value : escapeHtml(text)
        return `<pre><code>${html}</code></pre>`
      },
      table(token: Tokens.Table) {
        const row = (cells: Tokens.TableCell[], tag: string) => `<tr>${cells.map((cell) => (
          `<${tag}${cell.align ? ` align="${cell.align}"` : ''}>${this.parser.parseInline(cell.tokens)}</${tag}>`
        )).join('')}</tr>`
        return `<div class="md-scroll"><table><thead>${row(token.header, 'th')}</thead><tbody>${token.rows.map((cells) => row(cells, 'td')).join('')}</tbody></table></div>`
      },
    },
  })
}

const screen = createRenderer('htmlAndMathml')
const standalone = createRenderer('mathml')

/**
 * HTML for documents outside the app, using the browser's own math layout, which needs no KaTeX stylesheet or fonts.
 * The CLI has no DOM to sanitize with, so the document must also forbid scripts and remote content (see talkHtml.ts).
 */
export const standaloneMarkdown = (text: string) => standalone.parse(text) as string

export function renderMarkdown(text: string): string {
  return sanitize(screen.parse(text) as string)
}

export function sanitize(html: string): string {
  return DOMPurify.sanitize(html, {
    ADD_TAGS: ['semantics', 'annotation'],
    ADD_ATTR: ['target', 'encoding'],
    FORBID_TAGS: ['style', 'form', 'img', 'video', 'audio', 'iframe', 'button', 'textarea', 'select'],
  })
}

// ---- One message per sentence ---------------------------------------------

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' })

/** Splits a paragraph at sentence ends and line breaks, never inside formatting, links, code, math or brackets. */
function splitParagraph(tokens: Token[], raw: string): string[] {
  // Same length as `raw`, with everything that must stay whole blanked out.
  let mask = ''
  for (const token of tokens) {
    if (token.type === 'text') mask += token.raw
    else if (token.type === 'br') mask += '\n'.padStart(token.raw.length)
    // "**Done.** Next" ends a sentence inside the formatting.
    else mask += (/[。．！？!?.]$/.exec('text' in token ? String(token.text) : '')?.[0] ?? 'x').padStart(token.raw.length, 'x')
  }
  mask = mask.replace(/「[^「」\n]*」|『[^『』\n]*』|（[^（）\n]*）/g, (quote) => 'x'.repeat(quote.length))
  return [...sentences.segment(mask)]
    .map(({ segment, index }) => raw.slice(index, index + segment.length).trim())
    .filter(Boolean)
    // A sentence that now starts a line must not turn into a list or heading.
    .map((part) => part.replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2').replace(/^(#{1,6}(?=\s|$)|[+*-](?=\s|$)|>)/, '\\$1'))
}

/** Headings, list items, tables, code blocks, formulas and quotes each become one message. */
export function splitMarkdown(text: string): string[] {
  const definitions: Tokens.Def[] = []
  const messages: string[] = []
  for (const token of screen.lexer(text)) {
    if (token.type === 'space' || token.type === 'hr') continue
    if (token.type === 'def') definitions.push(token as Tokens.Def)
    else if (token.type === 'paragraph') messages.push(...splitParagraph(token.tokens ?? [], token.raw.trimEnd()))
    else if (token.type === 'list') messages.push(...(token as Tokens.List).items.map((item) => item.raw.trimEnd()))
    else messages.push(token.raw.replace(/^\n+/, '').trimEnd())
  }
  // Reference links need their definition in the same message.
  return messages.map((message) => [
    message,
    ...definitions.filter(({ tag }) => message.toLowerCase().includes(`[${tag}]`)).map(({ raw }) => raw.trim()),
  ].join('\n\n'))
}

/** What can be read aloud or shown as a subtitle: no formatting, code blocks, tables or display formulas. */
export function plainText(text: string): string {
  const read = (token: Token): string => {
    if (['code', 'table', 'blockMath', 'def', 'hr'].includes(token.type)) return ''
    if (token.type === 'space' || token.type === 'br') return ' '
    if (token.type === 'list') return (token as Tokens.List).items.map(read).join(' ')
    if ('tokens' in token && token.tokens) return token.tokens.map(read).join('') + (token.type === 'paragraph' || token.type === 'heading' ? ' ' : '')
    return 'text' in token ? String(token.text) : ''
  }
  return screen.lexer(text).map(read).join(' ').replace(/\s+/g, ' ').trim()
}
