import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from './lib/bundle.mjs'

const m = await load('slides-test', ['features/chat/model.ts', 'features/chat/deck.ts', 'features/chat/slides.ts', 'features/generate/theme.ts', 'lib/agentTools/tools.ts'])

const deck = { lang: 'en', theme: m.DEFAULT_DECK_THEME }
const image = (letter) => ({ id: `f:${letter.repeat(64)}`, mime: 'image/png', size: 10 })
const state = (...talks) => m.mergeState({ talks, deleted: [] }, { talks: [], deleted: [] })
const slides = (...titles) => m.createSlideTalk('Talk', deck, titles.flatMap((title) => m.readSlides(`## ${title}\n\n<!-- notes of ${title} -->`, false)))
const titles = (items) => items.map((item) => item.slide.title.text).join()
const copy = (value) => JSON.parse(JSON.stringify(value))

test('a stored slide stays the same when it is read again', () => {
  const blocks = [
    { kind: 'pillRow', direction: 'vertical', items: [{ text: 'a', description: 'b', variant: 'outline', color: 'secondary' }] },
    { kind: 'iconRow', items: [{ label: 'a', icon: 'user', excluded: true }] },
    { kind: 'boxGroup', layout: 'grid', gridRows: 1, gridCols: 1, boxes: [{ label: 'a', text: 'b', variant: 'filled', color: 'primary', row: 0, col: 0 }], legend: [{ color: 'primary', label: 'l' }] },
    { kind: 'mindmap', root: 'r', branches: [{ label: 'a', variant: 'outline', color: 'primary', children: [{ label: 'b' }] }] },
    { kind: 'comparison', left: { heading: 'l', bullets: ['a'] }, right: { heading: 'r', bullets: ['b'] } },
    { kind: 'flow', direction: 'horizontal', steps: [{ text: 'a', variant: 'filled', color: 'primary' }] },
    { kind: 'gridHeatmap', rows: 1, cols: 1, cells: [{ row: 0, col: 0, colorKey: 'a' }], legend: [{ colorKey: 'a', color: 'primary', label: 'l' }], annotation: 'n' },
    { kind: 'calloutBox', heading: 'h', bullets: ['a'], color: 'secondary' },
    { kind: 'paragraph', text: 'p', column: 'left' },
    { kind: 'bulletList', bullets: [{ text: 'a', level: 1, form: 'noun_phrase' }] },
    { kind: 'quote', text: 'q', attribution: 'a' },
    { kind: 'imageRef', caption: '', assetId: m.assetRef(image('a')), fit: 'contain' },
    { kind: 'visual', visual: { kind: 'chart_line', elements: [], chart: { type: 'line', xLabel: 'x', yLabel: 'y', series: [{ name: 's', points: [[0, 1], [2, 3]] }], annotation: '' } } },
    { kind: 'visual', visual: { kind: 'flowchart', elements: [{ type: 'box', label: 'a', color: '#7a2048', position: { x: 1, y: 2, w: 3, h: 4 } }] } },
  ]
  for (const part of [...blocks.map((block) => [block]), blocks]) {
    const once = m.normalizeContent({ type: 'content', title: { text: 't' }, blocks: part })
    assert.equal(once.blocks?.length, part.length, part[0].kind)
    assert.deepEqual(copy(m.normalizeContent(copy(once))), copy(once), part[0].kind)
    assert.ok(m.isComplete(copy(once)), part[0].kind)
  }
  assert.ok(!m.isComplete({ type: 'content', title: { text: 't' }, blocks: [{ kind: 'unknown' }] }))
})

test('slides edited on two devices are merged, and messages do not mix with them', () => {
  const base = slides('A', 'B', 'C')
  const [a, b, c] = m.allItems(base)
  const left = m.removeItem(m.editSlide(base, a.id, { ...a.slide, title: { text: 'A2' } }), c.id)
  const right = m.addItems(m.editSlide(base, b.id, { ...b.slide, title: { text: 'B2' } }), m.readSlides('## D', false).map(m.slideItem))
  const merged = m.mergeState(state(left), state(right))
  assert.deepEqual(m.mergeState(state(right), state(left)), merged)
  assert.equal(titles(m.allItems(merged.talks[0])), 'A2,B2,D')
  assert.deepEqual(m.parseState(copy(merged)), merged)
  assert.throws(() => m.addItems(base, [m.textItem('message')]), /slides/)
  const mixed = copy(state(base))
  mixed.talks[0].items.push({ id: 'x', kind: 'markdown', text: 'message', asset: null, order: 9, publishedAt: null, updatedAt: 1 })
  assert.throws(() => m.parseState(mixed))
})

test('steps move through the slides and survive a deleted one', () => {
  const at = (talk) => [m.publishedItems(talk), m.preparedItems(talk)].map(titles)
  const start = slides('A', 'B', 'C')
  const second = m.stepForward(m.stepForward(start))
  assert.equal(second.phase.status, 'live')
  assert.deepEqual(at(second), ['A,B', 'C'])
  assert.deepEqual(at(m.stepBack(second)), ['A', 'B,C'])
  assert.deepEqual(at(m.stepBack(m.stepBack(second))), ['', 'A,B,C'])
  assert.equal(m.stepBack(m.stepBack(m.stepBack(second))), null)
  assert.equal(m.stepForward(m.stepForward(second)), null)
  assert.equal(m.stepForward(m.setStatus(second, 'ended')), null)
  assert.deepEqual(at(m.removeItem(second, second.phase.at)), ['A', 'C'])
  // Deleted on a device that did not know which slide was shown.
  const [merged] = m.mergeState(state(second), state(m.removeItem(start, second.phase.at))).talks
  assert.deepEqual(at(merged), ['A', 'C'])
})

test('the audience gets the slides up to the current one, without notes', () => {
  let talk = slides('A', 'B', 'SECRET')
  const [a, , c] = m.allItems(talk)
  talk = m.addMedia(m.addMedia(talk, { asset: image('a') }, 'one', a, { beforeId: null }), { asset: image('b') }, 'two', c, { beforeId: null })
  assert.deepEqual(m.talkAssets(talk), [image('a'), image('b')])
  const view = m.toPublic(m.stepForward(m.stepForward(talk)))
  assert.equal(titles(view.items), 'A,B')
  assert.equal(view.deck.total, 3)
  assert.deepEqual(view.files, [image('a')])
  assert.doesNotMatch(JSON.stringify(view), /SECRET|notes of/)
  assert.throws(() => m.parsePublic(copy(view)), 'a file without a location is unusable')
  const located = { ...view, files: view.files.map((file) => ({ ...file, cid: 'bafydummy' })) }
  assert.deepEqual(copy(m.parsePublic(copy(located))), copy(located))
})

test('a deck from the editor changes only what was edited in it', () => {
  const talk = slides('A', 'B', 'C')
  const before = m.toDeck(talk)
  assert.deepEqual(m.toDeck(m.fromDeck(before)), before)
  // Meanwhile an agent edits another slide and adds one.
  const [, b] = m.allItems(talk)
  const stored = m.addItems(m.editSlide(talk, b.id, { ...b.slide, title: { text: 'B by agent' } }), m.readSlides('## New by agent', false).map(m.slideItem), { beforeId: b.id })

  const [first, second, third] = before.slides
  const apply = (change) => m.applyDeck(stored, before, { ...before, ...change })
  assert.equal(titles(m.allItems(apply({ slides: [{ ...first, title: { text: 'A2' } }, second, third] }))), 'A2,New by agent,B by agent,C')
  assert.equal(titles(m.allItems(apply({ slides: [first, second] }))), 'A,New by agent,B by agent')
  assert.equal(titles(m.allItems(apply({ slides: [third, first, second] }))), 'C,A,New by agent,B by agent')
  assert.equal(titles(m.allItems(apply({ slides: [first, { ...third, id: 'added', title: { text: 'Added' } }, second, third] }))), 'A,New by agent,Added,B by agent,C')
  const renamed = apply({ title: 'Renamed', author: 'dummy', lang: 'half-typed-' })
  assert.deepEqual([renamed.meta.title, renamed.meta.name, renamed.meta.deck.lang], ['Renamed', 'dummy', 'en'])
  assert.equal(titles(m.allItems(renamed)), 'A,New by agent,B by agent,C')
})

test('slides are read from Markdown and written back', () => {
  const text = '# Cover\n\nSubtitle\n\n## Points\n\nIntro\n\n- one\n  - nested\n- two\n\n<!-- say this -->\n\n## Table\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n## Quote\n\n> quote\n\nafter'
  const read = m.readSlides(text, true)
  assert.deepEqual(read.map(({ type }) => type), ['title', 'content', 'content', 'content'])
  assert.equal(read[1].speakerNotes, 'say this')
  assert.equal(read.map(m.slideMarkdown).join('\n\n'), text)
  assert.throws(() => m.readSlide(text, true), /4 slides instead of one/)
})

test('agents write both formats, but not what the audience is looking at', async () => {
  const talks = new Map()
  const tools = new Map(m.createAgentTools({
    listTalks: async () => [...talks.values()],
    getTalk: async (id) => talks.get(id),
    addTalk: async (talk) => { talks.set(talk.id, talk) },
    updateTalk: async (id, edit) => { talks.set(id, edit(talks.get(id))) },
  }).map((tool) => [tool.name, tool]))
  /** As in the app, where the user sees a preview first. */
  const call = async (name, args) => {
    const preview = await tools.get(name).preview?.(args)
    return { preview, ...await tools.get(name).run(args, new AbortController().signal) }
  }
  const { talkId, format, preview } = await call('create', { title: 'Deck', format: 'slides', lang: 'ja', theme: 'ocean', markdown: '# Cover\n\n## Two\n\n<!-- notes -->' })
  assert.equal(format, 'slides')
  assert.deepEqual(preview.messages, ['# Cover', '## Two\n\n<!-- notes -->'])
  await call('add', { talkId, markdown: '## Three' })
  const { items: [cover, two, three] } = await call('get', { talkId })
  const slide = { ...two.slide, blocks: [{ kind: 'flow', steps: [{ text: 'step' }] }] }
  await call('edit', { talkId, itemId: two.id, slide })
  await call('add_media', { talkId, itemId: three.id, data: 'iVBORw==', mimeType: 'image/png', caption: 'dot' })
  const { items } = await call('get', { talkId })
  assert.equal(items[1].slide.blocks[0].steps[0].text, 'step')
  assert.equal(items[2].slide.blocks[0].caption, 'dot')
  await assert.rejects(call('edit', { talkId, itemId: two.id, slide: { ...slide, blocks: [{ kind: 'unknown' }] } }), /unknown or invalid/)
  await assert.rejects(call('edit', { talkId, itemId: two.id, slide: { ...slide, blocks: [{ kind: 'imageRef', caption: '', assetId: m.assetRef(image('c')) }] } }), /not in this presentation/)

  talks.set(talkId, m.stepForward(talks.get(talkId)))
  for (const [name, args] of [['edit', { itemId: cover.id, markdown: '# X' }], ['delete', { itemIds: [cover.id] }], ['add', { beforeId: cover.id, markdown: '# X' }]]) {
    await assert.rejects(call(name, { talkId, ...args }), /already seen/)
  }
  await call('delete', { talkId, itemIds: [three.id] })
  assert.equal(titles(m.allItems(talks.get(talkId))), 'Cover,Two')

  const chat = await call('create', { title: 'Chat', markdown: 'One. Two.' })
  assert.equal(chat.format, 'chat')
  await assert.rejects(call('create', { title: 'Chat', markdown: 'One.', theme: 'ocean' }), /only for slides/)
})
