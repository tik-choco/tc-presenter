// The built-in sample deck in a real browser, as built for the web.
import assert from 'node:assert/strict'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build, preview } from 'vite'
import { noBrowser } from './lib/cli.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const outDir = path.join(root, 'node_modules/.tmp/sample-test')

let browser
let url
if (!noBrowser) {
  await build({ root, logLevel: 'error', build: { outDir, emptyOutDir: true } })
  const site = await preview({ root, logLevel: 'error', build: { outDir }, preview: { host: '127.0.0.1', port: 0, open: false } })
  after(() => site.close())
  url = `http://127.0.0.1:${site.httpServer.address().port}${site.config.base}`
  browser = await chromium.launch({ executablePath: process.env.TC_PRESENTER_BROWSER })
  after(() => browser.close())
}

describe('sample deck', { skip: noBrowser, timeout: 60_000 }, () => {
  test('the narration notice is opaque, and its link opens the settings', async (t) => {
    const context = await browser.newContext({ locale: 'en-US' })
    t.after(() => context.close())
    // Without a voice the player falls back to timed slides and says so.
    await context.addInitScript(() => { speechSynthesis.getVoices = () => [] })
    const page = await context.newPage()
    await page.goto(url)
    await page.getByRole('dialog').getByRole('button', { name: 'Play sample deck' }).click()
    const notice = page.locator('.present-notice')
    await notice.waitFor()
    // Any transparency lets a white slide wash out the light text.
    assert.deepEqual(await notice.evaluate((element) => {
      const { backgroundColor, borderTopColor } = getComputedStyle(element)
      return { backgroundColor, borderTopColor }
    }), { backgroundColor: 'rgb(43, 23, 33)', borderTopColor: 'rgb(224, 86, 143)' })

    await notice.getByRole('button', { name: 'TTS settings' }).click()
    await page.locator('.tab-bar__item.is-active', { hasText: 'Settings' }).waitFor({ timeout: 5_000 })
    assert.equal(await notice.count(), 0)
    assert.equal(await page.getByRole('dialog').count(), 0)
  })
})
