// A talk as an HTML document that works without this app. Free of DOM and
// storage, so the CLI uses it too. The policy forbids everything but the
// document's own styles and media (and, in the CLI's preview, its one script).
import { getLocale, t } from '../../i18n'
import tokensCss from '../../styles/tokens.css?inline'
import { escapeHtml, standaloneMarkdown } from './markdown'
import { sizeStyle } from './model'
import type { PublicTalk } from './model'
import timelineCss from './timeline.css?inline'

interface HtmlOptions {
  /** Asset id -> where the document finds it. */
  src: (id: string) => string | undefined
  /** CSP source of the media. */
  media?: string
  /** Cleans the rendered Markdown where a DOM is available. */
  sanitize?: (html: string) => string
  /** Added to the policy and to the end of the body. */
  script?: { policy: string; html: string }
}

export function talkHtml(talk: PublicTalk, { src, media = 'data:', sanitize = (html) => html, script }: HtmlOptions): string {
  const avatar = talk.image ? `<span class="ct-avatar"><img src="${src(talk.image.id)}" alt=""></span>` : ''
  const items = talk.items.map(({ id, kind, text, asset, size }) => {
    const url = asset && src(asset.id)
    const content = !url ? ''
      : kind === 'image' ? `<div class="ct-media"><img src="${url}" alt="${escapeHtml(text || t('chat.image'))}"></div>`
        : `<video class="ct-media" src="${url}" controls playsinline preload="metadata"></video>`
    return `<li class="ct-item" id="m-${id}">${avatar}<div class="ct-message">${talk.name ? `<div class="ct-byline"><strong>${escapeHtml(talk.name)}</strong></div>` : ''}`
      + `<div class="ct-bubble${size ? ` is-sized" style="${sizeStyle(size)}` : ''}">${content}${text ? `<div class="ct-markdown">${sanitize(standaloneMarkdown(text))}</div>` : ''}</div></div></li>`
  })
  const title = escapeHtml(talk.title)
  return `<!doctype html>
<html lang="${getLocale()}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${media}; media-src ${media}; style-src 'unsafe-inline'${script ? `; ${script.policy}` : ''}">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>${tokensCss}${timelineCss}
*{box-sizing:border-box}body{margin:0;font-size:20px;padding:24px 16px;color:var(--text);background:var(--page)}a{color:var(--primary)}
body>h1{max-width:960px;margin:0 auto 24px;font-size:24px;overflow-wrap:anywhere}.ct-item{animation:none}
@media print{.ct-item{break-inside:avoid}}</style></head>
<body><h1>${title}</h1><ol class="ct-list">${items.join('\n')}</ol>${script?.html ?? ''}</body></html>`
}
