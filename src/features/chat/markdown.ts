// Markdown -> safe HTML. Talks can come from other people, so raw HTML is
// shown as text, images become links (loading them would reveal who is
// watching), and the result is sanitized once more before use.
import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import katex from 'katex'
import { Marked } from 'marked'
import type { TokenizerAndRendererExtension, Tokens } from 'marked'

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

function link(href: string, html: string): string {
  return /^(https?:|mailto:)/i.test(href) ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${html}</a>` : html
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
    extensions: [blockMath, inlineMath],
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

/** `standalone` uses the browser's own math layout, which needs no KaTeX stylesheet or fonts. */
export function renderMarkdown(text: string, options: { standalone?: boolean } = {}): string {
  const html = (options.standalone ? standalone : screen).parse(text) as string
  return DOMPurify.sanitize(html, {
    ADD_TAGS: ['semantics', 'annotation'],
    ADD_ATTR: ['target', 'encoding'],
    FORBID_TAGS: ['style', 'form', 'img', 'video', 'audio', 'iframe', 'button', 'textarea', 'select'],
  })
}
