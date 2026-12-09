import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { after, test } from 'node:test'
import { noBrowser, setup } from './lib/cli.mjs'

const { at, start, library } = await setup('cli-decks-test', { engine: true })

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
const titles = ({ slides }) => slides.map(({ title }) => title.text)

test('a deck is made from Markdown, edited and moved to another library', () => {
  const { run, fails } = library('edit')
  const { deckId } = run(['deck', 'create', 'Deck', at('slides.md'), '--lang', 'en', '--theme', 'ocean'])
  const get = () => run(['deck', 'get', deckId])
  const [cover, points, table, quote] = get().slides
  assert.equal(cover.type, 'title')
  assert.deepEqual(cover.body.paragraphs, ['Subtitle'])
  assert.deepEqual(points.body, { paragraphs: ['Intro'], bullets: [{ text: 'one', level: 0 }, { text: 'nested', level: 1 }, { text: 'two', level: 0 }] })
  assert.equal(points.speakerNotes, 'say this')
  assert.deepEqual(table.visual.dataTable.rows, [['1', '2']])
  assert.deepEqual(quote.blocks.map(({ kind, text }) => [kind, text]), [['quote', 'quote'], ['paragraph', 'after']])

  run(['deck', 'add', deckId, '-', '--before', '2'], '## New\n\n$$x^2$$\n\n- item\n\n  ```\n  code\n  ```')
  assert.deepEqual(get().slides[1].body, { paragraphs: ['$$x^2$$'], bullets: [{ text: 'item code', level: 0 }] })
  run(['deck', 'move', deckId, table.id, '--before', '1'])
  run(['deck', 'edit', deckId, '2', '-'], '# Edited')
  run(['deck', 'remove', deckId, quote.id])
  run(['deck', 'set', deckId, '--title', 'Renamed', '--author', 'dummy'])
  assert.deepEqual(titles(get()), ['Table', 'Edited', 'New', 'Points'])
  assert.deepEqual(get().slides.map(({ index }) => index), [1, 2, 3, 4])

  run(['deck', 'add-image', deckId, '4', at('dot.png'), '--caption', 'dot'])
  const before = get()
  assert.deepEqual(before.slides[3].blocks.map(({ kind }) => kind), ['paragraph', 'bulletList', 'imageRef'])
  fails(['deck', 'add-image', deckId, '4', at('slides.md')], /not a PNG/)
  fails(['deck', 'get', deckId, '5'], /has 4 slides/)
  fails(['deck', 'edit', deckId, '1', '-'], /2 slides instead of one/, '## A\n\n## B')
  fails(['deck', 'remove', deckId, '1', '2', '3', '4'], /at least one slide/)
  fails(['deck', 'set', deckId, '--theme', 'x'], /No such theme/)
  assert.deepEqual(get(), before)

  // Changing a talk must not drop the files of decks.
  run(['delete-talk', run(['create', 'Talk']).talkId])
  run(['deck', 'export', deckId, at('deck.json')])
  const other = library('other')
  assert.equal(other.run(['deck', 'import', at('deck.json')]).deckId, deckId)
  assert.deepEqual(other.run(['deck', 'get', deckId]), before)
  other.fails(['deck', 'import', at('deck.json')], /--force/)
  const damaged = JSON.parse(fs.readFileSync(at('deck.json'), 'utf8'))
  damaged.images = {}
  fs.writeFileSync(at('damaged.json'), JSON.stringify(damaged))
  other.fails(['deck', 'import', at('damaged.json'), '--force'], /An image in this file/)
  other.run(['deck', 'delete', deckId])
  assert.deepEqual(other.run(['deck', 'list']), { decks: [] })
})

test('only lossy edits of a slide as JSON are reported', async () => {
  const { run } = library('json')
  const { deckId } = run(['deck', 'create', 'Deck', at('slides.md')])
  const slide = run(['deck', 'get', deckId, '4'])
  const edit = async (value) => {
    fs.writeFileSync(at('slide.json'), JSON.stringify(value))
    const { status, stderr } = await start('json', ['deck', 'edit', deckId, '4', at('slide.json')]).done
    assert.equal(status, 0, stderr)
    return stderr
  }
  assert.doesNotMatch(await edit(slide), /left out/)
  assert.deepEqual(run(['deck', 'get', deckId, '4']), slide)
  assert.match(await edit({ ...slide, blocks: [...slide.blocks, { kind: 'unknown' }] }), /left out/)
})

test('decks are exported with a browser', { skip: noBrowser, timeout: 240_000 }, () => {
  const { run, fails } = library('export')
  const { deckId } = run(['deck', 'create', 'Deck', at('slides.md')])
  run(['deck', 'add-image', deckId, '2', at('dot.png')])
  for (const [name, start] of [['out.pdf', '%PDF'], ['out.pptx', 'PK']]) {
    run(['deck', 'export', deckId, at(name)])
    assert.equal(fs.readFileSync(at(name)).subarray(0, start.length).toString(), start)
  }
  const { files } = run(['deck', 'export', deckId, at('out.png')])
  assert.equal(files.length, 4)
  const png = fs.readFileSync(files[1])
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [2560, 1440])
  fails(['deck', 'export', deckId, at('out.gif')], /must end in/)
  fails(['deck', 'export', deckId, at('out.pdf')], /--force/)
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
const list = () => library('ai').run(['deck', 'list']).decks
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
  assert.deepEqual(library('ai').run(['get', json.talkId]).messages.map(({ markdown }) => markdown), ['## Topic', 'One.', 'Two.'])
  const { model, messages, key } = requests.at(-1)
  assert.equal(model, 'dummy-model')
  assert.equal(key, 'Bearer dummy-key')
  assert.match(messages[1].content, /FACT-123/)

  respond = () => null
  assert.equal((await call(['generate', 'Failed', at('source.md')])).status, 1)
  assert.equal(library('ai').run(['list']).talks.length, 1)
})

test('a deck is written by a model, and failures are not hidden', async () => {
  const args = ['deck', 'generate', at('source.md'), '--lang', 'en', '--no-judge', '--refine', '0']
  respond = (messages) => (/orchestrator of a fan-out/.test(system(messages)) ? JSON.stringify(plan) : slideFor(messages))
  const { json } = await succeeds([...args, '--title', 'Mine', '--theme', 'forest', '--worker-model', 'small'])
  assert.deepEqual(json.failedSlides, [])
  const deck = library('ai').run(['deck', 'get', json.deckId])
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

test('a deck is judged by rules and by models', { timeout: 120_000 }, async () => {
  const { deckId } = library('ai').run(['deck', 'create', 'Judged', at('slides.md')])
  assert.equal(typeof (await succeeds(['deck', 'evaluate', deckId])).json.total, 'number')
  respond = () => '{"narrativeFlow":{"score":0.5,"reason":"dummy reason"},"slides":[]}'
  const { json } = await succeeds(['deck', 'evaluate', deckId, '--judge'])
  assert.ok(json.metrics.some(({ id, reason }) => id === 'narrative_flow' && /dummy reason/.test(reason)))
  respond = () => null
  const { status, stderr } = await call(['deck', 'evaluate', deckId, '--judge'])
  assert.equal(status, 1)
  assert.match(stderr, /could not be judged: the AI answered with status 500/)
  library('ai', { TC_PRESENTER_AI_URL: 'http://127.0.0.1:1/v1' }).fails(['deck', 'evaluate', deckId, '--judge'], /No AI answers at http:\/\/127\.0\.0\.1:1\/v1/)
})

test('a model looks at the slides', { skip: noBrowser, timeout: 120_000 }, async () => {
  const { deckId } = library('ai').run(['deck', 'create', 'Seen', at('slides.md')])
  respond = () => '{"slides":[]}'
  const { json } = await succeeds(['deck', 'evaluate', deckId, '--vision', '--vision-model', 'eyes'])
  assert.ok(json.metrics.some(({ id }) => id === 'vision_design_compliance'))
  const { model, messages } = requests.at(-1)
  assert.equal(model, 'eyes')
  assert.equal(messages[1].content.filter(({ image_url }) => image_url?.url.startsWith('data:image/png')).length, 4)
})
