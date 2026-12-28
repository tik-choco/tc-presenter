// End to end between the real applications: the built web app and the CLI,
// with MISTL as the vault and TC Streaming as the recorder. Everything runs on
// this machine, with data of its own in a temporary directory.
//
//   npm run build && npm run test:e2e
//
// TC_STREAMING_CLI is the path of TC Streaming's cli/main.mjs (default: the
// repository next to this one), and MISTL_BIN that of a mistl binary. Tests of
// an application that is not there are skipped.
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import { cliEnv, until } from './lib/cli.mjs'
import { startRelay } from './lib/relay.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-presenter-e2e-'))
const at = (file) => path.join(temp, file)
const cleanup = []
after(async () => {
  for (const undo of cleanup.reverse()) await undo()
  fs.rmSync(temp, { recursive: true, maxRetries: 5 })
})

// ---- The applications --------------------------------------------------------------

const relay = await startRelay()
cleanup.push(() => relay.close())
const env = { ...process.env, ...cliEnv, TC_PRESENTER_RELAYS: relay.url }

const command = (dir, args) => ['--disable-warning=ExperimentalWarning', path.join(root, 'dist-cli/main.js'), ...args, '--json', '--dir', at(dir)]
/** Never blocks this process: the relay is in it. */
async function cli(dir, args, input = '') {
  const running = promisify(execFile)(process.execPath, command(dir, args), { env, timeout: 120_000 })
  running.child.stdin.end(input)
  return JSON.parse((await running).stdout)
}
/** A command that goes on. `lines` are the JSON objects it has printed. */
function start(dir, args) {
  const child = spawn(process.execPath, command(dir, args), { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (data) => { stdout += data })
  child.stderr.on('data', (data) => { stderr += data })
  const done = new Promise((resolve) => child.on('close', (status) => resolve({ status, stderr })))
  cleanup.push(() => child.kill('SIGKILL'))
  return {
    done, stop: () => { child.kill('SIGINT'); return done }, log: () => stderr,
    line: (key) => until(() => {
      if (child.exitCode !== null) throw new Error(stderr)
      return stdout.split('\n').slice(0, -1).map((text) => JSON.parse(text)).find((entry) => key in entry)?.[key]
    }, key),
  }
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' }
const site = http.createServer((request, response) => {
  const file = path.join(root, 'dist', path.normalize(new URL(request.url, 'http://x').pathname))
  const found = fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(root, 'dist/index.html')
  response.writeHead(200, { 'Content-Type': TYPES[path.extname(found)] ?? 'application/octet-stream' }).end(fs.readFileSync(found))
})
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve))
cleanup.push(() => { site.close(); site.closeAllConnections() })
const app = `http://localhost:${site.address().port}/`

const browser = await chromium.launch({ executablePath: process.env.TC_PRESENTER_BROWSER })
cleanup.push(() => browser.close())

/** The app in a browser profile of its own. It meets others only at the local relay. */
async function openApp(url, storage = {}) {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 800 } })
  // Otherwise it would ask for the list of public relays.
  await context.route((target) => target.hostname !== 'localhost', (route) => (route.request().url().endsWith('/relays.json')
    ? route.fulfill({ json: [relay.url], headers: { 'Access-Control-Allow-Origin': '*' } }) : route.abort()))
  await context.addInitScript((entries) => {
    if (localStorage.getItem('e2e')) return
    for (const [key, value] of Object.entries({ e2e: '1', 'tc-presenter:onboarding-done': '1', ...entries })) localStorage.setItem(key, value)
  }, storage)
  const page = await context.newPage()
  page.on('pageerror', (error) => console.error('page error:', error.message))
  await page.goto(url)
  return page
}

const tab = (page, name) => page.locator('.tab-bar__item', { hasText: name }).click()
async function openDeck(page, title) {
  await tab(page, 'Editor')
  await page.getByText(title).waitFor({ timeout: 90_000 })
  await page.locator('.edt-deck-item', { hasText: title }).getByRole('button', { name: 'Open' }).click()
  await page.locator('.slide-canvas').first().waitFor()
}

// 1x1 pixel.
fs.writeFileSync(at('dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
const SLIDES = '# Cover\n\n<!-- First words. -->\n\n## Picture\n\n<!-- SECRET notes. -->\n\n## Ending\n\n<!-- Last words. -->'

// ---- P2P -------------------------------------------------------------------------

for (const format of ['chat', 'slides']) {
  test(`${format}: the CLI shares, and the app follows`, { timeout: 120_000 }, async () => {
    const dir = `share-${format}`
    const { talkId } = await cli(dir, ['create', 'From the CLI', '-', ...(format === 'slides' ? ['--slides'] : [])], format === 'slides' ? SLIDES : 'Cover. Picture. Ending.')
    await cli(dir, ['add-media', talkId, at('dot.png'), '--caption', 'dot', ...(format === 'slides' ? ['--to', '2'] : ['--before', '2'])])
    await cli(dir, ['next', talkId])
    const share = start(dir, ['share', talkId, '--app-url', app])
    const page = await openApp(await share.line('url'))
    await page.getByText('Cover').waitFor({ timeout: 60_000 })
    assert.doesNotMatch(await page.content(), /Ending|SECRET|First words/)
    await cli(dir, ['next', talkId])
    await page.waitForFunction(() => [...document.querySelectorAll('.ct-media img, .slide-canvas img')].some((image) => image.naturalWidth > 0), undefined, { timeout: 60_000 })
    if (format === 'slides') assert.match(await page.locator('.ct-slides__bar').innerText(), /2 \/ 3/)
    await cli(dir, ['back', talkId])
    await page.waitForFunction(() => !document.querySelector('.ct-media img, .slide-canvas img'), undefined, { timeout: 30_000 })
    await cli(dir, ['end', talkId])
    await page.locator('.cp-status--ended').waitFor({ timeout: 30_000 })
    assert.equal((await share.stop()).status, 0)
    await page.context().close()
  })
}

/** A deck as earlier versions of the app stored it. Its notes are long, because the player goes on by itself after them. */
async function oldDeck() {
  const { talkId } = await cli('old', ['create', 'From the app', '-', '--slides'], SLIDES)
  const { items, lang, theme, title } = await cli('old', ['get', talkId])
  const date = '2026-01-02T03:04:05.000Z'
  return { id: 'old-deck', title, lang, theme, slides: items.map(({ slide }, index) => ({ ...slide, speakerNotes: slide.speakerNotes.repeat(100), id: `old-slide-${index}`, index: index + 1 })), createdAt: date, updatedAt: date }
}

test('slides: the app takes over an older deck, presents and shares it, and the CLI receives it', { timeout: 180_000 }, async () => {
  const deck = await oldDeck()
  const page = await openApp(app, { [`tc-presenter:deck:${deck.id}`]: JSON.stringify(deck), 'tc-presenter:decks': JSON.stringify([{ id: deck.id }]), 'tc-presenter:last-active-deck': deck.id })
  await openDeck(page, 'From the app')
  await tab(page, 'Present')
  await page.getByRole('button', { name: 'Create link' }).click()
  const url = await page.getByLabel('Audience link').inputValue()
  await page.locator('.cp-panel', { hasText: 'Sharing' }).waitFor()
  const receive = () => cli('audience', ['receive', url])
  const before = await receive()
  assert.deepEqual([before.items.length, before.total], [0, 3], 'nothing is public before it is presented')

  await page.locator('.present-tab__start').click()
  const seen = async (count) => until(async () => { const talk = await receive(); return talk.items.length === count && talk }, `${count} slides`)
  assert.equal((await seen(1)).items[0].slide.title.text, 'Cover')
  await page.keyboard.press('ArrowRight')
  const second = await seen(2)
  assert.equal(second.status, 'live')
  assert.doesNotMatch(JSON.stringify(second), /SECRET|Ending/)
  await page.keyboard.press('Escape')
  await until(async () => (await receive()).status === 'ended', 'the end')
  await page.reload()
  await openDeck(page, 'From the app')
  await page.context().close()
})

// ---- MistVault -----------------------------------------------------------------------

const mistl = process.env.MISTL_BIN
const execute = promisify(execFile)

test('both formats are synced between the CLI and the app through MISTL', { skip: !mistl && 'set MISTL_BIN', timeout: 300_000 }, async (t) => {
  // A home of its own too: mistl registers its autostart there, whatever --state-dir says.
  const home = at('mistl-home')
  const mistlEnv = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'), XDG_CACHE_HOME: path.join(home, 'cache'), XDG_STATE_HOME: path.join(home, 'state') }
  const node = (...args) => execute(mistl, ['--instance', 'tc-presenter-e2e', '--state-dir', at('mistl'), '--no-tray', ...args], { env: mistlEnv, timeout: 60_000 })
  fs.mkdirSync(at('mistl'))
  fs.mkdirSync(home)
  cleanup.push(() => node('daemon', 'stop').catch(() => {}))
  // Only the relay of this test, so that nothing leaves this machine. mistl 0.4.0-beta.1 and
  // earlier can only use the public relays, and are not tested here.
  const local = await node('config', 'set', 'network.signaling_relays', JSON.stringify([relay.url])).then(() => true, (error) => {
    if (/unknown config field/.test(error.stderr ?? error.message)) return false
    throw error
  })
  if (!local) return t.skip('this mistl cannot keep to the relay of the test (network.signaling_relays is newer than it)')
  const { room } = await cli('vault', ['vault', 'enable'])
  // Only this machine: no STUN. mistl 0.4.0-beta.2 and later replaced use_default_stun with ice_servers.
  await node('config', 'set', 'network.ice_servers', '[]').catch((error) => {
    if (!/unknown config field/.test(error.stderr ?? error.message)) throw error
    return node('config', 'set', 'network.use_default_stun', 'false')
  })
  await node('escrow', 'rooms', 'add', room)
  // Also starts it.
  await node('network', 'on')

  const deck = await cli('vault', ['create', 'Vault slides', '-', '--slides'], SLIDES)
  await cli('vault', ['add-media', deck.talkId, at('dot.png'), '--to', '2'])
  const chat = await cli('vault', ['create', 'Vault chat', '-'], 'One. Two.')
  await cli('vault', ['vault', 'sync'])

  // The app gets the code the way a user enters it: from the settings of another device.
  const { code } = await cli('vault', ['vault', 'code'])
  const { SETTINGS_KEY, defaultSettings } = await import('@tik-choco/mistvault')
  const page = await openApp(app, { [SETTINGS_KEY]: JSON.stringify({ ...defaultSettings(), code, mode: 'auto', rev: 1 }) })
  await tab(page, 'Chat')
  await page.getByText('Vault chat').waitFor({ timeout: 90_000 })
  assert.equal(await page.getByText('Vault slides').count(), 0, 'slides are in the editor')
  await openDeck(page, 'Vault slides')
  await page.locator('.slide-canvas', { hasText: 'Picture' }).first().waitFor()

  // Both sides edit the same deck at once.
  await cli('vault', ['edit', deck.talkId, '3', '-'], '## Edited by the CLI')
  const title = page.locator('input').filter({ visible: true })
  const index = await title.evaluateAll((inputs) => inputs.findIndex((input) => input.value === 'Vault slides'))
  assert.ok(index >= 0, 'the title field')
  await title.nth(index).fill('Renamed in the app')
  const merged = await until(async () => {
    await cli('vault', ['vault', 'sync'])
    const talk = await cli('vault', ['get', deck.talkId])
    return talk.title === 'Renamed in the app' && talk
  }, 'the edit of the app', 90_000)
  assert.equal(merged.items[2].slide.title.text, 'Edited by the CLI')
  await cli('vault', ['delete-talk', chat.talkId])
  await cli('vault', ['vault', 'sync'])
  // The app looks for changes of other devices when it is opened.
  await page.reload()
  await openDeck(page, 'Renamed in the app')
  await page.locator('.slide-canvas', { hasText: 'Edited by the CLI' }).first().waitFor({ timeout: 60_000 })
  await tab(page, 'Chat')
  await page.getByText('Vault chat').waitFor({ state: 'detached', timeout: 60_000 })
  await page.context().close()
})

// ---- TC Streaming --------------------------------------------------------------------

const streaming = process.env.TC_STREAMING_CLI ?? path.join(root, '../tc-streaming/cli/main.mjs')

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

/** Speech as tones: every request gets a higher one, so the recording shows what was played when. */
async function startVoice() {
  const spoken = []
  const server = http.createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    spoken.push(JSON.parse(body).input)
    const tone = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=${400 * spoken.length}:duration=2`, '-f', 'wav', '-'])
    response.writeHead(200, { 'Content-Type': 'audio/wav' }).end(tone)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanup.push(() => { server.close(); server.closeAllConnections() })
  return { spoken, url: `http://127.0.0.1:${server.address().port}/v1` }
}

/** Seconds in which the tone is heard. */
async function toneSeconds(file, frequency) {
  const { stdout } = await execute('ffmpeg', ['-v', 'error', '-i', file, '-af', `bandpass=f=${frequency}:width_type=h:w=60,bandpass=f=${frequency}:width_type=h:w=60,aresample=8000`, '-ac', '1', '-f', 's16le', '-'], { encoding: 'buffer', maxBuffer: 2 ** 28 })
  let seconds = 0
  for (let offset = 0; offset + 1600 <= stdout.length; offset += 1600) {
    let sum = 0
    for (let i = offset; i < offset + 1600; i += 2) sum += (stdout.readInt16LE(i) / 32768) ** 2
    if (Math.sqrt(sum / 800) > 0.01) seconds += 0.1
  }
  return seconds
}

/** How many clearly different pictures the recording has, one second apart. */
async function pictures(file) {
  const size = 64 * 36
  const { stdout } = await execute('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'fps=2,scale=64:36,format=gray', '-f', 'rawvideo', '-'], { encoding: 'buffer', maxBuffer: 2 ** 28 })
  let count = 0
  let last = null
  for (let offset = 0; offset + size <= stdout.length; offset += size) {
    const frame = stdout.subarray(offset, offset + size)
    const difference = last ? frame.reduce((sum, value, index) => sum + Math.abs(value - last[index]), 0) / size : Infinity
    if (difference > 0.5) count += 1
    last = frame
  }
  return count
}

/** An engine with settings of its own. */
async function startStudio(dir) {
  const server = `http://127.0.0.1:${await freePort()}`
  const studio = async (...args) => JSON.parse((await execute(process.execPath, [streaming, ...args, '--json', '--dir', at(dir), '--server', server], { timeout: 90_000 })).stdout || 'null')
  cleanup.push(() => studio('stop').catch(() => {}))
  await studio('start')
  return { server, studio }
}

const skip = !fs.existsSync(streaming) && 'set TC_STREAMING_CLI'
const script = (format) => (format === 'slides' ? SLIDES : 'First words. SECRET notes. Last words.')
const LINES = ['First words.', 'SECRET notes.', 'Last words.']

for (const format of ['chat', 'slides']) {
  test(`${format}: TC Streaming gets the page, subtitles and the voice for its avatar`, { skip, timeout: 120_000 }, async () => {
    const dir = `lines-${format}`
    const { server, studio } = await startStudio(`${dir}-studio`)
    const voice = await startVoice()
    // Listens like the avatar in a scene does.
    const received = []
    const socket = new WebSocket(`${server.replace('http', 'ws')}/ws?avatarAudio=1`)
    socket.onmessage = ({ data }) => received.push(JSON.parse(data))
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
    await studio('avatar', 'set', '--voice', 'on')
    const { talkId } = await cli(dir, ['create', 'Spoken', '-', ...(format === 'slides' ? ['--slides'] : [])], script(format))
    const presenter = start(dir, ['present', talkId, '--auto', '--now', '--speak', '--ai-url', voice.url, '--subtitles', '--avatar', '--streaming-url', server])
    await studio('source', 'add', 'web', 'talk', await presenter.line('url'))
    const { status, stderr } = await presenter.done
    assert.equal(status, 0, stderr)
    assert.equal(stderr, '')
    const said = received.filter(({ type, command }) => type === 'avatar' && command.type === 'say').map(({ command }) => command)
    assert.deepEqual(said.map(({ text }) => text), LINES)
    for (const { audioBase64 } of said) assert.equal(Buffer.from(audioBase64, 'base64').subarray(0, 4).toString(), 'RIFF')
    // Stage Link v1: one subtitle per line, under the line ID the avatar got, and none
    // made by TC Streaming from what the avatar says.
    const subtitles = received.filter(({ type }) => type === 'subtitle').map(({ line }) => line)
    const shown = [...new Map(subtitles.map((line) => [line.id, line])).values()]
    assert.deepEqual(shown.map(({ text }) => text), LINES, 'every line is a subtitle once')
    assert.deepEqual(shown.map(({ id }) => id), said.map(({ lineId }) => lineId), 'the subtitle and the avatar share the line ID')
    assert.ok(subtitles.every(({ source }) => source === 'core'), 'no subtitle comes from the avatar')
    socket.close()
    await studio('stop')
  })
}

// The avatar plays the sound that comes with a line whether its own voice is on or not (Stage Link v1).
for (const [format, avatar] of [['chat', null], ['slides', null], ['slides', 'on'], ['chat', 'off']]) {
  const heard = avatar ? `the sound through its avatar, with its own voice ${avatar}` : 'the sound of the page'
  test(`${format}: TC Streaming records the picture and ${heard}`, { skip, timeout: 240_000 }, async (t) => {
    const dir = `stream-${format}-${avatar}`
    const { server, studio } = await startStudio(`${dir}-studio`)
    const voice = await startVoice()
    const { talkId } = await cli(dir, ['create', 'Recorded', '-', ...(format === 'slides' ? ['--slides'] : [])], script(format))
    const presenter = start(dir, ['present', talkId, '--auto', '--speak', '--ai-url', voice.url, '--subtitles', ...(avatar ? ['--avatar'] : []), '--streaming-url', server])
    await studio('source', 'add', 'web', 'slides', await presenter.line('url'))
    await studio('source', 'add', 'overlay', 'subtitle', 'subtitle')
    if (avatar) {
      await studio('source', 'add', 'overlay', 'avatar', 'avatar')
      await studio('avatar', 'set', '--voice', avatar)
    }
    const file = at(`${dir}.mp4`)
    try {
      await studio('output', 'start', 'record', file)
    } catch (error) {
      // TC Streaming keeps the browser's sandbox, which some systems do not allow.
      if (!/サンドボックス/.test(error.stderr)) throw error
      await presenter.stop()
      await studio('stop')
      t.skip('TC Streaming cannot draw here: the sandbox of Chromium is not available')
      return
    }
    const { status, stderr } = await presenter.done
    assert.equal(status, 0, stderr)
    await studio('output', 'stop', 'record')
    await studio('stop')

    assert.deepEqual(voice.spoken, LINES)
    assert.equal(stderr, '')
    assert.equal((await cli(dir, ['get', talkId])).status, 'ended')
    for (const frequency of [400, 800, 1200]) {
      const seconds = await toneSeconds(file, frequency)
      assert.ok(seconds > 1.5 && seconds < 3, `${frequency} Hz is heard for ${seconds.toFixed(1)} s`)
    }
    const count = await pictures(file)
    assert.ok(count >= 3, `${count} pictures`)
  })
}
