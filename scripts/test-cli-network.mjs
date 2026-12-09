import assert from 'node:assert/strict'
import fs from 'node:fs'
import { after, test } from 'node:test'
import { noBrowser, setup, until } from './lib/cli.mjs'
import { startRelay } from './lib/relay.mjs'

const { at, start, library } = await setup('cli-network-test', { engine: true })
const relay = await startRelay()
after(() => relay.close())
const env = { TC_PRESENTER_RELAYS: relay.url }
fs.writeFileSync(at('dummy.png'), 'dummy image')

test('vault settings are kept without a browser', () => {
  const { run, fails } = library('settings')
  assert.equal(run(['vault', 'status']).enabled, false)
  fails(['vault', 'sync'], /is off/)
  fails(['vault', 'code'], /is off/)
  const { room } = run(['vault', 'enable'])
  const { code } = run(['vault', 'code'])
  const other = library('settings-other')
  assert.equal(other.run(['vault', 'import', '-'], `${code.toUpperCase()}\n`).room, room)
  other.fails(['vault', 'import', '-'], /not a MistVault code/, 'dummy')
  assert.equal(run(['vault', 'room', 'my-room']).room, 'my-room')
  fails(['vault', 'room', 'a b'], /valid room/)
  assert.equal(run(['vault', 'disable']).enabled, false)
  assert.equal(run(['vault', 'enable']).room, room, 'the code survives turning the vault off')
  fails(['vault', 'unknown'], /Unknown command: vault unknown/)
})

test('a shared presentation arrives with later messages and files', { skip: noBrowser, timeout: 180_000 }, async () => {
  const { run, fails } = library('presenter', env)
  const { talkId } = run(['create', 'Shared talk', '-'], 'First. SECRET.')
  run(['add-media', talkId, at('dummy.png'), '--caption', 'picture'])
  run(['move', talkId, run(['get', talkId]).messages[1].id])
  run(['next', talkId])
  fails(['share', talkId, '--app-url', 'file:///x'], /web address/)
  fails(['receive', 'https://example.com/#x', at('x.html')], /not an audience link/)

  const share = async () => {
    const process = start('presenter', ['share', talkId, '--json'], env)
    await until(() => process.child.exitCode !== null || process.out.stderr.includes('connected'), 'sharing')
    return { ...process, url: JSON.parse(process.out.stdout).url }
  }
  const receive = async (url, name) => {
    const { status, stderr } = await start('audience', ['receive', url, at(name), '--force'], env).done
    assert.equal(status, 0, stderr)
    return fs.readFileSync(at(name), 'utf8')
  }
  const first = await share()
  const page = await receive(first.url, 'first.html')
  assert.match(page, /First\./)
  assert.doesNotMatch(page, /picture|SECRET/)

  // Sent from another process while the share goes on.
  run(['next', talkId])
  let later = ''
  await until(async () => (later = await receive(first.url, 'later.html')).includes('picture'), 'the second message')
  assert.ok(later.includes(Buffer.from('dummy image').toString('base64')))
  assert.doesNotMatch(later, /SECRET/)
  assert.equal((await first.stop()).status, 0)

  const second = await share()
  assert.equal(second.url, first.url)
  run(['unshare', talkId])
  const ended = await second.done
  assert.equal(ended.status, 1)
  assert.match(ended.stderr, /no longer shared/)
})
