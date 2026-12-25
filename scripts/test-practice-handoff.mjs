import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { load } from './lib/bundle.mjs'

const KEY = 'tc-shared-presentation-script-v1'
const records = new Map()
let full = false
globalThis.localStorage = {
  getItem: (key) => records.get(key) ?? null,
  setItem: (key, value) => {
    if (full) throw new Error('QuotaExceededError')
    records.set(key, value)
  },
}
globalThis.window = new EventTarget()

const m = await load('practice-handoff-test', ['lib/practiceHandoff.ts'])

beforeEach(() => {
  records.clear()
  full = false
})

test('the script joins the notes of the slides that have some', () => {
  const slides = ['  First & <b>one</b>.\nLine two ', ' ', '次のスライド'].map((speakerNotes) => ({ speakerNotes }))
  assert.equal(m.practiceScript({ slides }), 'First & <b>one</b>.\nLine two\n\n次のスライド')
})

test('the record is the one TC Lingo takes', () => {
  assert.equal(m.handOffPracticeScript('Sample & Q', 'One\n\nTwo'), true)
  assert.deepEqual([...records.keys()], [KEY])
  const { updatedAt, ...record } = JSON.parse(records.get(KEY))
  assert.ok(Date.parse(updatedAt))
  assert.deepEqual(record, { cid: '', from: 'tc-presenter', meta: { title: 'Sample & Q', script: 'One\n\nTwo' } })
})

test('a failed write is reported even when an older script remains', () => {
  m.handOffPracticeScript('Old', 'Old script')
  full = true
  assert.equal(m.handOffPracticeScript('New', 'New script'), false)
})
