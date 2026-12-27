// Rooms between real browsers, with the app's own network code and a local relay.
//
//   TC_PRESENTER_OLD=<checkout> node --test scripts/test-rooms.mjs
//
// also connects to the network code of another version of this app.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'vite'
import { noBrowser, until } from './lib/cli.mjs'
import { startRelay } from './lib/relay.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const old = process.env.TC_PRESENTER_OLD
const out = path.join(root, 'node_modules/.tmp/rooms-test')
const HARNESS = `
import { MistNode } from '@tik-choco/mistlib-web'
import { openRoom } from '/src/features/chat/room.ts'
import { localNodeId, useRelays } from '/src/lib/mistNode.ts'
const rooms = {}
window.inbox = []
window.joined = []
window.failures = []
window.start = (relay) => { useRelays([relay]); return localNodeId() }
window.join = (room) => {
  rooms[room] = openRoom(room, {
    head: () => null,
    onJoined: () => window.joined.push(room),
    onMessage: (message) => window.inbox.push(message.text),
    onError: (error) => window.failures.push(String(error)),
  })
}
window.say = (room, text) => rooms[room].send({ type: 'test', text })
window.leave = (room) => rooms[room].close()
window.failJoins = (times) => {
  const join = MistNode.prototype.joinRoomAsync
  MistNode.prototype.joinRoomAsync = function (room) {
    return times-- > 0 ? Promise.reject(new Error('dummy failure')) : join.call(this, room)
  }
}
`

async function buildHarness(name, source) {
  await build({
    root: source, configFile: false, logLevel: 'error', base: `/${name}/`,
    plugins: [{
      name: 'harness',
      resolveId: (id) => (id === 'virtual:harness' ? '\0harness.js' : undefined),
      load: (id) => (id === '\0harness.js' ? HARNESS : undefined),
    }],
    build: { outDir: path.join(out, name), emptyOutDir: true, copyPublicDir: false, target: 'esnext', rolldownOptions: { input: 'virtual:harness', output: { entryFileNames: 'main.js' } } },
  })
}

const relay = await startRelay()
after(() => relay.close())
const TYPES = { '.js': 'text/javascript', '.wasm': 'application/wasm' }
const site = http.createServer((request, response) => {
  const file = path.join(out, path.normalize(new URL(request.url, 'http://x').pathname))
  if (fs.existsSync(file) && fs.statSync(file).isFile()) response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file))
  else response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><script type="module" src="main.js"></script>')
})
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve))
after(() => { site.close(); site.closeAllConnections() })

let browser
if (!noBrowser) {
  await buildHarness('current', root)
  if (old) await buildHarness('old', path.resolve(old))
  browser = await chromium.launch({ executablePath: process.env.TC_PRESENTER_BROWSER })
  after(() => browser.close())
}

const start = async (page) => {
  await page.waitForFunction(() => 'start' in window)
  page.nodeId = await page.evaluate((url) => window.start(url), relay.url)
}
async function open(context, version = 'current') {
  const page = await context.newPage()
  await page.goto(`http://localhost:${site.address().port}/${version}/`)
  await start(page)
  return page
}
async function newBrowser(t) {
  const context = await browser.newContext()
  t.after(() => context.close())
  return context
}
const joins = (page, room) => page.evaluate((name) => window.joined.filter((entry) => entry === name).length, room)
async function join(page, room) {
  const before = await joins(page, room)
  await page.evaluate((name) => window.join(name), room)
  await until(async () => await joins(page, room) > before, `joining ${room}`, 30_000)
}

let count = 0
/** Milliseconds until a message arrived; it is repeated, as peers may still be connecting. */
async function delivery(from, to, room, ms = 30_000) {
  const text = `message ${++count}`
  const begin = Date.now()
  await until(async () => {
    await from.evaluate(([name, value]) => window.say(name, value), [room, text])
    await new Promise((resolve) => setTimeout(resolve, 100))
    return to.evaluate((value) => window.inbox.includes(value), text)
  }, `"${text}" in ${room}`, ms)
  return Date.now() - begin
}
/** Every message, sent once each, arrives. */
async function steady(from, to, room, seconds) {
  const sent = []
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    sent.push(`steady ${++count}`)
    await from.evaluate(([name, value]) => window.say(name, value), [room, sent.at(-1)])
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  await until(async () => {
    const inbox = await to.evaluate(() => window.inbox)
    return sent.every((text) => inbox.includes(text))
  }, `all ${sent.length} messages in ${room}`, 5_000)
}

const options = { skip: noBrowser, timeout: 180_000 }

describe('rooms', { concurrency: true }, () => {
  test('a second tab in the same room does not cut off the first', options, async (t) => {
    const context = await newBrowser(t)
    const peer = await open(await newBrowser(t))
    const first = await open(context)
    await join(peer, 'same')
    await join(first, 'same')
    await delivery(first, peer, 'same')
    // As duplicating the tab does, this copies the sessionStorage of the first.
    const popup = context.waitForEvent('page')
    await first.evaluate(() => { window.open(location.href) })
    const second = await popup
    await start(second)
    assert.notEqual(second.nodeId, first.nodeId)
    await Promise.all([join(second, 'same'), steady(first, peer, 'same', 10)])
    for (const [from, to] of [[second, peer], [peer, first], [peer, second], [first, second]]) await delivery(from, to, 'same')
    await second.close()
    await steady(first, peer, 'same', 5)
  })

  test('a tab leaves, comes back and reloads', options, async (t) => {
    const page = await open(await newBrowser(t))
    const peer = await open(await newBrowser(t))
    for (const room of ['kept', 'left']) {
      await join(peer, room)
      await join(page, room)
      await delivery(page, peer, room)
    }
    await page.evaluate(() => window.leave('left'))
    await steady(page, peer, 'kept', 2)
    await join(page, 'left')
    await delivery(page, peer, 'left')
    await delivery(peer, page, 'left')
    // Without a pause in between.
    await page.evaluate(() => { window.leave('left'); window.join('left') })
    await until(async () => await joins(page, 'left') === 3, 'joining again')
    await delivery(page, peer, 'left')
    await delivery(peer, page, 'left')
    await page.reload()
    await start(page)
    await join(page, 'kept')
    await delivery(page, peer, 'kept')
    await delivery(peer, page, 'kept')
  })

  test('a failed join is reported and tried again', options, async (t) => {
    const page = await open(await newBrowser(t))
    const peer = await open(await newBrowser(t))
    await join(peer, 'retried')
    await page.evaluate(() => window.failJoins(2))
    await join(page, 'retried')
    assert.deepEqual(await page.evaluate(() => window.failures), Array(2).fill('Error: dummy failure'))
    await delivery(page, peer, 'retried')
    await delivery(peer, page, 'retried')
  })

  for (const [a, b] of [['current', 'old'], ['old', 'current']]) {
    test(`${a} and ${b} meet in several rooms`, { ...options, skip: options.skip || (!old && 'set TC_PRESENTER_OLD') }, async (t) => {
      const [first, second] = [await open(await newBrowser(t), a), await open(await newBrowser(t), b)]
      for (const room of [`${a}-1`, `${a}-2`]) {
        await join(first, room)
        await join(second, room)
        await delivery(first, second, room)
        await delivery(second, first, room)
      }
      await second.evaluate((room) => window.leave(room), `${a}-1`)
      await steady(first, second, `${a}-2`, 3)
      await join(second, `${a}-1`)
      await delivery(second, first, `${a}-1`)
      await second.reload()
      await start(second)
      await join(second, `${a}-2`)
      await delivery(first, second, `${a}-2`, 60_000)
      await delivery(second, first, `${a}-2`, 60_000)
    })
  }
})
