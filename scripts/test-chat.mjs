import fs from 'node:fs'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import ts from 'typescript'

const source = fs.readFileSync(new URL('../src/features/chat/model.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const m = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)

const markdown = {}
const markdownSource = fs.readFileSync(new URL('../src/features/chat/markdown.ts', import.meta.url), 'utf8')
new Function('require', 'exports', ts.transpileModule(markdownSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText)(createRequire(import.meta.url), markdown)

const empty = { talks: [], deleted: [] }
const image = { id: `f:${'a'.repeat(64)}`, mime: 'image/png', size: 10 }
const state = (...talks) => m.mergeState({ talks, deleted: [] }, empty)
const message = (text) => ({ kind: 'markdown', text, asset: null })
const talkWith = (...texts) => m.addItems(m.createTalk('Talk'), texts.map(message))

/** Merging must give one result whatever the order, and repeating it must change nothing. */
function converge(...states) {
  const [a, b, c = empty] = states
  const result = m.mergeState(m.mergeState(a, b), c)
  for (const [x, y, z] of [[a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]]) {
    assert.deepEqual(m.mergeState(m.mergeState(x, y), z), result)
    assert.deepEqual(m.mergeState(x, m.mergeState(y, z)), result)
  }
  for (const one of states) assert.deepEqual(m.mergeState(result, one), result)
  return result
}

test('edits from two devices are all kept', () => {
  const base = talkWith('one', 'two')
  const left = m.addItems(base, [message('left')], { publish: true })
  const right = m.setMeta(m.addItems(base, [message('right')]), { title: 'Renamed' })
  const [talk] = converge(state(left), state(right), state(base)).talks
  assert.deepEqual(talk.items.map((item) => item.text).sort(), ['left', 'one', 'right', 'two'])
  assert.equal(talk.meta.title, 'Renamed')
  assert.equal(talk.phase.status, 'live')
})

test('a later edit elsewhere does not unpublish an item', () => {
  const base = talkWith('one')
  const { id } = base.items[0]
  const edited = m.editItem(m.editItem(m.editItem(base, id, 'a'), id, 'b'), id, 'edited')
  const [talk] = converge(state(m.publishItem(base, id)), state(edited)).talks
  assert.equal(talk.items[0].text, 'edited')
  assert.notEqual(talk.items[0].publishedAt, null)
})

test('equal timestamps converge', () => {
  const base = talkWith('one')
  const at = (text, publishedAt) => state({ ...base, items: [{ ...base.items[0], text, publishedAt }] })
  converge(at('x', null), at('y', 5), at('y', 3))
})

test('deleted items and talks do not come back', () => {
  const base = talkWith('one', 'two')
  const { id } = base.items[0]
  const [talk] = converge(state(m.removeItem(base, id)), state(m.editItem(base, id, 'edited'))).talks
  assert.deepEqual(talk.items.map((item) => item.text), ['two'])
  const result = converge({ talks: [], deleted: [base.id] }, state(m.setMeta(base, { title: 'edited' })))
  assert.deepEqual(result, { talks: [], deleted: [base.id] })
})

test('items are sent in prepared order and stay in sending order', () => {
  let talk = talkWith('one', 'two', 'three')
  const [one, two, three] = m.preparedItems(talk)
  talk = m.moveItem(talk, three.id, two.id)
  talk = m.moveItem(m.moveItem(talk, one.id, null), one.id, three.id)
  talk = m.addItems(talk, [message('a'), message('b')], { beforeId: two.id })
  while (m.preparedItems(talk).length) talk = m.publishItem(talk, m.preparedItems(talk)[0].id)
  assert.deepEqual(m.publishedItems(talk).map((item) => item.text), ['one', 'three', 'a', 'b', 'two'])
  const restored = m.restoreItem(m.removeItem(talk, three.id), talk.items.find((item) => item.id === three.id))
  assert.deepEqual(m.publishedItems(m.mergeState(state(restored), state(talk)).talks[0]).map((item) => item.text), ['one', 'three', 'a', 'b', 'two'])
})

test('the last item can be taken back and sent again', () => {
  const next = (talk) => m.publishItem(talk, m.preparedItems(talk)[0].id)
  const texts = (talk) => [m.publishedItems(talk), m.preparedItems(talk)].map((items) => items.map((item) => item.text).join())
  const sent = next(next(talkWith('one', 'two', 'three')))
  const back = m.withdrawLast(sent)
  assert.deepEqual(texts(back), ['one', 'two,three'])
  assert.deepEqual(texts(converge(state(back), state(sent)).talks[0]), ['one', 'two,three'])
  assert.deepEqual(texts(next(back)), ['one,two', 'three'])
  const start = m.withdrawLast(back)
  assert.deepEqual(texts(start), ['', 'one,two,three'])
  assert.equal(m.withdrawLast(start), start)
  assert.deepEqual(texts(m.withdrawLast(next(next(next(start))))), ['one,two', 'three'])
})

test('the size of a frame is kept, shared and can be reset', () => {
  const base = talkWith('one')
  const { id } = base.items[0]
  const sized = m.resizeItem(base, id, { width: 250, height: 4.26 })
  assert.deepEqual(sized.items[0].size, { width: 100, height: 4.3 })
  assert.deepEqual(m.parseState(JSON.parse(JSON.stringify(state(sized)))), state(sized))
  const { size, ...dropped } = sized.items[0]
  assert.deepEqual(converge(state(sized), state({ ...sized, items: [dropped] })).talks[0].items[0].size, size)
  const shown = m.toPublic(m.publishItem(m.editItem(sized, id, 'edited'), id))
  assert.deepEqual(shown.items[0].size, size)
  assert.deepEqual(m.parsePublic(structuredClone(shown)), shown)
  assert.throws(() => m.parsePublic({ ...shown, items: [{ ...shown.items[0], size: { width: '50%;color:red', height: 0 } }] }))
  const [reset] = converge(state(m.resizeItem(sized, id, null)), state(sized)).talks
  assert.ok(!('size' in reset.items[0]))
})

test('vault data round-trips and malformed data is rejected', () => {
  const talk = m.setMeta(m.addItems(talkWith('one'), [{ kind: 'image', text: '', asset: image }], { publish: true }), { image })
  const valid = state(talk)
  assert.deepEqual(m.parseState(JSON.parse(JSON.stringify(valid))), valid)
  const broken = (change) => { const copy = structuredClone(valid); change(copy.talks[0], copy); return () => m.parseState(copy) }
  assert.throws(broken((t) => { t.items[0].updatedAt = -1 }))
  assert.throws(broken((t) => { t.items.push(t.items[0]) }))
  assert.throws(broken((t) => { t.meta.image.mime = 'image/svg+xml' }))
  assert.throws(broken((t) => { t.meta.image.id = '../x' }))
  assert.throws(broken((t) => { t.phase.status = 'unknown' }))
  assert.throws(broken((_, root) => { delete root.deleted }))
  assert.throws(() => m.parseState(null))
})

test('the public view leaves out prepared items and hidden profile details', () => {
  let talk = m.setMeta(talkWith('sent', 'SECRET-ITEM'), { name: 'SECRET-NAME', image, showName: false, showImage: false })
  talk = m.publishItem(talk, m.preparedItems(talk)[0].id)
  const hidden = JSON.stringify(m.toPublic(talk))
  assert.ok(hidden.includes('sent'))
  assert.ok(!hidden.includes('SECRET') && !hidden.includes(image.id))
  const shown = m.toPublic(m.setMeta(talk, { showName: true, showImage: true }))
  assert.equal(shown.name, 'SECRET-NAME')
  assert.deepEqual(shown.image, image)
  assert.throws(() => m.parsePublic(shown), 'an asset without a location is unusable')
  const located = { ...shown, image: { ...image, cid: 'bafydummy' } }
  assert.deepEqual(m.parsePublic(structuredClone(located)), located)
})

test('heads are accepted only from the presenter in the link, and only when newer', async () => {
  const { link, privateKey } = await m.createLink()
  const other = await m.createLink()
  assert.deepEqual(m.parseLinkHash(m.linkHash(link)), link)
  const head = await m.signHead(privateKey, link.room, 2, 'bafydummy')
  assert.deepEqual(await m.verifyHead(structuredClone(head), link, 1), head)
  assert.equal(await m.verifyHead(head, link, 2), null)
  assert.equal(await m.verifyHead({ ...head, rev: 3 }, link, 1), null)
  assert.equal(await m.verifyHead({ ...head, cid: 'bafyother' }, link, 1), null)
  assert.equal(await m.verifyHead(await m.signHead(other.privateKey, link.room, 3, 'bafydummy'), link, 1), null)
  assert.equal(await m.verifyHead(null, link, 0), null)
})

test('shared content opens only with the secret in the link', async () => {
  const [{ link }, other] = await Promise.all([m.createLink(), m.createLink()])
  const bytes = new TextEncoder().encode('hello')
  const sealed = await m.encrypt(link.secret, bytes)
  assert.deepEqual(await m.decrypt(link.secret, sealed), bytes)
  await assert.rejects(m.decrypt(other.link.secret, sealed))
})

test('a script is split into one message per sentence', () => {
  const split = markdown.splitMarkdown
  assert.deepEqual(split('今日は**重要**な話です。まず背景から！次に $a. b$ を見ます。\n改行も区切り'), ['今日は**重要**な話です。', 'まず背景から！', '次に $a. b$ を見ます。', '改行も区切り'])
  assert.deepEqual(split('Version 2.0 is out. See [the. docs](https://example.test/a.b). Done?'), ['Version 2.0 is out.', 'See [the. docs](https://example.test/a.b).', 'Done?'])
  assert.deepEqual(split('彼は「はい。」と言った。**終わり。**次へ。'), ['彼は「はい。」と言った。', '**終わり。**', '次へ。'])
  assert.deepEqual(split('絵文字😀です。`a。b`も。'), ['絵文字😀です。', '`a。b`も。'])
  assert.deepEqual(split(' \n\n'), [])
})

test('blocks stay whole when a script is split', () => {
  const table = '| A | B |\n|---|---|\n| 1。2 | 3 |'
  const code = '```js\na()\n\nb()\n```'
  const math = '$$\nx^2\n$$'
  assert.deepEqual(markdown.splitMarkdown(`# 見出し。続き\n\n- 一つ\n  - 子。項目\n- 二つ\n\n---\n\n3. 三\n4. 四\n\n${table}\n\n${code}\n\n${math}\n\n> 引用。です`),
    ['# 見出し。続き', '- 一つ\n  - 子。項目', '- 二つ', '3. 三', '4. 四', table, code, math, '> 引用。です'])
  assert.deepEqual(markdown.splitMarkdown('See [a][x]. Then b.\n\n[x]: https://example.test/'), ['See [a][x].\n\n[x]: https://example.test/', 'Then b.'])
})
