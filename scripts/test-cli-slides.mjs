import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'
import { noBrowser, setup } from './lib/cli.mjs'

const { at, start, library } = await setup('cli-slides-test', { engine: true })

// 1x1 pixel.
fs.writeFileSync(at('dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
fs.writeFileSync(at('slides.md'), `# Cover

Subtitle

## Points

Intro

- one
  - nested
- two

<!-- say this -->

## Table

| a | b |
|---|---|
| 1 | 2 |

---

> quote

after
`)
const titles = ({ items }) => items.map(({ slide }) => slide.title.text)

test('slides are made from Markdown, edited and moved to another library', () => {
  const { run, fails } = library('edit')
  const { talkId, format } = run(['create', 'Deck', at('slides.md'), '--slides', '--lang', 'en', '--theme', 'ocean'])
  assert.equal(format, 'slides')
  const get = () => run(['get', talkId])
  const [cover, points, table, quote] = get().items
  assert.equal(cover.slide.type, 'title')
  assert.deepEqual(points.slide.body, { paragraphs: ['Intro'], bullets: [{ text: 'one', level: 0 }, { text: 'nested', level: 1 }, { text: 'two', level: 0 }] })
  assert.equal(points.slide.speakerNotes, 'say this')
  assert.deepEqual(table.slide.visual.dataTable.rows, [['1', '2']])
  assert.deepEqual(quote.slide.blocks.map(({ kind, text }) => [kind, text]), [['quote', 'quote'], ['paragraph', 'after']])

  run(['add', talkId, '-', '--before', '2'], '## New\n\n$$x^2$$\n\n- item\n\n  ```\n  code\n  ```')
  assert.deepEqual(get().items[1].slide.body, { paragraphs: ['$$x^2$$'], bullets: [{ text: 'item code', level: 0 }] })
  run(['move', talkId, table.id, '--before', '1'])
  run(['edit', talkId, '2', '-'], '# Edited')
  run(['delete', talkId, quote.id])
  run(['set', talkId, '--title', 'Renamed', '--name', 'dummy', '--theme', 'forest'])
  assert.deepEqual(titles(get()), ['Table', 'Edited', 'New', 'Points'])
  assert.equal(get().lang, 'en')

  run(['add-media', talkId, at('dot.png'), '--to', '4', '--caption', 'dot'])
  run(['add-media', talkId, at('dot.png'), '--before', '1'])
  const before = get()
  assert.deepEqual(before.items[4].slide.blocks.map(({ kind }) => kind), ['paragraph', 'bulletList', 'imageRef'])
  assert.deepEqual(before.items[0].slide.blocks.map(({ kind }) => kind), ['imageRef'])
  fails(['get', talkId, '6'], /has 5 slides/)
  fails(['edit', talkId, '1', '-'], /2 slides instead of one/, '## A\n\n## B')
  fails(['set', talkId, '--theme', 'x'], /No such theme/)
  fails(['create', 'Chat', '--theme', 'ocean'], /--slides/)
  assert.deepEqual(get(), before)

  run(['export', talkId, at('deck.json')])
  const other = library('other')
  other.run(['import', at('deck.json')])
  assert.deepEqual(other.run(['get', talkId]), before)
})

test('only lossy edits of a slide as JSON are reported', async () => {
  const { run } = library('json')
  const { talkId } = run(['create', 'Deck', at('slides.md'), '--slides'])
  const { slide } = run(['get', talkId, '4'])
  const edit = async (value) => {
    fs.writeFileSync(at('slide.json'), JSON.stringify(value))
    const { status, stderr } = await start('json', ['edit', talkId, '4', at('slide.json')]).done
    assert.equal(status, 0, stderr)
    return stderr
  }
  assert.doesNotMatch(await edit(slide), /left out/)
  assert.deepEqual(run(['get', talkId, '4']).slide, slide)
  assert.match(await edit({ ...slide, blocks: [...slide.blocks, { kind: 'unknown' }] }), /left out/)
})

test('decks of older versions are taken over', () => {
  const bytes = fs.readFileSync(at('dot.png'))
  const { run } = library('source')
  const { talkId } = run(['create', 'Source'])
  run(['add-media', talkId, at('dot.png')])
  const [{ asset: _, ...item }] = run(['get', talkId]).items
  assert.equal(item.kind, 'image')
  run(['export', talkId, at('source.json')])
  const [id] = Object.keys(JSON.parse(fs.readFileSync(at('source.json'), 'utf8')).files)

  const date = '2026-01-02T03:04:05.000Z'
  const colorPalette = { primary: '#111111', secondary: '#222222', accentWarning: '#333333', neutralGray: '#444444', background: '#ffffff', textPrimary: '#000000' }
  const slide = { id: 'old-slide', index: 1, type: 'content', layout: 'single_column', title: { text: 'Old' }, body: { bullets: [], paragraphs: [] }, visual: { kind: 'none', elements: [] }, speakerNotes: 'notes', buildStage: { isBuildSlide: false, groupId: null, stageIndex: null }, blocks: [{ kind: 'imageRef', caption: 'dot', assetId: id }] }
  const deck = { id: 'old-deck', title: 'Old deck', lang: 'en', author: 'dummy', theme: { colorPalette, aspectRatio: '16:9', fontFamily: 'sans-serif' }, slides: [slide], createdAt: date, updatedAt: date }

  fs.mkdirSync(at('old'))
  const db = new DatabaseSync(path.join(at('old'), 'talks.sqlite'))
  db.exec(`CREATE TABLE talks (id TEXT PRIMARY KEY, json TEXT NOT NULL); CREATE TABLE deleted (id TEXT PRIMARY KEY); CREATE TABLE assets (id TEXT PRIMARY KEY, bytes BLOB NOT NULL);
    CREATE TABLE decks (id TEXT PRIMARY KEY, json TEXT NOT NULL); CREATE TABLE shares (id TEXT PRIMARY KEY, json TEXT NOT NULL); CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); PRAGMA user_version = 2`)
  db.prepare('INSERT INTO decks VALUES (?, ?)').run(deck.id, JSON.stringify(deck))
  db.prepare('INSERT INTO assets VALUES (?, ?)').run(id, bytes)
  db.close()
  fs.writeFileSync(at('old-deck.json'), JSON.stringify({ type: 'tc-presenter:deck-file', v: 1, deck, images: { [id]: `data:image/png;base64,${bytes.toString('base64')}` } }))

  const taken = library('old').run(['get', 'old-deck'])
  assert.deepEqual([taken.title, taken.name, taken.items[0].slide.speakerNotes], ['Old deck', 'dummy', 'notes'])
  const imported = library('old-file')
  imported.run(['import', at('old-deck.json')])
  assert.deepEqual(imported.run(['get', 'old-deck']), taken)
  // Fails if a file is missing.
  library('old').run(['export', 'old-deck', at('again.json')])
})

test('slides are exported with a browser', { skip: noBrowser, timeout: 240_000 }, () => {
  const { run, fails } = library('export')
  const { talkId } = run(['create', 'Deck', at('slides.md'), '--slides'])
  run(['add-media', talkId, at('dot.png'), '--to', '2'])
  for (const [name, start] of [['out.pdf', '%PDF'], ['out.pptx', 'PK']]) {
    run(['export', talkId, at(name)])
    assert.equal(fs.readFileSync(at(name)).subarray(0, start.length).toString(), start)
  }
  const { files } = run(['export', talkId, at('out.png')])
  assert.equal(files.length, 4)
  const png = fs.readFileSync(files[1])
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [2560, 1440])
  run(['next', talkId])
  assert.equal(run(['export', talkId, at('sent.png'), '--sent']).files.length, 1)
  fails(['export', talkId, at('out.gif')], /must end in/)
  fails(['export', talkId, at('out.pdf')], /--force/)
})

// ---- AI ---------------------------------------------------------------------

const requests = []
let respond
const ai = http.createServer(async (request, response) => {
  let body = ''
  for await (const part of request) body += part
  if (request.url === '/v1/models') { response.end(JSON.stringify({ data: [{ id: 'dummy-model' }] })); return }
  const { model, messages, stream } = JSON.parse(body)
  requests.push({ model, messages, key: request.headers.authorization })
  const content = respond(messages)
  if (content === null) { response.writeHead(500).end('{}'); return }
  if (stream) response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`)
  else response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content } }] }))
})
await new Promise((resolve) => ai.listen(0, '127.0.0.1', resolve))
after(() => { ai.close(); ai.closeAllConnections() })
const env = { TC_PRESENTER_AI_URL: `http://127.0.0.1:${ai.address().port}/v1`, TC_PRESENTER_AI_KEY: 'dummy-key', TC_PRESENTER_AI_MODEL: '' }
const call = (args) => start('ai', [...args, '--json'], env).done
async function succeeds(args) {
  const { status, stdout, stderr } = await call(args)
  assert.equal(status, 0, stderr)
  return { json: JSON.parse(stdout), stderr }
}
const list = () => library('ai').run(['list']).talks
fs.writeFileSync(at('source.md'), '# Source\n\nFACT-123')

const system = (messages) => messages[0].content
const plan = { title: 'Plan', subtitle: '', segments: ['intro', 'body', 'conclusion'].map((section) => ({ section, heading: `H-${section}`, brief: 'b', chapter: '', keyTakeaway: 'k' })) }
const slideFor = (messages) => {
  const number = /This is segment (\d)/.exec(system(messages))[1]
  return JSON.stringify({ narration: `Narration ${number}`, slide: { type: 'content', title: { text: `Slide ${number}` }, blocks: [{ kind: 'paragraph', text: 'p' }] } })
}

test('a talk is written by a model', async () => {
  respond = () => '```markdown\n## Topic\n\nOne. Two.\n```'
  const { json } = await succeeds(['generate', 'Talk', at('source.md'), '--lang', 'en'])
  assert.deepEqual(library('ai').run(['get', json.talkId]).items.map(({ markdown }) => markdown), ['## Topic', 'One.', 'Two.'])
  const { model, messages, key } = requests.at(-1)
  assert.equal(model, 'dummy-model')
  assert.equal(key, 'Bearer dummy-key')
  assert.match(messages[1].content, /FACT-123/)

  respond = () => null
  assert.equal((await call(['generate', 'Failed', at('source.md')])).status, 1)
  assert.equal(library('ai').run(['list']).talks.length, 1)
})

test('slides are written by a model, and failures are not hidden', async () => {
  const args = ['generate', 'Mine', at('source.md'), '--slides', '--lang', 'en', '--no-judge', '--refine', '0']
  respond = (messages) => (/orchestrator of a fan-out/.test(system(messages)) ? JSON.stringify(plan) : slideFor(messages))
  const { json } = await succeeds([...args, '--theme', 'forest', '--worker-model', 'small'])
  assert.deepEqual(json.failedSlides, [])
  const deck = library('ai').run(['get', json.talkId])
  assert.equal(deck.title, 'Mine')
  for (const number of [1, 2, 3]) assert.ok(titles(deck).includes(`Slide ${number}`), titles(deck).join())
  assert.equal(requests.at(-1).model, 'small')

  respond = (messages) => (/orchestrator of a fan-out/.test(system(messages)) ? JSON.stringify(plan) : /This is segment 2/.test(system(messages)) ? null : slideFor(messages))
  const partly = await succeeds(args)
  assert.equal(partly.json.failedSlides.length, 1)
  assert.match(partly.stderr, /needs to be written by hand/)

  const count = list().length
  for (const broken of [() => null, (messages) => (/orchestrator of a fan-out/.test(system(messages)) ? JSON.stringify(plan) : null)]) {
    respond = broken
    const { status, stderr } = await call(args)
    assert.equal(status, 1, stderr)
    assert.match(stderr, /No slides could be generated: the AI answered with status 500/)
  }
  assert.equal(list().length, count)
})

test('slides are judged by rules and by models', { timeout: 120_000 }, async () => {
  const { talkId } = library('ai').run(['create', 'Judged', at('slides.md'), '--slides'])
  assert.equal(typeof (await succeeds(['evaluate', talkId])).json.total, 'number')
  respond = () => '{"narrativeFlow":{"score":0.5,"reason":"dummy reason"},"slides":[]}'
  const { json } = await succeeds(['evaluate', talkId, '--judge'])
  assert.ok(json.metrics.some(({ id, reason }) => id === 'narrative_flow' && /dummy reason/.test(reason)))
  respond = () => null
  const { status, stderr } = await call(['evaluate', talkId, '--judge'])
  assert.equal(status, 1)
  assert.match(stderr, /could not be judged: the AI answered with status 500/)
  library('ai', { TC_PRESENTER_AI_URL: 'http://127.0.0.1:1/v1' }).fails(['evaluate', talkId, '--judge'], /No AI answers at http:\/\/127\.0\.0\.1:1\/v1/)
})

test('a model looks at the slides', { skip: noBrowser, timeout: 120_000 }, async () => {
  const { talkId } = library('ai').run(['create', 'Seen', at('slides.md'), '--slides'])
  respond = () => '{"slides":[]}'
  const { json } = await succeeds(['evaluate', talkId, '--vision', '--vision-model', 'eyes'])
  assert.ok(json.metrics.some(({ id }) => id === 'vision_design_compliance'))
  const { model, messages } = requests.at(-1)
  assert.equal(model, 'eyes')
  assert.equal(messages[1].content.filter(({ image_url }) => image_url?.url.startsWith('data:image/png')).length, 4)
})
