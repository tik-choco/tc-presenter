import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from './lib/bundle.mjs'

const m = await load('emotion-test', ['features/present/emotion.ts'])

test('one mark at the very start of a line names the expression', () => {
  assert.deepEqual(m.splitEmotion('😊 Hello.'), { emotion: 'happy', text: 'Hello.' })
  assert.deepEqual(m.splitEmotion('😲Really?'), { emotion: 'surprised', text: 'Really?' })
  assert.deepEqual(m.splitEmotion('😐️ Fine.'), { emotion: 'neutral', text: 'Fine.' })
  assert.deepEqual(m.splitEmotion('Hello 😊'), { text: 'Hello 😊' })
  assert.deepEqual(m.splitEmotion('🎉 Party.'), { text: '🎉 Party.' })
  assert.deepEqual(m.splitEmotion('😢'), { emotion: 'sad', text: '' })
})

test('every label of Avatar Link v1 has a mark', () => {
  assert.deepEqual([...new Set(Object.values(m.EMOTION_MARKS))].sort(), ['angry', 'happy', 'neutral', 'relaxed', 'sad', 'surprised'])
})

test('notes read aloud in the app lose the marks of their lines', () => {
  assert.equal(m.withoutEmotionMarks('😊 One.\n  😢 Two.\nThree 😊'), 'One.\n  Two.\nThree 😊')
})
