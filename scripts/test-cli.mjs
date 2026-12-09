import assert from 'node:assert/strict'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { cliEnv, setup } from './lib/cli.mjs'

const { at, exec, start, library, main } = await setup('cli-test')
const texts = ({ items }) => items.map(({ markdown }) => markdown)
fs.writeFileSync(at('dummy.png'), 'dummy image')

test('a presentation is created, edited and read back', () => {
  const { run, fails } = library('edit')
  fs.writeFileSync(at('script.md'), '﻿# 見出し\n\n一つ目。二つ目。\n')
  const { talkId } = run(['create', '発表', at('script.md')])
  const get = () => run(['get', talkId])
  assert.deepEqual(texts(get()), ['# 見出し', '一つ目。', '二つ目。'])

  const [heading, first, second] = get().items.map(({ id }) => id)
  assert.equal(run(['add', talkId, '-', '--before', second], 'A. B.').added, 2)
  run(['add', talkId, '-', '--no-split'], 'C. D.\n')
  run(['edit', talkId.slice(0, 8), first, '-'], 'edited\n')
  run(['move', talkId, heading])
  run(['delete', talkId, second])
  assert.deepEqual(texts(get()), ['edited', 'A.', 'B.', 'C. D.', '# 見出し'])

  run(['set', talkId, '--title', 'New', '--name', 'dummy', '--hide-name'])
  const { title, name, showName, status } = run(['get', talkId])
  assert.deepEqual({ title, name, showName, status }, { title: 'New', name: 'dummy', showName: false, status: 'draft' })

  const before = get()
  fails(['delete', talkId, first, 'missing'], /No such message or slide/)
  fails(['edit', talkId, first, '-'], /empty/)
  fails(['get', talkId, '6'], /has 5 messages/)
  fails(['set', talkId, '--theme', 'ocean'], /Only slides/)
  assert.equal(run(['get', talkId, '1']).markdown, 'edited')
  fails(['add', talkId, '-'], /no messages/, '\n')
  fails(['add-media', talkId, at('script.md')], /unsupported/)
  fails(['set', talkId, '--title', 'x'.repeat(301)], /300/)
  fails(['get', ''], /No such presentation/)
  fails(['unknown'], /Unknown command/)
  assert.deepEqual(get(), before)

  run(['delete-talk', talkId])
  assert.deepEqual(run(['list']), { talks: [] })
})

test('an exported file restores the presentation and its media elsewhere', () => {
  const a = library('a')
  const b = library('b')
  const file = at('talk.json')
  const { talkId } = a.run(['create', 'Talk'])
  a.run(['add-media', talkId, at('dummy.png'), '--caption', 'caption'])
  a.run(['set', talkId, '--image', at('dummy.png')])
  a.run(['export', talkId, file])
  a.fails(['export', talkId, file], /already exists/)
  b.run(['import', file])
  assert.deepEqual(b.run(['get', talkId]), a.run(['get', talkId]))
  b.run(['export', talkId, at('again.json')])
  assert.equal(fs.readFileSync(at('again.json'), 'utf8'), fs.readFileSync(file, 'utf8'))

  // Edits on both sides are kept.
  a.run(['add', talkId, '-'], 'from a')
  b.run(['add', talkId, '-'], 'from b')
  a.run(['export', talkId, file, '--force'])
  b.run(['import', file])
  assert.deepEqual(texts(b.run(['get', talkId])).sort(), ['caption', 'from a', 'from b'])

  // A deleted id never returns, so the file comes back as a new presentation.
  b.run(['delete-talk', talkId])
  const restored = b.run(['import', file])
  assert.notEqual(restored.talkId, talkId)
  assert.deepEqual(texts(b.run(['get', restored.talkId])), ['caption', 'from a'])

  const damaged = JSON.parse(fs.readFileSync(file, 'utf8'))
  for (const id of Object.keys(damaged.files)) damaged.files[id] = Buffer.from('other bytes').toString('base64')
  fs.writeFileSync(at('damaged.json'), JSON.stringify(damaged))
  const c = library('c')
  c.fails(['import', at('damaged.json')], /missing or damaged/)
  c.fails(['import', at('dummy.png')], /not a file made by/)
  assert.deepEqual(c.run(['list']), { talks: [] })
})

test('commands running at the same time keep each other\'s edits', async () => {
  fs.writeFileSync(at('line.md'), 'line')
  // The library itself is also created by whichever command comes first.
  const run = async (args) => {
    const { status, stdout, stderr } = await start('parallel', [...args, '--json']).done
    assert.equal(status, 0, stderr)
    return JSON.parse(stdout)
  }
  const [{ talkId }] = await Promise.all(['one', 'two', 'three', 'four'].map((title) => run(['create', title])))
  await Promise.all(Array.from({ length: 6 }, () => run(['add', talkId, at('line.md')])))
  const { talks } = library('parallel').run(['list'])
  assert.equal(talks.length, 4)
  assert.equal(talks.find((talk) => talk.talkId === talkId).prepared, 6)
})

test('control characters in a message do not reach the terminal', () => {
  const { run } = library('terminal')
  const { talkId } = run(['create', 'Talk', '-'], 'a\u001b[31mb\u009bc')
  assert.match(exec('terminal', ['get', talkId]).stdout, /a\[31mbc\n$/)
})

test('the options of every command may also come before it, as in TC Streaming', () => {
  const cli = (args, input = '') => spawnSync(process.execPath, [main, ...args], { input, encoding: 'utf8', env: { ...process.env, ...cliEnv } })
  const created = cli(['--dir', at('front'), '--json', 'create', 'Talk', '-'], 'Hello.')
  assert.equal(created.status, 0, created.stderr)
  const { talkId } = JSON.parse(created.stdout)
  const listed = cli([`--dir=${at('front')}`, 'list', '--json'])
  assert.deepEqual(JSON.parse(listed.stdout).talks.map((talk) => talk.talkId), [talkId])
  // Two words stay a command after the options.
  assert.equal(JSON.parse(cli(['--json', '--dir', at('front'), 'vault', 'status']).stdout).enabled, false)
  assert.match(cli(['--dir', at('front'), '--speak', 'list']).stderr, /Unknown option '--speak'/)
  assert.match(cli(['--json']).stderr, /Unknown command: --json/)
  assert.match(cli(['--dir', at('front'), '--help']).stdout, /^Usage: tc-presenter/)
})
