import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { after, test } from 'node:test'
import { chromium } from 'playwright-core'
import { noBrowser, setup, until } from './lib/cli.mjs'

const { at, exec, start, library } = await setup('cli-present-test', { engine: true })
fs.writeFileSync(at('dummy.mp4'), '0123456789')

async function serve(dir, args) {
  const process = start(dir, [...args, '--json'])
  await until(() => process.child.exitCode !== null || process.out.stdout.includes('\n'), 'the server')
  assert.equal(process.child.exitCode, null, process.out.stderr)
  return { ...process, url: JSON.parse(process.out.stdout).url }
}

test('messages are sent, taken back and saved as HTML', () => {
  const { run, fails } = library('steps')
  const { talkId } = run(['create', 'Talk', '-'], 'First. SECRET.')
  run(['next', talkId])
  run(['html', talkId, at('sent.html')])
  assert.match(fs.readFileSync(at('sent.html'), 'utf8'), /First\./)
  assert.doesNotMatch(fs.readFileSync(at('sent.html'), 'utf8'), /SECRET/)
  fails(['html', talkId, at('sent.html')], /--force/)
  run(['html', talkId, at('all.html'), '--all'])
  assert.match(fs.readFileSync(at('all.html'), 'utf8'), /SECRET/)
  run(['back', talkId])
  fails(['back', talkId], /./)
  run(['next', talkId])
  run(['end', talkId])
  fails(['next', talkId], /ended/)
  run(['resume', talkId])
  run(['next', talkId])
  fails(['next', talkId], /./)
})

test('a chat-style talk is saved as PDF', { skip: noBrowser, timeout: 120_000 }, () => {
  const { run } = library('steps-pdf')
  const { talkId } = run(['create', 'Talk', '-'], 'First.')
  run(['pdf', talkId, at('talk.pdf'), '--all'])
  assert.equal(fs.readFileSync(at('talk.pdf')).subarray(0, 4).toString(), '%PDF')
})

test('the audience page shows sent messages only, to this machine', async () => {
  const { run } = library('serve')
  const { talkId } = run(['create', 'Talk', '-'], 'First. SECRET.')
  run(['add-media', talkId, at('dummy.mp4')])
  const server = await serve('serve', ['present', talkId])
  const preview = await serve('serve', ['preview', talkId])
  const page = async ({ url }) => (await fetch(url)).text()
  assert.doesNotMatch(await page(server), /First|SECRET/)
  run(['next', talkId])
  assert.match(await page(server), /First/)
  assert.doesNotMatch(await page(server), /SECRET/)
  assert.match(await page(preview), /SECRET/)

  const file = /\/files\/[^"]+/.exec(await page(preview))[0]
  assert.equal((await fetch(new URL(file, server.url))).status, 404, 'a file that was not sent yet')
  const part = await fetch(new URL(file, preview.url), { headers: { Range: 'bytes=2-4' } })
  assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, 'bytes 2-4/10', '234'])
  assert.equal((await fetch(preview.url, { method: 'POST' })).status, 405)
  const status = await new Promise((resolve) => http.get(preview.url, { headers: { Host: 'example.com' } }, (response) => { response.resume(); resolve(response.statusCode) }))
  assert.equal(status, 403)
  for (const process of [server, preview]) assert.equal((await process.stop()).status, 0)
})

test('an open audience page follows the talk', { skip: noBrowser, timeout: 60_000 }, async () => {
  const { run } = library('follow')
  const { talkId } = run(['create', 'Talk', '-'], 'First. Second.')
  const server = await serve('follow', ['present', talkId])
  const browser = await chromium.launch({ executablePath: process.env.TC_PRESENTER_BROWSER })
  try {
    const page = await browser.newPage()
    await page.goto(server.url)
    const shown = (texts) => page.waitForFunction((expected) => [...document.querySelectorAll('.ct-item')].map((item) => item.textContent.trim().match(/First|Second/)?.[0]).join() === expected, texts, { timeout: 10_000 })
    await shown('')
    for (const [command, texts] of [['next', 'First'], ['next', 'First,Second'], ['back', 'First']]) {
      run([command, talkId])
      await shown(texts)
    }
  } finally {
    await browser.close()
    await server.stop()
  }
})

test('sent messages reach TC Streaming', async () => {
  const received = []
  const streaming = http.createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    if (request.method === 'POST') received.push([request.url, JSON.parse(body)])
    response.end('{}')
  })
  await new Promise((resolve) => streaming.listen(0, '127.0.0.1', resolve))
  after(() => { streaming.close(); streaming.closeAllConnections() })
  const { run, fails } = library('streaming')
  const { talkId } = run(['create', 'Talk', '-'], 'Before.\n\n**After.**')
  run(['next', talkId])
  const url = `http://127.0.0.1:${streaming.address().port}`
  const server = await serve('streaming', ['present', talkId, '--subtitles', '--avatar', '--streaming-url', url])
  run(['next', talkId])
  await until(() => received.length === 2, 'the message', 10_000)
  assert.deepEqual(received.map(([path, { text }]) => [path, text]), [['/subtitle', 'After.'], ['/avatar', 'After.']])
  assert.equal((await server.stop()).status, 0)
  fails(['present', talkId, '--subtitles', '--streaming-url', 'http://127.0.0.1:1'], /does not answer/)
})

test('an MCP client reads and edits the presentations', () => {
  const { run } = library('mcp')
  const { talkId } = run(['create', 'Talk', '-'], 'First.')
  const messages = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dummy', version: '0' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'create', arguments: { title: 'By agent', markdown: 'Hello.' } } },
    { id: 4, method: 'tools/call', params: { name: 'get', arguments: { talkId } } },
    { id: 5, method: 'tools/call', params: { name: 'create', arguments: {} } },
    { id: 6, method: 'unknown' },
  ]
  const { status, stdout, stderr } = exec('mcp', ['mcp'], messages.map((message) => JSON.stringify({ jsonrpc: '2.0', ...message })).join('\n'))
  assert.equal(status, 0, stderr)
  const answers = new Map(stdout.trim().split('\n').map((text) => JSON.parse(text)).map((answer) => [answer.id, answer]))
  assert.equal(answers.size, 6)
  assert.equal(answers.get(1).result.protocolVersion, '2025-06-18')
  assert.ok(answers.get(2).result.tools.every(({ name, inputSchema }) => name && inputSchema.type === 'object'))
  assert.equal(answers.get(3).result.isError, undefined, stdout)
  assert.match(answers.get(4).result.content[0].text, /First\./)
  assert.equal(answers.get(5).result.isError, true)
  assert.equal(answers.get(6).error.code, -32601)
  assert.deepEqual(run(['list']).talks.map(({ title }) => title).sort(), ['By agent', 'Talk'])
})
