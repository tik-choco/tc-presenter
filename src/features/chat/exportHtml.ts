// Saves a talk as one self-contained HTML file that opens without this app.
import { getLocale, t } from '../../i18n'
import { sanitizeFilename } from '../../lib/export/filename'
import tokensCss from '../../styles/tokens.css?inline'
import { escapeHtml, renderMarkdown } from './markdown'
import { publicAssets, sizeStyle } from './model'
import type { PublicTalk } from './model'
import { getAsset } from './store'
import timelineCss from './timeline.css?inline'

function dataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

export async function exportHtml(talk: PublicTalk): Promise<void> {
  const uris = new Map<string, string>()
  for (const { id, mime } of publicAssets(talk)) {
    if (uris.has(id)) continue
    const blob = await getAsset(id)
    if (!blob) throw new Error(t('chat.fileMissing'))
    uris.set(id, await dataUri(new Blob([blob], { type: mime })))
  }
  const avatar = talk.image ? `<span class="ct-avatar"><img src="${uris.get(talk.image.id)}" alt=""></span>` : ''
  const items = talk.items.map(({ kind, text, asset, size }) => {
    const src = asset && uris.get(asset.id)
    const media = !src ? ''
      : kind === 'image' ? `<div class="ct-media"><img src="${src}" alt="${escapeHtml(text || t('chat.image'))}"></div>`
        : `<video class="ct-media" src="${src}" controls playsinline preload="metadata"></video>`
    return `<li class="ct-item">${avatar}<div class="ct-message">${talk.name ? `<div class="ct-byline"><strong>${escapeHtml(talk.name)}</strong></div>` : ''}`
      + `<div class="ct-bubble${size ? ` is-sized" style="${sizeStyle(size)}` : ''}">${media}${text ? `<div class="ct-markdown">${renderMarkdown(text, { standalone: true })}</div>` : ''}</div></div></li>`
  })
  const title = escapeHtml(talk.title)
  const html = `<!doctype html>
<html lang="${getLocale()}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>${tokensCss}${timelineCss}
*{box-sizing:border-box}body{margin:0;font-size:20px;padding:24px 16px;color:var(--text);background:var(--page)}a{color:var(--primary)}
body>h1{max-width:960px;margin:0 auto 24px;font-size:24px;overflow-wrap:anywhere}.ct-item{animation:none}</style></head>
<body><h1>${title}</h1><ol class="ct-list">${items.join('\n')}</ol></body></html>`

  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${sanitizeFilename(talk.title)}.html`
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
