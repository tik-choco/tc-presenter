// Saving what an audience sees, as a file whose extension names the format.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { publicDeck } from '../src/features/chat/deck'
import { preparedItems, publicAssets, publishItem, showSlide, toPublic } from '../src/features/chat/model'
import type { PublicTalk, Talk } from '../src/features/chat/model'
import { talkHtml } from '../src/features/chat/talkHtml'
import type { Deck } from '../src/types'
import { withBrowser, withEngine } from './browser'
import { note, saveFile } from './command'
import type { Store } from './store'

type GetAsset = Store['getAsset']

/** `all` shows everything as if the presentation were over. */
export function audienceView(talk: Talk, all: boolean): PublicTalk {
  const rest = all ? preparedItems(talk) : []
  if (!rest.length) return toPublic(talk)
  return { ...toPublic(talk.meta.deck ? showSlide(talk, rest.at(-1)!.id) : rest.reduce((next, { id }) => publishItem(next, id), talk)), status: talk.phase.status }
}

function standaloneHtml(view: PublicTalk, getAsset: GetAsset): string {
  const uris = new Map(publicAssets(view).map(({ id, mime }) => {
    const bytes = getAsset(id)
    if (!bytes) throw new Error(`A file of this presentation is missing: ${id}`)
    return [id, `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`]
  }))
  return talkHtml(view, { src: (id) => uris.get(id) })
}

async function saveChat(view: PublicTalk, file: string, getAsset: GetAsset, force: unknown): Promise<string[]> {
  const extension = path.extname(file).toLowerCase()
  if (extension !== '.html' && extension !== '.pdf') throw new Error('The file of a chat must end in .json, .html or .pdf')
  const html = standaloneHtml(view, getAsset)
  saveFile(file, extension === '.html' ? html : await withBrowser(async (page) => {
    await page.setContent(html, { waitUntil: 'load' })
    return page.pdf({ format: 'A4', printBackground: true, scale: 0.7 })
  }), force)
  return [file]
}

// ---- Slides ------------------------------------------------------------------

/** A page that can render slides (cli/engine/slides.ts). */
export function withSlides<T>(getAsset: GetAsset, run: (page: Page) => Promise<T>): Promise<T> {
  return withEngine(getAsset, async (page) => {
    await page.exposeFunction('cliStatus', note)
    return run(page)
  })
}

export async function renderSlide(page: Page, deck: Deck, index: number, scale: number): Promise<string> {
  const png = await page.evaluate(async ({ deck, index, scale }) => (await window.engine.slides()).render(deck, index, scale), { deck, index, scale })
  if (!png) throw new Error(`Slide ${index + 1} could not be rendered`)
  return png
}

async function saveSlides(deck: Deck, file: string, getAsset: GetAsset, force: unknown): Promise<string[]> {
  const extension = path.extname(file).toLowerCase()
  const format = ({ '.pdf': 'pdf', '.pptx': 'pptx', '.mp4': 'video', '.webm': 'video' } as const)[extension]
  if (!format && extension !== '.png') throw new Error('The file of slides must end in .json, .pdf, .pptx, .png, .mp4 or .webm')
  return withSlides(getAsset, async (page) => {
    if (!format) {
      const digits = Math.max(2, String(deck.slides.length).length)
      const files = []
      for (const index of deck.slides.keys()) {
        const name = path.join(path.dirname(file), `${path.parse(file).name}-${String(index + 1).padStart(digits, '0')}.png`)
        saveFile(name, Buffer.from((await renderSlide(page, deck, index, 2)).split(',')[1], 'base64'), force)
        files.push(name)
      }
      return files
    }
    // The exporters go on with an empty page when a slide fails, and only log it.
    const failures: string[] = []
    page.on('console', (message) => { if (message.type() === 'error' && /failed to rasterize/.test(message.text())) failures.push(message.text()) })
    const waiting = page.waitForEvent('download', { timeout: 0 })
    waiting.catch(() => {})
    await page.evaluate(async ({ deck, format }) => (await window.engine.slides()).save(deck, format), { deck, format })
    const download = await waiting
    if (failures.length) throw new Error(failures.join('\n'))
    const made = path.extname(download.suggestedFilename())
    if (made !== extension) throw new Error(made === '.webm' ? 'This browser cannot write .mp4; use .webm, or install Chrome' : `This browser writes ${made}; use that extension`)
    saveFile(file, readFileSync(await download.path()), force)
    return [file]
  })
}

/** `deck` adds what the audience does not get, such as speaker notes. */
export function saveView(view: PublicTalk, file: string, getAsset: GetAsset, force: unknown, deck?: Deck): Promise<string[]> {
  if (!view.items.length) throw new Error('There is nothing to save')
  return view.deck ? saveSlides(deck ?? publicDeck(view), file, getAsset, force) : saveChat(view, file, getAsset, force)
}
