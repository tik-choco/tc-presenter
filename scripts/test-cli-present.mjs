import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { after, test } from 'node:test'
import { chromium } from 'playwright-core'
import { noBrowser, setup, until } from './lib/cli.mjs'

const { at, exec, start, library } = await setup('cli-present-test', { engine: true })
// 1x1 pixel.
fs.writeFileSync(at('dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))

async function serve(dir, args) {
  const process = start(dir, [...args, '--json'])
  await until(() => process.child.exitCode !== null || process.out.stdout.includes('\n'), 'the server')
  assert.equal(process.child.exitCode, null, process.out.stderr)
  return { ...process, url: JSON.parse(process.out.stdout.split('\n')[0]).url }
}

/** Half a second of a tone. */
function wav() {
  const rate = 8000
  const samples = Buffer.alloc(rate)
  for (let i = 0; i < rate / 2; i += 1) samples.writeInt16LE(Math.round(8000 * Math.sin(i / 3)), i * 2)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + samples.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(samples.length, 40)
  return Buffer.concat([head, samples])
}

/** Records every request; `answer` may send another response than an empty one. */
async function listen(answer = (request, response) => response.end('{}')) {
  const received = []
  const server = http.createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    if (request.method === 'POST') received.push([request.url, JSON.parse(body)])
    answer(request, response)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  after(() => { server.close(); server.closeAllConnections() })
  return { received, url: `http://127.0.0.1:${server.address().port}` }
}

/** What the served page gets first, and after every change. */
async function state(url) {
  const response = await fetch(new URL('/events', url))
  const reader = response.body.getReader()
  let text = ''
  while (!text.includes('\n\n')) text += Buffer.from((await reader.read()).value).toString()
  await reader.cancel()
  return JSON.parse(text.slice(6))
}

for (const format of ['chat', 'slides']) {
  const [script, options] = format === 'chat' ? ['First. SECRET.', []] : ['## First\n\n<!-- note -->\n\n## SECRET', ['--slides']]

  test(`a ${format} is stepped through from the command line`, () => {
    const { run, fails } = library(`steps-${format}`)
    const { talkId } = run(['create', 'Talk', '-', ...options], script)
    fails(['back', talkId], /Nothing has been shown/)
    assert.match(run(['next', talkId]).last.markdown, /First/)
    assert.match(run(['next', talkId]).last.markdown, /SECRET/)
    fails(['next', talkId], /Nothing is left/)
    const { last, next } = run(['back', talkId])
    assert.match(last.markdown, /First/)
    assert.match(next.markdown, /SECRET/)
    run(['end', talkId])
    fails(['next', talkId], /ended/)
    assert.deepEqual([run(['resume', talkId]).status, run(['next', talkId]).prepared], ['live', 0])
    const { status, sent, prepared } = run(['restart', talkId])
    assert.deepEqual([status, sent, prepared], ['draft', 0, 2])
  })

  test(`the page of a ${format} gets only what was shown, and only on this machine`, async () => {
    const { run } = library(`serve-${format}`)
    const { talkId } = run(['create', 'Talk', '-', ...options], script)
    run(['add-media', talkId, at('dot.png')])
    const server = await serve(`serve-${format}`, ['present', talkId])
    const preview = await serve(`serve-${format}`, ['preview', talkId])
    const seen = async ({ url }) => JSON.stringify(await state(url))
    assert.doesNotMatch(await seen(server), /First|SECRET|note/)
    run(['next', talkId])
    assert.match(await seen(server), /First/)
    assert.doesNotMatch(await seen(server), /SECRET|"note"/)
    assert.match(await seen(preview), /SECRET/)

    const file = `/files/${encodeURIComponent(/f:[0-9a-f]{64}/.exec(await seen(preview))[0])}`
    assert.equal((await fetch(new URL(file, server.url))).status, 404, 'a file that was not shown yet')
    const image = await fetch(new URL(file, preview.url))
    assert.deepEqual([image.headers.get('content-type'), Buffer.from(await image.arrayBuffer())], ['image/png', fs.readFileSync(at('dot.png'))])
    assert.equal((await fetch(preview.url, { method: 'POST' })).status, 405)
    for (const path of ['/assets/..%2findex.html', '/assets/../../main.js', '/sound/1', '/x']) assert.equal((await fetch(new URL(path, preview.url))).status, 404, path)
    const status = await new Promise((resolve) => http.get(preview.url, { headers: { Host: 'example.com' } }, (response) => { response.resume(); resolve(response.statusCode) }))
    assert.equal(status, 403)
    for (const process of [server, preview]) assert.equal((await process.stop()).status, 0)
  })

  test(`an open page follows a ${format}`, { skip: noBrowser, timeout: 60_000 }, async () => {
    const { run } = library(`follow-${format}`)
    const { talkId } = run(['create', 'Talk', '-', ...options], script)
    const server = await serve(`follow-${format}`, ['present', talkId])
    const browser = await chromium.launch({ executablePath: process.env.TC_PRESENTER_BROWSER })
    try {
      const page = await browser.newPage()
      await page.goto(server.url)
      const shown = (text) => page.waitForFunction((expected) => [...document.querySelectorAll('.ct-item, .slide-canvas')].map((item) => item.textContent.match(/First|SECRET/)?.[0]).join() === expected, text, { timeout: 10_000 })
      await shown('')
      for (const [command, text] of [['next', 'First'], ['next', format === 'chat' ? 'First,SECRET' : 'SECRET'], ['back', 'First']]) {
        run([command, talkId])
        await shown(text)
      }
    } finally {
      await browser.close()
      await server.stop()
    }
  })

  test(`a ${format} presents itself, with a voice and subtitles`, { skip: noBrowser, timeout: 60_000 }, async () => {
    const ai = await listen((request, response) => response.writeHead(200, { 'Content-Type': 'audio/wav' }).end(wav()))
    const streaming = await listen()
    const { run } = library(`auto-${format}`)
    const { talkId } = run(['create', 'Talk', '-', ...options], format === 'chat' ? '**One.**\n\nTwo.' : '# Cover\n\n<!-- One. Two. -->\n\n## No notes')
    const server = await serve(`auto-${format}`, ['present', talkId, '--auto', '--speak', '--voice', 'dummy', '--ai-url', `${ai.url}/v1`, '--subtitles', '--streaming-url', streaming.url])
    const browser = await chromium.launch({ executablePath: process.env.TC_PRESENTER_BROWSER, args: ['--autoplay-policy=no-user-gesture-required'] })
    try {
      const page = await browser.newPage()
      const played = []
      await page.exposeFunction('played', (seconds) => played.push(seconds))
      await page.addInitScript(() => {
        const { play } = HTMLMediaElement.prototype
        HTMLMediaElement.prototype.play = function () { this.onended = () => window.played(this.currentTime); return play.call(this) }
      })
      assert.equal(run(['get', talkId]).status, 'draft', 'nothing begins before the page is there')
      // As TC Streaming embeds a page.
      await page.setContent(`<iframe src="${server.url}" sandbox="allow-scripts allow-same-origin allow-forms" allow="autoplay; encrypted-media" style="width:800px;height:450px"></iframe>`)
      const { status, stdout, stderr } = await server.done
      assert.equal(status, 0, stderr)
      assert.deepEqual(stdout.trim().split('\n').slice(1).map((text) => Object.keys(JSON.parse(text))[0]), ['shown', 'shown', 'status'])
      assert.deepEqual(played, [0.5, 0.5], 'both sounds are heard to the end')
      assert.match(await page.frames()[1].locator('body').innerText(), format === 'chat' ? /Two/ : /No notes/, 'the last picture stays')
    } finally {
      await browser.close()
    }
    assert.deepEqual(ai.received.map(([path, { input, voice }]) => [path, input, voice]), [['/v1/audio/speech', 'One.', 'dummy'], ['/v1/audio/speech', 'Two.', 'dummy']])
    assert.deepEqual(streaming.received.map(([path, { text }]) => [path, text]), [['/subtitle', 'One.'], ['/subtitle', 'Two.']])
    assert.equal(run(['get', talkId]).status, 'ended')
  })
}

test('a chat is saved as a web page and as PDF', { skip: noBrowser, timeout: 120_000 }, () => {
  const { run, fails } = library('save')
  const { talkId } = run(['create', 'Talk', '-'], 'First. SECRET.')
  run(['next', talkId])
  run(['export', talkId, at('sent.html'), '--sent'])
  assert.match(fs.readFileSync(at('sent.html'), 'utf8'), /First\./)
  assert.doesNotMatch(fs.readFileSync(at('sent.html'), 'utf8'), /SECRET/)
  fails(['export', talkId, at('sent.html')], /--force/)
  run(['export', talkId, at('all.html')])
  assert.match(fs.readFileSync(at('all.html'), 'utf8'), /SECRET/)
  assert.equal(run(['get', talkId]).sent, 1, 'saving does not send anything')
  run(['export', talkId, at('talk.pdf')])
  assert.equal(fs.readFileSync(at('talk.pdf')).subarray(0, 4).toString(), '%PDF')
})

test('the avatar of TC Streaming speaks what is sent from now on', async () => {
  const ai = await listen((request, response) => response.writeHead(200, { 'Content-Type': 'audio/wav' }).end(wav()))
  const streaming = await listen((request, response) => response.writeHead(200, { 'X-Avatar-Connected': 'true' }).end())
  const { run, fails } = library('streaming')
  const { talkId } = run(['create', 'Talk', '-'], 'Before.\n\n**After.**')
  run(['next', talkId])
  const server = await serve('streaming', ['present', talkId, '--speak', '--ai-url', ai.url, '--avatar', '--streaming-url', streaming.url])
  run(['next', talkId])
  await until(() => streaming.received.length, 'the message', 10_000)
  const [[path, { text, audioBase64 }]] = streaming.received
  assert.deepEqual([path, text, audioBase64], ['/avatar', 'After.', wav().toString('base64')])
  assert.equal((await server.stop()).status, 0)

  run(['restart', talkId])
  fails(['present', talkId, '--subtitles', '--streaming-url', 'http://127.0.0.1:1'], /does not answer/)
  fails(['present', talkId, '--speak', '--ai-url', 'http://127.0.0.1:1'], /could not be read aloud/)
  fails(['present', talkId, '--now'], /--auto/)
})

test('the voice is found through mistl, and asked again when it fails for a moment', { skip: process.platform === 'win32' && 'a shell script stands for mistl', timeout: 60_000 }, async () => {
  const asked = []
  let failures = 1
  const ai = await listen((request, response) => {
    asked.push(request.url)
    if (failures-- > 0) response.writeHead(503, { 'Content-Type': 'application/json' }).end('{"error":{"message":"busy"}}')
    else response.writeHead(200, { 'Content-Type': 'audio/wav' }).end(wav())
  })
  const streaming = await listen((request, response) => response.writeHead(200, { 'X-Avatar-Connected': 'true' }).end())
  // What "mistl ai status" prints, where only the serving address matters.
  const mistl = at('mistl')
  fs.writeFileSync(mistl, `#!/bin/sh\necho '{"serving": "0.0.0.0:${new URL(ai.url).port}"}'\n`, { mode: 0o755 })
  const env = { TC_PRESENTER_MISTL: mistl }
  const { run, fails } = library('voice', env)
  const { talkId } = run(['create', 'Talk', '-'], 'Before.\n\nAfter.')
  run(['next', talkId])
  const server = start('voice', ['present', talkId, '--speak', '--ai-room', 'demo room', '--avatar', '--streaming-url', streaming.url, '--json'], env)
  await until(() => server.child.exitCode !== null || server.out.stdout.includes('\n'), 'the server')
  run(['next', talkId])
  await until(() => streaming.received.length, 'the line', 20_000)
  assert.deepEqual(asked, ['/v1/rooms/demo%20room/audio/speech', '/v1/rooms/demo%20room/audio/speech'])
  assert.equal(streaming.received[0][1].audioBase64, wav().toString('base64'))
  assert.equal((await server.stop()).status, 0)

  // What does not pass by itself is not asked again.
  failures = 0
  asked.length = 0
  const refusing = await listen((request, response) => { asked.push(request.url); response.writeHead(400, { 'Content-Type': 'application/json' }).end('{"error":{"message":"no such voice"}}') })
  run(['restart', talkId])
  // Not run with `fails`, which would block the server in this process.
  const refused = await start('voice', ['present', talkId, '--speak', '--ai-url', refusing.url]).done
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /could not be read aloud: no such voice/)
  assert.equal(asked.length, 1)
  // As TC Streaming does, a failure that may pass is asked again only once.
  asked.length = 0
  const busy = await listen((request, response) => { asked.push(request.url); response.writeHead(502, { 'Content-Type': 'application/json' }).end('{"error":{"message":"bad gateway"}}') })
  const gaveUp = await start('voice', ['present', talkId, '--speak', '--ai-url', busy.url]).done
  assert.equal(gaveUp.status, 1)
  assert.match(gaveUp.stderr, /could not be read aloud: bad gateway/)
  assert.equal(asked.length, 2)
  fails(['present', talkId, '--speak', '--ai-url', refusing.url, '--ai-room', 'demo'], /either --ai-url or --ai-room/)
  fails(['present', talkId, '--ai-room', 'demo'], /--speak/)
})

test('the next line waits until the avatar of TC Streaming has said this one', { timeout: 60_000 }, async () => {
  const asked = []
  let said = null
  let polls = 0
  const streaming = await listen((request, response) => {
    asked.push(`${request.method} ${request.url}`)
    if (request.method === 'GET' && request.url === '/avatar/state') {
      // Still speaking the line for a while after the presenter's own time for it.
      const speaking = said !== null && (polls += 1) < 8
      response.end(JSON.stringify({ connected: true, speaking, ...(said ? { lineId: said } : {}) }))
    } else {
      response.writeHead(request.method === 'POST' ? 204 : 200, { 'X-Avatar-Connected': 'true' }).end()
    }
  })
  const { run } = library('stage-link')
  const { talkId } = run(['create', 'Talk', '-'], 'Before.\n\n**After.**')
  run(['next', talkId])
  const server = await serve('stage-link', ['present', talkId, '--pace', '100', '--subtitles', '--avatar', '--streaming-url', streaming.url])
  const feed = await fetch(new URL('/feed', server.url))
  const reader = feed.body.getReader()
  let events = ''
  run(['next', talkId])
  await until(() => streaming.received.some(([path]) => path === '/avatar'), 'the line', 10_000)
  const [[, subtitle], [, say]] = streaming.received
  said = say.lineId
  assert.match(say.lineId, /^[A-Za-z0-9_-]{1,64}$/)
  assert.equal(subtitle.id, say.lineId, 'the subtitle and the avatar share the line ID')
  assert.equal(say.audioBase64, undefined)
  while (!events.includes('event: line-end')) events += Buffer.from((await reader.read()).value).toString()
  await reader.cancel()
  assert.ok(polls >= 8, `line-end came after the avatar had said the line (${polls} looks)`)
  const line = JSON.parse(/event: line\ndata: (.*)/.exec(events)[1])
  assert.equal(line.lineId, say.lineId, 'the feed names the line as TC Streaming knows it')
  await server.stop()
  assert.ok(!asked.includes('GET /state'), 'nothing but Stage Link v1 is asked of TC Streaming')
})

test('a mark at the start of a line sets the expression of the avatar and is not said', { timeout: 60_000 }, async () => {
  const streaming = await listen((request, response) => {
    if (request.method === 'GET' && request.url === '/avatar/state') response.end(JSON.stringify({ connected: true, speaking: false }))
    else response.writeHead(request.method === 'POST' ? 204 : 200, { 'X-Avatar-Connected': 'true' }).end()
  })
  const { run } = library('emotion')
  const { talkId } = run(['create', 'Talk', '-'], 'Before.\n\n😲 Really?\n\nPlain.')
  run(['next', talkId])
  const server = await serve('emotion', ['present', talkId, '--pace', '100', '--subtitles', '--avatar', '--streaming-url', streaming.url])
  run(['next', talkId])
  run(['next', talkId])
  const says = () => streaming.received.filter(([path, { type }]) => path === '/avatar' && type === 'say')
  await until(() => says().length >= 2, 'the lines', 20_000)
  const said = says().map(([, { text, emotion }]) => [text, emotion])
  assert.deepEqual(said, [['Really?', 'surprised'], ['Plain.', undefined]])
  const subtitles = streaming.received.filter(([path]) => path === '/subtitle').map(([, { text }]) => text)
  assert.deepEqual(subtitles, ['Really?', 'Plain.'])
  await server.stop()
})

test('a step back stops the avatar at once, and what is said after it is not stopped', { timeout: 60_000 }, async () => {
  // The second line of the second slide takes long to read aloud.
  const ai = await listen(async (request, response) => {
    if (/second/.test(received.at(-1)?.[1].input)) await new Promise((resolve) => setTimeout(resolve, 4_000))
    response.writeHead(200, { 'Content-Type': 'audio/wav' }).end(wav())
  })
  const { received } = ai
  // An avatar that takes its time with every line.
  const streaming = await listen((request, response) => {
    if (request.method === 'GET' && request.url === '/avatar/state') response.end(JSON.stringify({ connected: true, speaking: true }))
    else response.writeHead(request.method === 'POST' ? 204 : 200, { 'X-Avatar-Connected': 'true' }).end()
  })
  const { run } = library('stop')
  const { talkId } = run(['create', 'Talk', '-', '--slides'], '## One\n\n<!-- One. -->\n\n## Two\n\n<!-- Two first. Two second. -->')
  const server = await serve('stop', ['present', talkId, '--speak', '--ai-url', ai.url, '--avatar', '--streaming-url', streaming.url])
  const said = () => streaming.received.filter(([path]) => path === '/avatar').map(([, { type, text }]) => text ?? type)
  run(['next', talkId])
  await until(() => said().includes('One.'), 'the first slide', 10_000)
  run(['next', talkId])
  await until(() => said().includes('Two first.'), 'the second slide', 10_000)
  run(['back', talkId])
  await until(() => said().filter((text) => text === 'stop').length === 2, 'the stop', 2_000)
  run(['next', talkId])
  await until(() => said().filter((text) => text === 'Two first.').length === 2, 'the second slide again', 10_000)
  // Until the slow line of the step back would have come.
  await new Promise((resolve) => setTimeout(resolve, 5_000))
  assert.deepEqual(said(), ['One.', 'stop', 'Two first.', 'stop', 'Two first.'])
  await server.stop()
})

test('a step forward in the middle of a line stops it before the next one is said', { timeout: 60_000 }, async () => {
  const streaming = await listen((request, response) => {
    if (request.method === 'GET' && request.url === '/avatar/state') response.end(JSON.stringify({ connected: true, speaking: true }))
    else response.writeHead(request.method === 'POST' ? 204 : 200, { 'X-Avatar-Connected': 'true' }).end()
  })
  const { run } = library('forward')
  const { talkId } = run(['create', 'Talk', '-', '--slides'], '## One\n\n<!-- One. -->\n\n## Two\n\n<!-- Two. -->')
  const server = await serve('forward', ['present', talkId, '--avatar', '--streaming-url', streaming.url])
  const said = () => streaming.received.filter(([path]) => path === '/avatar').map(([, { type, text }]) => text ?? type)
  run(['next', talkId])
  await until(() => said().includes('One.'), 'the first slide', 10_000)
  run(['next', talkId])
  await until(() => said().includes('Two.'), 'the second slide', 10_000)
  assert.deepEqual(said(), ['One.', 'stop', 'Two.'])
  await server.stop()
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
  // Without --access, the client may add but not edit or delete (write).
  const listed = answers.get(2).result.tools.map(({ name }) => name)
  assert.ok(listed.includes('create') && !listed.includes('edit') && !listed.includes('delete'), listed.join())
  assert.equal(answers.get(3).result.isError, undefined, stdout)
  assert.match(answers.get(4).result.content[0].text, /First\./)
  assert.equal(answers.get(5).result.isError, true)
  assert.equal(answers.get(6).error.code, -32601)
  assert.deepEqual(run(['list']).talks.map(({ title }) => title).sort(), ['By agent', 'Talk'])
})

test('an MCP client gets only the tools its access allows', () => {
  const { run } = library('mcp-access')
  const { talkId } = run(['create', 'Talk', '-'], 'First.')
  const serve = (access, calls) => {
    const messages = [{ id: 0, method: 'tools/list' }, ...calls.map(([name, args], index) => ({ id: index + 1, method: 'tools/call', params: { name, arguments: args } }))]
    const { status, stdout, stderr } = exec('mcp-access', ['mcp', '--access', access], messages.map((message) => JSON.stringify({ jsonrpc: '2.0', ...message })).join('\n'))
    assert.equal(status, 0, stderr)
    return new Map(stdout.trim().split('\n').map((text) => JSON.parse(text)).map((answer) => [answer.id, answer.result]))
  }
  const names = (answers) => answers.get(0).tools.map(({ name }) => name).sort()

  const read = serve('read', [['get', { talkId }], ['add', { talkId, markdown: 'Second.' }]])
  assert.deepEqual(names(read), ['get', 'list', 'status', 'wait'])
  assert.equal(read.get(1).isError, undefined)
  assert.equal(read.get(2).isError, true)
  assert.match(read.get(2).content[0].text, /--access write/)

  const write = serve('write', [['add', { talkId, markdown: 'Second.' }], ['delete', { talkId, itemIds: [run(['get', talkId]).items[0].id] }]])
  assert.ok(names(write).includes('add') && !names(write).includes('edit') && !names(write).includes('delete'))
  assert.equal(write.get(1).isError, undefined)
  assert.match(write.get(2).content[0].text, /--access all/)
  assert.equal(run(['get', talkId]).items.length, 2)

  assert.ok(names(serve('all', [])).includes('delete'))
  const { status, stderr } = exec('mcp-access', ['mcp', '--access', 'admin'], '')
  assert.notEqual(status, 0)
  assert.match(stderr, /--access must be read, write or all/)
})
