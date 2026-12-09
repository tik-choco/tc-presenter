// Saves a talk as one self-contained HTML file that opens without this app.
import { t } from '../../i18n'
import { sanitizeFilename } from '../../lib/export/filename'
import { sanitize } from './markdown'
import { publicAssets } from './model'
import type { PublicTalk } from './model'
import { getAsset } from './store'
import { talkHtml } from './talkHtml'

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
  const html = talkHtml(talk, { src: (id) => uris.get(id), sanitize })

  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${sanitizeFilename(talk.title)}.html`
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
