// An AI agent follows and steers a presentation while `present` runs, and other
// programs (a stream, subtitles) follow it through the server's generic interface.
import assert from 'node:assert/strict'
import http from 'node:http'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { noBrowser, setup, until } from './lib/cli.mjs'

const { start, library } = await setup('cli-agent-test', { engine: true })
// 1x1 pixel.
const DOT = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

async function serve(dir, args) {
  const process = start(dir, [...args, '--json'])
  await until(() => process.child.exitCode !== null || process.out.stdout.includes('\n'), 'the server')
  assert.equal(process.child.exitCode, null, process.out.stderr)
  return { ...process, url: JSON.parse(process.out.stdout.split('\n')[0]).url }
}

/** `tc-presenter mcp` as an MCP client runs it: one process, requests over standard input. */
async function agent(dir) {
  const { child, stop } = start(dir, ['mcp'])
  const waiting = new Map()
  createInterface({ input: child.stdout }).on('line', (text) => {
    const { id, result, error } = JSON.parse(text)
    waiting.get(id)?.(error ? { error } : result)
    waiting.delete(id)
  })
  let count = 0
  const request = (method, params) => new Promise((resolve) => {
    const id = count += 1
    waiting.set(id, resolve)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dummy-agent', version: '0' } })
  return {
    request,
    async call(name, args) {
      const result = await request('tools/call', { name, arguments: args })
      assert.equal(result.isError, undefined, `${name}: ${result.content?.[0]?.text}`)
      return result.structuredContent
    },
    async fails(name, args, reason) {
      const result = await request('tools/call', { name, arguments: args })
      assert.equal(result.isError, true, name)
      assert.match(result.content[0].text, reason)
    },
    close: () => { child.stdin.end(); return stop() },
  }
}

/** Every event of the feed, as it arrives. */
async function follow(url) {
  const events = []
  const controller = new AbortController()
  const response = await fetch(new URL('/feed', url), { signal: controller.signal })
  assert.equal(response.headers.get('content-type'), 'text/event-stream')
  void (async () => {
    let text = ''
    try {
      for await (const part of response.body) {
        text += Buffer.from(part).toString()
        for (let end = text.indexOf('\n\n'); end >= 0; end = text.indexOf('\n\n')) {
          const [, type, data] = /^event: (.*)\ndata: (.*)$/.exec(text.slice(0, end))
          events.push({ type, data: JSON.parse(data) })
          text = text.slice(end + 2)
        }
      }
    } catch { /* closed */ }
  })()
  return { events, close: () => controller.abort() }
}

const get = (url, path, options = {}) => new Promise((resolve, reject) => {
  const request = http.request(new URL(path, url), options, (response) => {
    // The feed does not end.
    if (response.headers['content-type'] === 'text/event-stream') { response.destroy(); resolve({ status: response.statusCode, headers: response.headers, body: '' }); return }
    let body = ''
    response.setEncoding('utf8').on('data', (part) => { body += part }).on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }))
  })
  request.on('error', reject).end()
})

test('an agent adds to a running presentation, shows it and knows when it has been said', { timeout: 120_000 }, async () => {
  const { run } = library('agent')
  const { talkId } = run(['create', 'Talk', '-'], 'First. SECRET.')
  const server = await serve('agent', ['present', talkId, '--pace', '50'])
  const feed = await follow(server.url)
  const bot = await agent('agent')
  try {
    const { tools } = await bot.request('tools/list', {})
    for (const name of ['status', 'next', 'back', 'wait', 'add', 'add_media']) assert.ok(tools.some((tool) => tool.name === name), name)

    // Only what was shown is offered on this machine; the agent may read everything.
    const before = await get(server.url, '/state')
    assert.equal(before.headers['content-type'], 'application/json')
    assert.doesNotMatch(before.body, /First|SECRET/)
    assert.deepEqual(JSON.parse(before.body).narration, { talkId, itemId: '', index: 0, lines: 0, text: '', speaking: false, done: true, updatedAt: JSON.parse(before.body).narration.updatedAt })
    const status = await bot.call('status', { talkId })
    assert.deepEqual([status.sent, status.last, status.next.markdown, status.narration.done], [0, null, 'First.', true])

    await bot.call('add', { talkId, markdown: 'Added by the agent.' })
    await bot.call('add_media', { talkId, data: DOT, mimeType: 'image/png', caption: 'A dot' })
    assert.equal((await bot.call('status', { talkId })).prepared, 4)

    const shown = await bot.call('next', { talkId })
    assert.equal(shown.last.markdown, 'First.')
    const said = await bot.call('wait', { talkId })
    assert.equal(said.timedOut, undefined)
    assert.deepEqual([said.narration.itemId, said.narration.done, said.narration.speaking], [shown.last.id, true, false])
    const line = feed.events.find(({ type }) => type === 'line')
    assert.deepEqual([line.data.itemId, line.data.text, line.data.sound], [shown.last.id, 'First.', null])
    const order = feed.events.filter(({ type, data }) => type !== 'state' && data.itemId === shown.last.id).map(({ type }) => type)
    assert.deepEqual(order, ['line', 'line-end', 'done'])

    for (const text of ['SECRET.', 'Added by the agent.']) {
      assert.equal((await bot.call('next', { talkId })).last.markdown, text)
      await bot.call('wait', { talkId })
    }
    const image = await bot.call('next', { talkId })
    assert.equal(image.last.kind, 'image')
    assert.equal((await bot.call('wait', { talkId })).narration.itemId, image.last.id)
    assert.ok(feed.events.some(({ type, data }) => type === 'line' && data.text === 'A dot'), 'the caption is said')
    const state = JSON.parse((await get(server.url, '/state')).body)
    assert.deepEqual([state.sent, state.prepared, state.last], [4, 0, { id: image.last.id, kind: 'image' }])
    await bot.fails('next', { talkId }, /Nothing is left/)

    // A step back says nothing again.
    const back = await bot.call('back', { talkId })
    assert.equal(back.last.markdown, 'Added by the agent.')
    assert.equal((await bot.call('wait', { talkId, timeoutMs: 5_000 })).timedOut, undefined)

    await bot.call('add', { talkId, markdown: 'A long line that takes its time. '.repeat(20).trim() })
    await bot.call('next', { talkId })
    await bot.call('next', { talkId })
    assert.equal((await bot.call('wait', { talkId, timeoutMs: 100 })).timedOut, true)
    // present sees the step within a moment.
    await until(async () => (await bot.call('status', { talkId })).narration.speaking, 'the long line is being said', 10_000)

    run(['end', talkId])
    await until(() => feed.events.some(({ type }) => type === 'ended'), 'the end')
    assert.equal((await server.stop()).status, 0)
    await bot.fails('wait', { talkId }, /Nothing reads this presentation aloud/)
    assert.equal((await bot.call('status', { talkId })).narration, null)
  } finally {
    feed.close()
    await bot.close()
    await server.stop()
  }
})

test('subtitles, state and feed are only for this machine', async () => {
  const { run } = library('interface')
  const { talkId } = run(['create', 'Talk', '-'], 'Hello.')
  const server = await serve('interface', ['present', talkId])
  try {
    const page = await get(server.url, '/subtitles')
    assert.equal(page.status, 200)
    assert.match(page.headers['content-type'], /text\/html/)
    assert.match(page.headers['content-security-policy'], /script-src 'self'/)
    assert.doesNotMatch(page.body, /<script>/, 'no inline script')
    for (const path of ['/state', '/feed', '/subtitles']) {
      assert.equal((await get(server.url, path, { headers: { Host: 'example.com' } })).status, 403, path)
      assert.equal((await get(server.url, path, { method: 'POST' })).status, 405, path)
      assert.equal((await get(server.url, path)).headers['access-control-allow-origin'], undefined, path)
    }
    assert.equal((await get(server.url, '/state/x')).status, 404)
  } finally {
    await server.stop()
  }
})

test('the subtitles page shows what is being said', { skip: noBrowser, timeout: 60_000 }, async () => {
  const { run } = library('subtitles')
  const { talkId } = run(['create', 'Talk', '-'], 'Spoken words here.')
  const server = await serve('subtitles', ['present', talkId, '--pace', '5'])
  const browser = await chromium.launch({ executablePath: process.env.TC_PRESENTER_BROWSER })
  try {
    const page = await browser.newPage()
    await page.goto(new URL('/subtitles', server.url).href)
    assert.equal(await page.locator('#line').textContent(), '')
    run(['next', talkId])
    await page.waitForFunction(() => document.getElementById('line').textContent === 'Spoken words here.', null, { timeout: 10_000 })
    await page.waitForFunction(() => document.getElementById('line').textContent === '', null, { timeout: 15_000 })
  } finally {
    await browser.close()
    await server.stop()
  }
})
