import fs from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import ts from 'typescript'

const source = fs.readFileSync(new URL('../src/features/chat/model.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const m = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)

const empty = { talks: [], deleted: [] }
const image = { id: `f:${'a'.repeat(64)}`, mime: 'image/png', size: 10 }
const state = (...talks) => m.mergeState({ talks, deleted: [] }, empty)
const message = (text) => ({ kind: 'markdown', text, asset: null })
const talkWith = (...texts) => m.addItems(m.createTalk('Talk'), texts.map(message), false)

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
  const left = m.addItems(base, [message('left')], true)
  const right = m.setMeta(m.addItems(base, [message('right')], false), { title: 'Renamed' })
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
  talk = m.moveItem(talk, m.preparedItems(talk)[2].id, -1)
  while (m.preparedItems(talk).length) talk = m.publishItem(talk, m.preparedItems(talk)[0].id)
  assert.deepEqual(m.publishedItems(talk).map((item) => item.text), ['one', 'three', 'two'])
})

test('vault data round-trips and malformed data is rejected', () => {
  const talk = m.setMeta(m.addItems(talkWith('one'), [{ kind: 'image', text: '', asset: image }], true), { image })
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
